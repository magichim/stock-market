import { useRef, useState } from 'react'
import { deleteAvatar, updateProfile, uploadAvatar, type User } from '../api'

const AVATAR_SIZE = 256

// 고른 이미지를 가운데 기준 정사각형으로 잘라 256px JPEG로 줄인다 — 서버는 256KB까지만 받는다
async function toAvatar(file: File): Promise<Blob> {
  let img: ImageBitmap
  try {
    img = await createImageBitmap(file)
  } catch {
    throw new Error('이미지 파일만 올릴 수 있습니다.')
  }
  const side = Math.min(img.width, img.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = AVATAR_SIZE
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff' // 투명 배경은 흰색으로 (JPEG)
  ctx.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE)
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE)
  img.close()
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지를 처리하지 못했습니다.'))), 'image/jpeg', 0.9),
  )
}

// 내 프로필 — 아바타·닉네임을 바꾼다. 바뀐 사용자 정보는 onChange로 올려 헤더에도 반영한다
export function ProfileView({ user, onChange }: { user: User; onChange: (user: User) => void }) {
  const [name, setName] = useState(user.display_name ?? '')
  const [message, setMessage] = useState('')
  // 진행 중인 요청 — 끝날 때까지 모든 버튼을 막고, 누른 버튼은 '저장 중'처럼 표시한다
  const [pending, setPending] = useState<'name' | 'avatar' | 'delete' | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const run = async (kind: NonNullable<typeof pending>, job: () => Promise<User>, done: string) => {
    setPending(kind)
    setMessage('')
    try {
      onChange(await job())
      setMessage(done)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '저장하지 못했습니다.')
    } finally {
      setPending(null)
    }
  }

  const trimmed = name.trim()
  const shown = user.display_name ?? user.username
  return (
    <section className="panel profile">
      <h2>프로필</h2>
      {message && <p className="notice">{message}</p>}
      <div className="profile-avatar-row">
        <span className="profile-avatar">{user.avatar_url ? <img src={user.avatar_url} alt="" /> : shown.slice(0, 1)}</span>
        <div className="profile-actions">
          <button className="btn btn-outline" disabled={!!pending} onClick={() => fileInput.current?.click()}>
            {pending === 'avatar' ? '사진 변경 중' : '사진 변경'}
          </button>
          {user.avatar_url && (
            <button className="btn btn-ghost" disabled={!!pending} onClick={() => run('delete', deleteAvatar, '사진을 지웠습니다.')}>
              {pending === 'delete' ? '사진 삭제 중' : '사진 삭제'}
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = '' // 같은 파일을 다시 골라도 onChange가 오게
              if (file) run('avatar', async () => uploadAvatar(await toAvatar(file)), '사진을 바꿨습니다.')
            }}
          />
        </div>
      </div>
      <form
        className="profile-name"
        onSubmit={(e) => {
          e.preventDefault()
          run('name', () => updateProfile(trimmed), '닉네임을 바꿨습니다.')
        }}
      >
        <label htmlFor="profile-display-name">닉네임</label>
        <div className="profile-name-row">
          <input id="profile-display-name" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary" disabled={!!pending || trimmed.length < 2 || trimmed === user.display_name}>
            {pending === 'name' ? '저장 중' : '저장'}
          </button>
        </div>
        <p className="dim">2–20자 · 다른 사용자와 같아도 됩니다</p>
      </form>
      <p className="dim">아이디 · {user.username}</p>
    </section>
  )
}
