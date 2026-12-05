"""서버 시간대와 무관한 KST 로그 형식과 파일 핸들러."""

import logging
import time
from pathlib import Path

from uvicorn.logging import AccessFormatter, DefaultFormatter


def kst_time(t: float) -> time.struct_time:
    return time.gmtime(t + 9 * 3600)


class KstFormatter(DefaultFormatter):
    converter = staticmethod(kst_time)


class KstAccessFormatter(AccessFormatter):
    converter = staticmethod(kst_time)


def file_handler() -> logging.FileHandler:
    path = Path(__file__).resolve().parent.parent / ".run" / "uvicorn.log"
    path.parent.mkdir(parents=True, exist_ok=True)
    return logging.FileHandler(path, encoding="utf-8")
