import asyncio
import hmac
import logging
import os
import time
from collections import defaultdict, deque
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
from urllib.request import HTTPError, HTTPRedirectHandler, Request as URLRequest, build_opener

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


TRACKING_PARAMS = {
    "is_from_webapp", "sender_device", "sender_web_id", "share_app_id",
    "share_item_id", "share_link_id", "share_author_id", "timestamp",
    "checksum", "_r", "_t", "lang_source", "ug_btm",
}


def allowed_host(host: str) -> bool:
    host = host.lower().rstrip(".")
    return any(host == item or host.endswith("." + item) for item in ALLOWED_HOSTS)


class SafeRedirectHandler(HTTPRedirectHandler):
    """Follow only HTTPS redirects that remain on supported media domains."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        from urllib.parse import urljoin
        target = urlparse(urljoin(req.full_url, newurl))
        if target.scheme != "https" or not allowed_host(target.hostname or ""):
            raise HTTPError(req.full_url, code, "Unsafe redirect target", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def normalize_url(value: str) -> str:
    parsed = urlparse(value.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not allowed_host(host):
        raise HTTPException(status_code=400, detail="Unsupported or unsafe media URL")

    # Resolve TikTok/FB short links so both extractors receive the canonical post URL.
    if host in {"vt.tiktok.com", "vm.tiktok.com", "fb.watch"}:
        try:
            opener = build_opener(SafeRedirectHandler())
            request = URLRequest(value, headers={
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
                "Range": "bytes=0-0",
            }, method="GET")
            response = opener.open(request, timeout=8)
            try:
                final_url = response.geturl()
            finally:
                response.close()
            final = urlparse(final_url)
            if final.scheme == "https" and allowed_host(final.hostname or ""):
                parsed = final
        except HTTPException:
            raise
        except Exception as exc:
            # A short-link redirect may be blocked by the platform; keep the validated original.
            logger.info("Short URL expansion skipped host=%s type=%s", host, type(exc).__name__)

    # Strip known share/tracking parameters without touching content identifiers.
    query = [
        (key, val) for key, val in parse_qsl(parsed.query, keep_blank_values=True)
        if key.lower() not in TRACKING_PARAMS
    ]
    return urlunparse((parsed.scheme, parsed.netloc, parsed.path, "", urlencode(query, doseq=True), ""))


def check_url(value: str) -> str:
    return normalize_url(value)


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
    if is_facebook or host.endswith("tiktok.com") or host.endswith("instagram.com"):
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


class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=4096)
    mode: str = Field(default="video")
    quality: str = Field(default="1080")


@app.post("/resolve")
async def resolve_fallback(body: ResolveRequest, x_api_key: str | None = Header(default=None)):
    """Fallback resolver for posts Cobalt cannot extract; returns only direct progressive video URLs."""
    expected = os.getenv("METADATA_API_KEY", "")
    if not expected or not x_api_key or not hmac.compare_digest(x_api_key, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
    url = check_url(body.url)
    if body.mode != "video":
        raise HTTPException(status_code=422, detail="Fallback currently supports progressive video only")
    try:
        result = await asyncio.wait_for(asyncio.to_thread(resolve_video_sync, url, body.quality), timeout=48)
        return result
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Fallback extraction timed out") from exc
    except Exception as exc:
        logger.exception("Fallback resolve failed for host=%s (%s)", urlparse(url).hostname, type(exc).__name__)
        raise HTTPException(status_code=422, detail="No directly downloadable progressive video format was available") from exc


def resolve_video_sync(url: str, quality: str) -> dict[str, Any]:
    host = (urlparse(url).hostname or "").lower()
    social = any(host == root or host.endswith("." + root) for root in ("tiktok.com", "facebook.com", "instagram.com"))
    attempts = []
    base = {
        "quiet": True, "no_warnings": True, "skip_download": True,
        "noplaylist": True, "socket_timeout": 18, "retries": 2,
        "fragment_retries": 2, "extractor_retries": 2, "ignoreerrors": False,
        "format": "best",
    }
    # First use yt-dlp's native extractor; retry social platforms with a browser TLS fingerprint.
    attempts.append(dict(base))
    if social:
        impersonated = dict(base)
        impersonated["impersonate"] = "chrome"
        attempts.append(impersonated)
    last_error = None
    info = None
    for opts in attempts:
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=False)
            if info:
                break
        except Exception as exc:
            last_error = exc
            logger.warning("Fallback attempt failed host=%s type=%s", host, type(exc).__name__)
    if not info:
        raise ValueError("yt-dlp could not extract this post") from last_error

    entries = [entry for entry in (info.get("entries") or []) if entry]
    if entries:
        raise ValueError("Multi-item post requires the picker flow")
    formats = [f for f in (info.get("formats") or []) if f.get("url")
               and f.get("vcodec") not in (None, "none")
               and f.get("acodec") not in (None, "none")]
    if not formats:
        raise ValueError("No progressive video format with audio was found")
    try:
        target = int(quality)
    except (TypeError, ValueError):
        target = 1080
    eligible = [f for f in formats if not f.get("height") or int(f.get("height") or 0) <= target]
    pool = eligible or formats
    chosen = max(pool, key=lambda f: (int(f.get("height") or 0), float(f.get("tbr") or 0)))
    return {
        "status": "ready",
        "title": info.get("title") or "media",
        "url": chosen["url"],
        "expires": None,
        "fallback": "yt-dlp",
        "height": chosen.get("height"),
    }
