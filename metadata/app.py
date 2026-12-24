import asyncio
import hmac
import logging
import os
import time
from collections import defaultdict, deque
from typing import Any
from urllib.parse import urlparse

import yt_dlp
from fastapi import FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field

logger = logging.getLogger("media_metadata")
app = FastAPI(title="Universal Media Metadata", docs_url=None, redoc_url=None)

ALLOWED_HOSTS = {
    "tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com",
    "facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch",
    "instagram.com", "www.instagram.com",
    "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be",
}
VIDEO_HEIGHTS = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144]
AUDIO_BITRATES = [320, 256, 128, 96, 64, 8]
IMAGE_EXTENSIONS = {"jpg", "jpeg", "png", "webp", "gif", "avif"}
rate_windows: dict[str, deque[float]] = defaultdict(deque)


class InspectRequest(BaseModel):
    url: str = Field(min_length=8, max_length=4096)


def check_url(value: str) -> str:
    parsed = urlparse(value)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not any(host == item or host.endswith("." + item) for item in ALLOWED_HOSTS):
        raise HTTPException(status_code=400, detail="Unsupported or unsafe media URL")
    return value


def inspect_sync(url: str) -> dict[str, Any]:
    host = (urlparse(url).hostname or "").lower()
    is_facebook = host == "fb.watch" or host.endswith("facebook.com")
    opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": False,
        "extract_flat": False,
        "socket_timeout": 20,
        "retries": 3,
        "fragment_retries": 3,
        "extractor_retries": 2,
        "ignoreerrors": False,
    }

    # Facebook increasingly rejects generic HTTP clients. curl-cffi is installed
    # through the yt-dlp extra; impersonate only Facebook, not every extractor.
    if is_facebook:
        opts["impersonate"] = "chrome"

    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        raise ValueError("No media information was returned")

    entries = [entry for entry in (info.get("entries") or []) if entry]
    items = entries if entries else [info]
    video_heights: set[int] = set()
    audio_rates: list[float] = []
    has_video = has_audio = has_image = False

    for item in items:
        formats = item.get("formats") or []
        for fmt in formats:
            vcodec = fmt.get("vcodec")
            acodec = fmt.get("acodec")
            ext = str(fmt.get("ext") or "").lower()
            if vcodec and vcodec != "none":
                has_video = True
                height = fmt.get("height")
                if isinstance(height, (int, float)) and height > 0:
                    video_heights.add(int(height))
            if acodec and acodec != "none":
                has_audio = True
                rate = fmt.get("abr") or (fmt.get("tbr") if not vcodec or vcodec == "none" else None)
                if isinstance(rate, (int, float)) and rate > 0:
                    audio_rates.append(float(rate))
            if ext in IMAGE_EXTENSIONS and (not vcodec or vcodec == "none"):
                has_image = True
        if item.get("_type") == "image" or item.get("media_type") == "image":
            has_image = True

    video_qualities = [
        str(height) for height in VIDEO_HEIGHTS
        if has_video and any(actual >= height for actual in video_heights)
    ]
    max_audio_rate = max(audio_rates) if audio_rates else None
    audio_qualities = [
        str(rate) for rate in AUDIO_BITRATES
        if max_audio_rate and rate <= max_audio_rate
    ]

    modes = []
    if has_image:
        modes.append({"id": "image", "label": "Ảnh", "qualities": ["original"]})
    if has_video and video_qualities:
        modes.append({"id": "video", "label": "Video", "qualities": video_qualities})
    if has_audio and audio_qualities:
        modes.append({"id": "audio", "label": "Âm thanh", "qualities": audio_qualities})

    return {
        "status": "ok",
        "title": info.get("title") or "Media",
        "extractor": info.get("extractor_key") or info.get("extractor") or "unknown",
        "duration": info.get("duration"),
        "thumbnail": info.get("thumbnail"),
        "modes": modes,
        "available": {
            "image": has_image, "video": has_video, "audio": has_audio,
            "videoHeights": sorted(video_heights, reverse=True),
            "maxAudioKbps": round(max_audio_rate) if max_audio_rate else None,
        },
        "note": "Chất lượng được suy ra từ định dạng nguồn mà yt-dlp đọc được; bộ tải sẽ xác nhận lại khi resolve.",
    }


@app.get("/")
def health():
    return {"status": "ok", "service": "universal-media-metadata"}


@app.post("/inspect")
async def inspect(body: InspectRequest, request: Request, x_api_key: str | None = Header(default=None)):
    expected = os.getenv("METADATA_API_KEY", "")
    if not expected or not x_api_key or not hmac.compare_digest(x_api_key, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
    client_ip = request.client.host if request.client else "unknown"
    now = time.monotonic()
    window = rate_windows[client_ip]
    while window and now - window[0] > 60:
        window.popleft()
    if len(window) >= 20:
        raise HTTPException(status_code=429, detail="Rate limit exceeded")
    window.append(now)
    url = check_url(body.url)
    try:
        return await asyncio.wait_for(asyncio.to_thread(inspect_sync, url), timeout=50)
    except asyncio.TimeoutError as exc:
        logger.warning("Media inspection timed out for host=%s", urlparse(url).hostname)
        raise HTTPException(status_code=504, detail="Media inspection timed out; the source may be blocking automated access") from exc
    except Exception as exc:
        logger.exception("Media inspection failed for host=%s (%s)", urlparse(url).hostname, type(exc).__name__)
        raise HTTPException(status_code=422, detail="The media source could not be inspected. It may require login or may be temporarily blocking automated requests.") from exc
