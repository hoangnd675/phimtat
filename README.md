# Universal Media Downloader

A private iOS Share Sheet downloader built from a Next.js API gateway, a self-hosted Cobalt extractor and a dedicated yt-dlp metadata service.

## Features
- Receive media links from the iOS Share Sheet.
- Inspect each source before showing media types and qualities.
- Show only source-supported image, video and audio options.
- Video qualities are derived from actual available heights; audio bitrates are limited by source audio capability. Images use original quality.
- Cobalt remains responsible for resolving downloadable media and gallery picker items.
- Private resolver and inspection APIs protected by bearer-token authentication.
- Separate Cobalt container protected by its own API key.
- Supabase records requests as processing or failed. A processing entry means a download URL was resolved; it does not claim that the iPhone has finished saving the file.

## Vercel projects
- Gateway: `universal-media-downloader-private` (Next.js).
- Extractor: `universal-media-downloader-extractor` (Cobalt container, repository root directory `extractor`).
- Metadata: `universal-media-metadata` (FastAPI + yt-dlp, repository root directory `metadata`).

## Environment variables

Gateway project:
- `API_TOKEN`: secret bearer token used by the iOS Shortcut.
- `COBALT_API_URL`, `COBALT_API_KEY`: private Cobalt service connection.
- `METADATA_API_URL`, `METADATA_API_KEY`: private metadata inspection service connection.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_LOG_TOKEN`: server-side history integration.

Extractor project:
- `API_URL`: its public base URL, including trailing slash.
- `COBALT_API_KEY`: same UUIDv4 key as the gateway.

Metadata project:
- `METADATA_API_KEY`: private API key accepted in the `X-API-Key` header.

All secrets must be configured as encrypted Vercel environment variables. Do not commit them to Git.

## API flow

All Gateway endpoints require `Authorization: Bearer <API_TOKEN>`.

### 1. Inspect source

`POST /api/inspect`

Request:
```json
{"url":"https://..."}
```

Response contains `modes`, with only detected media types and supported quality options. Example shape:
```json
{
  "status": "ok",
  "title": "Media title",
  "modes": [
    {"id": "video", "label": "Video", "qualities": ["1080", "720", "480", "360"]},
    {"id": "audio", "label": "Âm thanh", "qualities": ["128", "96", "64"]}
  ]
}
```

The exact list varies per URL. Do not hard-code this example in the Shortcut.

### 2. Resolve selected option

`POST /api/resolve`

- Video: `{"url":"https://...","mode":"video","quality":"1080"}`
- Audio: `{"url":"https://...","mode":"audio","quality":"128"}`
- Image: `{"url":"https://...","mode":"image","quality":"original"}`

When metadata inspection is configured, the Gateway rechecks the selected mode and quality before asking Cobalt to resolve it. An unavailable mode or quality is rejected instead of silently falling back to a different quality.

Responses:
- `{"status":"ready","downloadUrl":"https://..."}` for one media item.
- `{"status":"picker","items":[...]}` for multiple matching items.
- Structured error responses for unsupported, unavailable or locally-processed media.

## Required iOS Shortcut interaction
1. Receive URL from Share Sheet; if empty, read Clipboard.
2. POST the URL to `/api/inspect` with the bearer token.
3. Build the media-type choices from the returned `modes` array.
4. After the user chooses a mode, build the quality choices from that mode's `qualities` array.
5. POST URL, mode and selected quality to `/api/resolve`.
6. If the response is `picker`, let the user choose an item; otherwise use `downloadUrl`.
7. Save photos/videos to Photos and audio files to Files.

The uploaded Apple Shortcut package could not be decoded by the available tooling in this environment. Therefore the server endpoints and documented Shortcut flow are prepared on this feature branch, but the binary Shortcut itself has not been edited or re-exported. The final two selection steps must be applied in Apple Shortcuts and the shortcut re-exported from an Apple device.

## Notes
- Metadata availability depends on the source extractor. Login-only, private, DRM-protected, region-restricted or removed content may not be available.
- yt-dlp metadata can change with upstream platform changes; update it regularly.
- Cobalt remains the downloader. If Cobalt cannot resolve a source even though metadata was inspected, the API returns an error rather than promising a completed download.
- Some extractor responses require local remuxing/transcoding, which the current iOS Shortcut does not support.
- Respect copyright and platform terms.
