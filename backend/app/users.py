"""stock 프로필(users)과 탈퇴 사용자 정리.

계정·인증은 predict-market이 소유하고, 프로필은 이 서비스가 따로 둔다 (AUTH.md).
- 처음 필요할 때(로그인 후 /api/me, 리더보드) predict-market 내부 API(GET /api/internal/users)로 받은 값으로 한 번 채운다.
  아바타는 파일을 받아 이 서버에 저장하고, 받지 못하면 predict-market URL을 그대로 둔다 (avatars.import_avatar)
- 그 뒤로는 이 서비스 DB만 읽는다. 하루 한 번 배치가 ranked와 탈퇴만 predict-market에 맞춘다 (프로필 값은 덮어쓰지 않는다)
"""

import asyncio
import logging

import httpx
from fastapi import HTTPException
from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from . import avatars
from .config import settings
from .db import USER_FK_PATCHES, warn_missing_user_fks
from .models import Account, User, Watchlist

log = logging.getLogger(__name__)

CHUNK = 200  # 요청당 id 수 (predict-market 상한 500)

client = httpx.AsyncClient(
    base_url=settings.internal_predict_api_url,
    timeout=5,
    headers={"Authorization": f"Bearer {settings.internal_api_token}"},
)


async def fetch_users(ids: list[int]) -> dict[int, dict]:
    """predict-market 프로필 — id → 프로필. 응답에 없는 id는 삭제된 사용자. 실패하면 httpx.HTTPError."""
    result: dict[int, dict] = {}
    for i in range(0, len(ids), CHUNK):
        res = await client.get("/api/internal/users", params={"ids": ",".join(map(str, ids[i : i + CHUNK]))})
        res.raise_for_status()
        result.update({u["id"]: u for u in res.json()})
    return result


async def _import_avatars(profiles: list[dict]) -> None:
    """새로 채울 프로필의 아바타를 이 서버로 가져온다 — avatar_url을 바꿔 둔다. 동시에 8개까지."""
    sem = asyncio.Semaphore(8)

    async def one(p: dict) -> None:
        async with sem:
            p["avatar_url"] = await avatars.import_avatar(p["id"], p.get("avatar_url"))

    await asyncio.gather(*(one(p) for p in profiles))


def _upsert(profiles: list[dict]):
    """predict-market 프로필 → users. 이미 있는 행은 ranked만 바꾼다 (프로필은 이 서비스가 관리)."""
    stmt = insert(User).values(
        [
            {
                "id": p["id"],
                "username": p["username"],
                "display_name": p.get("display_name"),
                "avatar_url": p.get("avatar_url"),
                "ranked": p.get("ranked", True),
            }
            for p in profiles
        ]
    )
    return stmt.on_conflict_do_update(index_elements=[User.id], set_={"ranked": stmt.excluded.ranked})


async def ensure_users(session: AsyncSession, ids: list[int]) -> tuple[dict[int, User], set[int]]:
    """id → stock 프로필. 없는 id는 predict-market 정보로 처음 한 번 채운다.

    predict-market에도 없는 id(탈퇴)는 결과에서 빠진다. predict-market 조회가 실패하면 채우지 못한 id를 두 번째 값으로 준다.
    """
    users = {u.id: u for u in await session.scalars(select(User).where(User.id.in_(ids)))}
    missing = [i for i in ids if i not in users]
    if not missing:
        return users, set()
    try:
        fetched = await fetch_users(missing)
    except httpx.HTTPError:
        log.exception("user profile import failed")
        return users, set(missing)
    if fetched:
        await _import_avatars(list(fetched.values()))
        await session.execute(_upsert(list(fetched.values())))
        await session.commit()
        users |= {u.id: u for u in await session.scalars(select(User).where(User.id.in_(list(fetched))))}
        # 다른 워커가 먼저 채웠으면 이번에 받은 파일은 쓰이지 않는다
        for p in fetched.values():
            if p["id"] in users and users[p["id"]].avatar_url != p["avatar_url"]:
                avatars.remove(p["avatar_url"])
    return users, set()


async def require_user_row(session: AsyncSession, user_id: int) -> None:
    """계좌·관심 종목을 만들기 전에 users 행을 보장한다 (FK 대상). 처음 보는 사용자면 predict-market 정보로 채우고,
    채우지 못하면 503 — 프로필 화면(routers/profile._my_profile)과 같다. 보통은 화면을 열 때 /api/me가 이미 채워 두었다."""
    users, _ = await ensure_users(session, [user_id])
    if user_id not in users:
        raise HTTPException(503, "사용자 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.")


async def sync_users(session: AsyncSession) -> None:
    """하루 한 번 — predict-market에 맞춰 ranked를 갱신하고(없는 프로필은 채운다), 삭제된(탈퇴·게스트 병합) 사용자의
    프로필·계좌·관심 종목·아바타 파일을 지운다. 보유·거래·스냅샷은 계좌 CASCADE.

    API 설정이 잘못돼(다른 서버 등) 전원이 없어 보이면 모두 지워지므로, 절반 넘게 없으면 아무것도 바꾸지 않고 경고만 남긴다.
    """
    ids = list(await session.scalars(select(Account.user_id).union(select(Watchlist.user_id), select(User.id))))
    existing = await fetch_users(ids)
    missing = [i for i in ids if i not in existing]
    if len(missing) > 5 and len(missing) * 2 > len(ids):
        log.warning("user sync skipped: %d/%d users missing — check INTERNAL_PREDICT_API_URL", len(missing), len(ids))
        return
    known = set(await session.scalars(select(User.id)))
    profiles = list(existing.values())
    await _import_avatars([p for p in profiles if p["id"] not in known])
    for i in range(0, len(profiles), 1000):
        await session.execute(_upsert(profiles[i : i + 1000]))
    removed: list[str | None] = []
    if missing:
        removed = list(await session.scalars(select(User.avatar_url).where(User.id.in_(missing))))
        for model, col in ((Account, Account.user_id), (Watchlist, Watchlist.user_id), (User, User.id)):
            await session.execute(delete(model).where(col.in_(missing)))
        log.info("purged profiles, accounts and watchlists of %d deleted users", len(missing))
    await session.commit()
    for url in removed:
        avatars.remove(url)
    # 빈 users 행을 채우거나 정리했으니, 건너뛰었던 FK(accounts·watchlists.user_id)를 지금 추가한다 (이미 있으면 그대로)
    for sql in USER_FK_PATCHES:
        await session.execute(text(sql))
    await session.commit()
    await warn_missing_user_fks(session)
