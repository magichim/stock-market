import { useRef, useState } from 'react'
import { deleteAvatar, updateProfile, updateUsername, uploadAvatar, type User } from '../api'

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

type Pending = 'name' | 'username' | 'avatar' | 'delete'

// 계정 정보 한 줄 — 평소에는 값과 '변경' 버튼, 누르면 입력창과 취소·저장
function ProfileField({
  label,
  value,
  prefix,
  hint,
  maxLength,
  normalize = (v) => v.trim(),
  valid,
  busy,
  saving,
  onSave,
}: {
  label: string
  value: string
  prefix?: string
  hint: string
  maxLength: number
  normalize?: (v: string) => string
  valid: (v: string) => boolean
  busy: boolean // 다른 요청이 진행 중
  saving: boolean // 이 칸을 저장 중
  onSave: (v: string) => Promise<boolean>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const next = normalize(draft)
  const id = `profile-${label}`

  if (!editing)
    return (
      <div className="profile-field">
        <span className="profile-field-label">{label}</span>
        <span className="profile-field-value">
          {value ? `${prefix ?? ''}${value}` : '—'}
        </span>
        <button
          className="btn btn-outline"
          disabled={busy}
          onClick={() => {
            setDraft(value)
            setEditing(true)
          }}
        >
          변경
        </button>
      </div>
    )
  // 편집도 같은 한 줄 — 값 자리에 입력창, '변경' 자리에 취소·저장. 규칙에 맞지 않으면 아래에 오류 안내
  return (
    <form
      className="profile-field"
      onSubmit={async (e) => {
        e.preventDefault()
        if (await onSave(next)) setEditing(false)
      }}
    >
      <label className="profile-field-label" htmlFor={id}>
        {label}
      </label>
      <div className={valid(next) ? 'profile-input' : 'profile-input invalid'}>
        {prefix && <span className="dim">{prefix}</span>}
        <input id={id} value={draft} maxLength={maxLength} autoFocus onChange={(e) => setDraft(e.target.value)} />
      </div>
      <div className="profile-field-buttons">
        <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => setEditing(false)}>
          취소
        </button>
        <button className="btn btn-primary" disabled={busy || !valid(next) || next === value}>
          {saving ? '저장 중' : '저장'}
        </button>
      </div>
      {/* 규칙에 맞지 않을 때만 오류처럼 보여준다 */}
      {!valid(next) && <p className="profile-field-hint error">{hint}</p>}
    </form>
  )
}

// 내 프로필 — 아바타·닉네임·아이디를 바꾼다. 바뀐 사용자 정보는 onChange로 올려 헤더에도 반영한다
export function ProfileView({ user, onChange }: { user: User; onChange: (user: User) => void }) {
  const [message, setMessage] = useState('')
  // 진행 중인 요청 — 끝날 때까지 모든 버튼을 막고, 누른 버튼은 '저장 중'처럼 표시한다
  const [pending, setPending] = useState<Pending | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // 성공하면 true — 편집 중인 칸을 닫는 데 쓴다
  const run = async (kind: Pending, job: () => Promise<User>, done: string) => {
    setPending(kind)
    setMessage('')
    try {
      onChange(await job())
      setMessage(done)
      return true
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '저장하지 못했습니다.')
      return false
    } finally {
      setPending(null)
    }
  }
  const pickPhoto = () => fileInput.current?.click()

  const shown = user.display_name ?? user.username
  return (
    <div className="profile">
      <section className="panel profile-hero">
        <button className="profile-avatar" aria-label="사진 변경" disabled={!!pending} onClick={pickPhoto}>
          {user.avatar_url ? <img src={user.avatar_url} alt="" /> : shown.slice(0, 1)}
          <span className="profile-avatar-badge" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
          </span>
        </button>
        <div className="profile-who">
          <strong>{shown}</strong>
          <span className="dim">@{user.username}</span>
          <div className="profile-photo-actions">
            <button className="btn btn-outline" disabled={!!pending} onClick={pickPhoto}>
              {pending === 'avatar' ? '사진 변경 중' : '사진 변경'}
            </button>
            {user.avatar_url && (
              <button className="btn btn-ghost" disabled={!!pending} onClick={() => run('delete', deleteAvatar, '사진을 지웠습니다.')}>
                {pending === 'delete' ? '사진 삭제 중' : '사진 삭제'}
              </button>
            )}
          </div>
        </div>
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
      </section>

      {message && <p className="notice">{message}</p>}

      <section className="panel profile-fields">
        <h2>계정 정보</h2>
        <ProfileField
          label="닉네임"
          value={user.display_name ?? ''}
          hint="2–20자"
          maxLength={20}
          valid={(v) => v.length >= 2}
          busy={!!pending}
          saving={pending === 'name'}
          onSave={(v) => run('name', () => updateProfile(v), '닉네임을 바꿨습니다.')}
        />
        <ProfileField
          label="아이디"
          value={user.username}
          prefix="@"
          hint="영문 소문자·숫자·_ 3–20자"
          maxLength={20}
          normalize={(v) => v.trim().toLowerCase()}
          valid={(v) => /^[a-z0-9_]{3,20}$/.test(v)}
          busy={!!pending}
          saving={pending === 'username'}
          onSave={(v) => run('username', () => updateUsername(v), '아이디를 바꿨습니다.')}
        />
      </section>
    </div>
  )
}
