# Universal Media Downloader

A private iOS Share Sheet downloader built from a Next.js API gateway and a self-hosted Cobalt extractor.

## Features
- Receive media links from the iOS Share Sheet.
- Video downloads with selectable quality: 4320p, 2160p, 1440p, 1080p, 720p, 480p, 360p, 240p and 144p (subject to source availability).
- Audio-only MP3 downloads with selectable bitrate: 320, 256, 128, 96, 64 or 8 kbps (subject to source availability).
- Image mode keeps photo/GIF entries from multi-item picker responses. Images are downloaded in their original available quality; Cobalt does not expose a separate image-resolution setting.
- Multi-item posts return a filtered picker list.
- Private resolver API protected by a bearer token.
- Separate Cobalt container protected by its own API key.
- Supabase records requests as processing or failed. A processing entry means a download URL was resolved; it does not claim that the iPhone has finished saving the file.

## Vercel projects
- Gateway: `universal-media-downloader-private` (Next.js, GitHub-linked).
- Extractor: `universal-media-downloader-extractor` (Cobalt container, repository root directory `extractor`).

## Environment variables

Gateway project:
- `API_TOKEN`: secret bearer token used by the iOS Shortcut.
- `COBALT_API_URL`: public base URL of the dedicated extractor project.
- `COBALT_API_KEY`: secret UUIDv4 API key shared with the extractor.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_LOG_TOKEN`: server-side history integration.

Extractor project:
- `API_URL`: its public base URL, including trailing slash.
- `COBALT_API_KEY`: same UUIDv4 key as the gateway.

The extractor generates its `keys.json` file at container startup from the secret environment variable. No API key is committed to the repository.

## API

`POST /api/resolve` with `Authorization: Bearer <API_TOKEN>` and JSON:

- Video: `{"url":"https://...","mode":"video","quality":"1080"}`
- Audio: `{"url":"https://...","mode":"audio","quality":"320"}`
- Image: `{"url":"https://...","mode":"image","quality":"original"}`

Video quality and audio bitrate are passed to Cobalt as `videoQuality` and `audioBitrate`. Image mode uses the original available image and filters gallery picker entries to photos/GIFs.

Responses:
- `{"status":"ready","downloadUrl":"https://..."}` for one media item.
- `{"status":"picker","items":[...]}` for multiple matching items.
- Structured `error` responses for unsupported, unavailable or locally-processed media.

## Shortcut flow
1. Receive URL from Share Sheet; if empty, read Clipboard.
2. Ask for Image / Video / Audio.
3. Ask for video resolution or audio bitrate. Image uses original quality.
4. POST to the gateway `/api/resolve` with the bearer token.
5. If the response is `picker`, choose one item; otherwise use `downloadUrl`.
6. Save photos/videos to Photos and audio files to Files.

## Notes
- Source availability varies. Login-only, private, DRM-protected, region-restricted or removed content may not be available.
- Some extractor responses require local remuxing/transcoding, which the current iOS Shortcut does not support.
- Respect copyright and platform terms.
- An iCloud Shortcut share link must be exported from Apple Shortcuts on an Apple device. The server cannot create an iCloud share URL on its own.
