from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, or_, select

from ..db import SessionLocal
from ..market import is_tradable, kr_session, now_kst
from ..models import PriceTick, Stock, StockClose

router = APIRouter(prefix="/api/stocks")

# 목록 페이지 — 화면은 50개씩 '더보기'로 늘린다
Offset = Query(0, ge=0)
Limit = Query(50, ge=1, le=500)


@router.get("/domestic")
async def domestic_stocks(
    group: Literal["kospi", "kosdaq", "etf"] | None = None, offset: int = Offset, limit: int = Limit
) -> dict:
    """국내 종목(KRW) 목록. group — kospi·kosdaq은 그 시장의 개별 종목(ETF 제외), etf는 ETF. 없으면 전부."""
    if group == "etf":
        filters = [Stock.currency == "KRW", Stock.kind == "etf"]
    elif group:
        filters = [Stock.currency == "KRW", Stock.kind == "stock", Stock.market == group.upper()]
    else:
        filters = [Stock.currency == "KRW"]
    return await list_stocks(filters, offset, limit)


@router.get("/overseas")
async def overseas_stocks(
    group: Literal["stock", "etf"] | None = None, offset: int = Offset, limit: int = Limit
) -> dict:
    """해외 종목(KRW 외 통화) 목록. group — stock(개별 종목) | etf. 없으면 전부."""
    return await list_stocks([Stock.currency != "KRW", *([Stock.kind == group] if group else [])], offset, limit)


def _close_price():
    """등락률 기준 — 최신가가 찍힌 날(KST)보다 앞선 마지막 종가. 그날 15:30:00에 기록되는 당일 종가는 애프터마켓에도 쓰지 않는다."""
    return (
        select(StockClose.price)
        .where(
            StockClose.stock_id == Stock.id,
            StockClose.close_date < func.date(func.timezone("Asia/Seoul", Stock.last_price_at)),
        )
        .order_by(StockClose.close_date.desc())
        .limit(1)
        .scalar_subquery()
    )


def _stock_json(s: Stock, close, now, kr) -> dict:
    """목록 한 줄·상세에 같은 모양으로 내보낸다. kr은 kr_session(now)."""
    return {
        "symbol": s.symbol,
        "name": s.name,
        "market": s.market,
        "kind": s.kind,
        "currency": s.currency,
        "price": float(s.last_price) if s.last_price is not None else None,
        "close_price": float(close) if close is not None else None,  # 전 거래일 종가 — 없으면 등락률 없음
        "price_at": s.last_price_at,
        "tradable": is_tradable(s, now, kr),  # 지금 주문할 수 있는지
    }


async def list_stocks(filters: list, offset: int, limit: int) -> dict:
    """등록된 순(시드 목록 순서 display_order, 같으면 종목코드). has_more — 다음 페이지가 있는지."""
    async with SessionLocal() as session:
        rows = (
            await session.execute(
                select(Stock, _close_price())
                .where(Stock.is_active, ~Stock.unavailable, *filters)
                .order_by(Stock.display_order, Stock.symbol)
                .offset(offset)
                .limit(limit + 1)
            )
        ).all()
        now = now_kst()
        kr = await kr_session(now)
        return {
            "session": kr,  # 국내 장 구간 — regular | nxt | null(닫힘)
            "has_more": len(rows) > limit,
            "stocks": [_stock_json(s, close, now, kr) for s, close in rows[:limit]],
        }


@router.get("/search")
async def search(q: str = Query(min_length=1, max_length=50), limit: int = Query(10, ge=1, le=30)) -> list[dict]:
    """종목 검색 — 종목코드 앞부분 또는 이름 일부. 코드 완전 일치 → 이름 앞부분 일치 → 표시 순서."""
    q = q.strip()
    if not q:
        return []
    like = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    async with SessionLocal() as session:
        stocks = await session.scalars(
            select(Stock)
            .where(
                Stock.is_active,
                ~Stock.unavailable,
                or_(Stock.symbol.ilike(f"{like}%", escape="\\"), Stock.name.ilike(f"%{like}%", escape="\\")),
            )
            .order_by(
                func.upper(Stock.symbol) != q.upper(),
                ~Stock.name.ilike(f"{like}%", escape="\\"),
                Stock.display_order,
                Stock.symbol,
            )
            .limit(limit)
        )
        return [
            {
                "symbol": s.symbol,
                "name": s.name,
                "market": s.market,
                "kind": s.kind,
                "currency": s.currency,
                "price": float(s.last_price) if s.last_price is not None else None,
            }
            for s in stocks
        ]


@router.get("/{symbol}/ticks")
async def ticks(
    symbol: str, hours: int = Query(24, ge=1, le=24 * 30), days: int | None = Query(None, ge=1, le=30)
) -> list[dict]:
    """차트용 가격 시계열. days가 있으면 틱이 있는 최근 days개 날짜(KST) 전체 — 주말·휴장 뒤에도 비지 않는다.
    없으면 지금부터 최근 hours시간."""
    kst_date = func.date(func.timezone("Asia/Seoul", PriceTick.collected_at))
    async with SessionLocal() as session:
        stock_id = await session.scalar(select(Stock.id).where(Stock.symbol == symbol))
        if stock_id is None:
            raise HTTPException(404, "종목을 찾을 수 없습니다.")
        if days:
            dates = (
                select(kst_date.label("d")).where(PriceTick.stock_id == stock_id).distinct()
                .order_by(kst_date.desc()).limit(days).subquery()
            )
            cond = kst_date >= select(func.min(dates.c.d)).scalar_subquery()
        else:
            cond = PriceTick.collected_at >= datetime.now(timezone.utc) - timedelta(hours=hours)
        rows = await session.execute(
            select(PriceTick.collected_at, PriceTick.price)
            .where(PriceTick.stock_id == stock_id, cond)
            .order_by(PriceTick.collected_at)
        )
        return [{"t": t, "price": float(p)} for t, p in rows]


# /domestic·/overseas·/search 뒤에 둔다 — 경로가 겹치면 앞에 선언된 라우트가 먼저 잡는다
@router.get("/{symbol}")
async def stock(symbol: str) -> dict:
    """종목 상세 — 목록 한 줄과 같은 값. 꺼졌거나(is_active=false) 조회 불가(unavailable) 종목은 404."""
    async with SessionLocal() as session:
        row = (
            await session.execute(
                select(Stock, _close_price()).where(Stock.symbol == symbol, Stock.is_active, ~Stock.unavailable)
            )
        ).first()
    if row is None:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    now = now_kst()
    return _stock_json(*row, now, await kr_session(now))
