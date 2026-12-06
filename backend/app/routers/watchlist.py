"""관심 종목 — 로그인 사용자 본인 것만. 상태 변경(PUT·DELETE)의 CSRF는 main.py 미들웨어(Origin 검사)가 막는다."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from ..auth import CurrentUser, require_user
from ..db import SessionLocal
from ..models import Stock, Watchlist
from ..users import require_user_row


router = APIRouter(prefix="/api/watchlist")


@router.get("")
async def list_watchlist(user: CurrentUser = Depends(require_user)) -> list[str]:
    """관심 종목 코드 — 추가한 순서."""
    async with SessionLocal() as session:
        rows = await session.scalars(
            select(Stock.symbol)
            .join(Watchlist, Watchlist.stock_id == Stock.id)
            .where(Watchlist.user_id == user.id)
            .order_by(Watchlist.created_at)
        )
        return list(rows)


@router.put("/{symbol}")
async def add_watchlist(symbol: str, user: CurrentUser = Depends(require_user)) -> dict:
    """관심 종목에 넣는다 — 이미 있으면 그대로."""
    async with SessionLocal() as session:
        stock_id = await session.scalar(select(Stock.id).where(Stock.symbol == symbol))
        if stock_id is None:
            raise HTTPException(404, "종목을 찾을 수 없습니다.")
        await require_user_row(session, user.id)  # watchlists.user_id → users FK
        await session.execute(insert(Watchlist).values(user_id=user.id, stock_id=stock_id).on_conflict_do_nothing())
        await session.commit()
        return {"symbol": symbol, "watched": True}


@router.delete("/{symbol}")
async def remove_watchlist(symbol: str, user: CurrentUser = Depends(require_user)) -> dict:
    """관심 종목에서 뺀다 — 없으면 그대로."""
    async with SessionLocal() as session:
        await session.execute(
            delete(Watchlist).where(
                Watchlist.user_id == user.id,
                Watchlist.stock_id == select(Stock.id).where(Stock.symbol == symbol).scalar_subquery(),
            )
        )
        await session.commit()
        return {"symbol": symbol, "watched": False}
