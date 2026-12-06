"""아바타 파일 — 업로드한 이미지와 predict-market에서 가져온 이미지를 MEDIA_DIR/avatars에 저장하고 /api/avatars/{파일}로 낸다.

형식은 Content-Type이 아니라 파일 앞부분(매직 바이트)으로 판별하고 PNG·JPEG·WebP만 받는다 (SVG는 스크립트를 담을 수 있어 받지 않는다).
"""

import logging
import os
import re
import secrets
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from .config import settings

log = logging.getLogger(__name__)

AVATAR_DIR = settings.media_dir / "avatars"
URL_PREFIX = "/api/avatars/"
MAX_UPLOAD = 256 * 1024  # 브라우저가 256px 정사각형으로 줄여 올린다
MAX_IMPORT = 2 * 1024 * 1024  # predict-market 원본
MEDIA_TYPES = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}
FILE_NAME = re.compile(r"^\d+-[A-Za-z0-9_-]+\.(png|jpg|webp)$")


def image_ext(data: bytes) -> str | None:
    """PNG·JPEG·WebP면 확장자, 아니면 None."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def save(user_id: int, data: bytes) -> str | None:
    """저장하고 URL을 준다 — 바꿀 때마다 새 파일명이라 브라우저 캐시가 섞이지 않는다. 지원하지 않는 형식이면 None."""
    ext = image_ext(data)
    if ext is None:
        return None
    AVATAR_DIR.mkdir(parents=True, exist_ok=True)
    name = f"{user_id}-{secrets.token_urlsafe(8)}.{ext}"
    tmp = AVATAR_DIR / f".{name}.tmp"
    tmp.write_bytes(data)
    os.replace(tmp, AVATAR_DIR / name)
    return URL_PREFIX + name


def file_of(name: str) -> Path | None:
    """/api/avatars/{name}의 파일 — 이름 규칙에 맞고 있을 때만 (경로 조작 방지)."""
    path = AVATAR_DIR / name
    return path if FILE_NAME.match(name) and path.is_file() else None


def remove(url: str | None) -> None:
    """이 서버에 저장한 아바타면 파일을 지운다. predict-market 등 외부 URL은 그대로 둔다."""
    if url and url.startswith(URL_PREFIX) and FILE_NAME.match(name := url[len(URL_PREFIX) :]):
        (AVATAR_DIR / name).unlink(missing_ok=True)


async def import_avatar(user_id: int, url: str | None) -> str | None:
    """predict-market 아바타 파일을 받아 저장하고 이 서버 URL을 준다.

    predict-market 주소(PREDICT_SITE_URL·INTERNAL_PREDICT_API_URL과 같은 scheme·host·port)의 파일이 아니거나 받지 못하면 원래 URL을 그대로 준다.
    내부 API 토큰은 보내지 않고, 리다이렉트는 따라가지 않는다.
    """
    allowed = {urlsplit(u)[:2] for u in (settings.predict_site_url, settings.internal_predict_api_url)}
    if not url or urlsplit(url)[:2] not in allowed:
        return url
    try:
        async with httpx.AsyncClient(timeout=5) as client, client.stream("GET", url) as res:
            res.raise_for_status()
            data = bytearray()
            async for chunk in res.aiter_bytes():
                data += chunk
                if len(data) > MAX_IMPORT:
                    return url
    except httpx.HTTPError:
        log.warning("avatar import failed: user %d", user_id)
        return url
    return save(user_id, bytes(data)) or url
