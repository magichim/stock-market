"""내 프로필 — 닉네임·아바타는 이 서비스가 관리한다 (users). 상태 변경(PATCH·PUT·DELETE)의 CSRF는 main.py 미들웨어(Origin 검사)가 막는다."""

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from .. import avatars
from ..auth import CurrentUser, get_optional_user, require_user
from ..db import SessionLocal
from ..models import User
from ..users import ensure_users

router = APIRouter(prefix="/api")


def _user(u: User) -> dict:
    return {"id": u.id, "username": u.username, "display_name": u.display_name, "avatar_url": u.avatar_url}


async def _profile(session: AsyncSession, user: CurrentUser) -> User | None:
    """내 프로필 — 첫 로그인이면 predict-market 정보로 채운다. 채우지 못하면 None."""
    return (await ensure_users(session, [user.id]))[0].get(user.id)


async def _my_profile(session: AsyncSession, user: CurrentUser) -> User:
    if (profile := await _profile(session, user)) is None:
        raise HTTPException(503, "프로필을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.")
    return profile


@router.get("/me")
async def me(user: CurrentUser | None = Depends(get_optional_user)) -> dict:
    """로그인 사용자 — stock 프로필(닉네임·아바타). 첫 로그인이면 predict-market 정보로 프로필을 채운다.

    프로필을 채우지 못해도 로그인 상태는 유지한다 (JWT의 id·username만 내리고, 다음 요청에서 다시 채운다).
    """
    if user is None:
        return {"user": None}
    async with SessionLocal() as session:
        profile = await _profile(session, user)
    if profile is None:
        return {"user": {"id": user.id, "username": user.username, "display_name": None, "avatar_url": None}}
    return {"user": _user(profile)}


class ProfileIn(BaseModel):
    display_name: str


@router.patch("/me/profile")
async def update_profile(body: ProfileIn, user: CurrentUser = Depends(require_user)) -> dict:
    """닉네임 — 앞뒤 공백을 빼고 2–20자. 다른 사용자와 같아도 된다."""
    name = body.display_name.strip()
    if not 2 <= len(name) <= 20 or not name.isprintable():
        raise HTTPException(400, "닉네임은 2–20자로 입력해 주세요.")
    async with SessionLocal() as session:
        profile = await _my_profile(session, user)
        profile.display_name = name
        await session.commit()
        return _user(profile)


@router.put("/me/avatar")
async def upload_avatar(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    """아바타 — 요청 본문이 이미지 파일 그대로 (PNG·JPEG·WebP, 256KB 이하). 이전에 올린 파일은 지운다."""
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > avatars.MAX_UPLOAD:
            raise HTTPException(413, "이미지는 256KB 이하만 올릴 수 있습니다.")
    if avatars.image_ext(bytes(data)) is None:
        raise HTTPException(400, "PNG·JPEG·WebP 이미지만 올릴 수 있습니다.")
    async with SessionLocal() as session:
        profile = await _my_profile(session, user)
        old, profile.avatar_url = profile.avatar_url, avatars.save(user.id, bytes(data))
        await session.commit()
    avatars.remove(old)
    return _user(profile)


@router.delete("/me/avatar")
async def delete_avatar(user: CurrentUser = Depends(require_user)) -> dict:
    """아바타를 지운다 — 화면은 닉네임 첫 글자로 표시한다."""
    async with SessionLocal() as session:
        profile = await _my_profile(session, user)
        old, profile.avatar_url = profile.avatar_url, None
        await session.commit()
    avatars.remove(old)
    return _user(profile)


@router.get("/avatars/{name}", include_in_schema=False)
def avatar_file(name: str) -> FileResponse:
    """저장한 아바타 파일 — 판별한 형식 그대로, 다른 형식으로 해석되지 않게 nosniff·sandbox를 붙인다. 파일명이 바뀌므로 오래 캐시한다."""
    path = avatars.file_of(name)
    if path is None:
        raise HTTPException(404)
    return FileResponse(
        path,
        media_type=avatars.MEDIA_TYPES[path.suffix[1:]],
        headers={
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )
