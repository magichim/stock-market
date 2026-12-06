"""종목 응답 모양 — 목록·상세 API(routers/stocks.py)와 상세 실시간 갱신(prices.publish_prices)이 함께 쓴다."""

from sqlalchemy import func, select

from .market import is_tradable
from .models import Stock, StockClose


def close_price():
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


def stock_json(s: Stock, close, now, kr) -> dict:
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
        "nxt_tradable": s.nxt_tradable,  # NXT(프리·애프터마켓) 거래 종목 — 국내만 의미가 있다
        "trading_halted": s.trading_halted,  # 거래정지 — 주문 불가
        "unavailable": s.unavailable,  # KIS에서 조회되지 않는 종목 — 가격이 갱신되지 않는다
    }
