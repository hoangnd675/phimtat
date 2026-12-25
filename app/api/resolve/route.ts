import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

type Mode = "video" | "audio" | "image";
type Platform = "tiktok" | "facebook" | "instagram" | "youtube";
type HistoryStatus = "processing" | "failed";

const VIDEO_QUALITIES = new Set(["4320", "2160", "1440", "1080", "720", "480", "360", "240", "144", "max"]);
const AUDIO_BITRATES = new Set(["320", "256", "128", "96", "64", "8"]);

const TRACKING_PARAMS = new Set([
  "is_from_webapp", "sender_device", "sender_web_id", "share_app_id",
  "share_item_id", "share_link_id", "share_author_id", "timestamp",
  "checksum", "_r", "_t", "lang_source", "ug_btm"
]);

function normalizeSourceUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  return url.toString();
}

function detectPlatform(url: URL): Platform | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "tiktok";
  if (host === "facebook.com" || host.endsWith(".facebook.com") || host === "fb.watch") return "facebook";
  if (host === "instagram.com" || host.endsWith(".instagram.com")) return "instagram";
  if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") return "youtube";
  return null;
}

async function logDownload(input: {
  source_url: string;
  platform: Platform;
  media_type: Mode;
  quality: string;
  status: HistoryStatus;
  file_name?: string;
  error_code?: string;
}) {
  const base = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const logToken = process.env.SUPABASE_LOG_TOKEN;
  if (!base || !anonKey || !logToken) return;

  try {
    const response = await fetch(`${base.replace(/\/$/, "")}/rest/v1/rpc/record_download_job`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        p_token: logToken,
        p_source_url: input.source_url,
        p_platform: input.platform,
        p_media_type: input.media_type,
        p_quality: input.quality,
        p_status: input.status,
        p_file_name: input.file_name ?? null,
        p_error_code: input.error_code ?? null
      }),
      signal: AbortSignal.timeout(4000),
      cache: "no-store"
    });
    if (!response.ok) console.error("Supabase history write failed", response.status);
  } catch (error) {
    console.error("Supabase history write error", error);
  }
}

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function authorized(req: NextRequest): boolean {
  const expected = process.env.API_TOKEN;
  const authHeader = req.headers.get("authorization") ?? "";
  const supplied = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (!expected || !supplied || supplied.length !== expected.length) return false;

  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  }
  return mismatch === 0;
}

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return json({ error: "unauthorized", message: "Missing or invalid API token." }, 401);
  }

  const endpoint = process.env.COBALT_INTERNAL_URL ?? process.env.COBALT_API_URL;
  if (!endpoint) {
    return json({ error: "extractor_not_configured", message: "The private extractor service is not connected." }, 503);
  }

  let body: { url?: unknown; mode?: unknown; quality?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  const rawInputUrl = typeof body.url === "string" ? body.url.trim() : "";
  if (!rawInputUrl || rawInputUrl.length > 4096) {
    return json({ error: "invalid_url", message: "Provide a media URL." }, 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawInputUrl);
  } catch {
    return json({ error: "invalid_url", message: "The supplied URL is not valid." }, 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return json({ error: "invalid_url_protocol" }, 400);
  }

  const inputUrl = normalizeSourceUrl(parsed.toString());\n  parsed = new URL(inputUrl);\n  const platform = detectPlatform(parsed);
  if (!platform) {
    return json({
      error: "unsupported_platform",
      message: "Supported platforms: TikTok, Facebook, Instagram and YouTube."
    }, 400);
  }

  if (body.mode !== "video" && body.mode !== "audio" && body.mode !== "image") {
    return json({ error: "invalid_mode", message: "mode must be video, audio or image." }, 400);
  }
  const mode = body.mode as Mode;
  const requestedQuality = typeof body.quality === "string" ? body.quality : "";

  let quality: string;
  if (mode === "video") {
    quality = VIDEO_QUALITIES.has(requestedQuality) ? requestedQuality : "1080";
  } else if (mode === "audio") {
    quality = AUDIO_BITRATES.has(requestedQuality) ? requestedQuality : "320";
  } else {
    quality = "original";
  }

  // Cobalt has no separate image-quality setting. Image mode uses its normal
  // media resolver and filters gallery results to photos/GIFs.
  const payload: Record<string, unknown> = {
    url: inputUrl,
    downloadMode: mode === "audio" ? "audio" : "auto",
    filenameStyle: "basic"
  };

  if (mode === "video") payload.videoQuality = quality;
  if (mode === "audio") {
    payload.audioFormat = "mp3";
    payload.audioBitrate = quality;
  }

  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json"
    };
    if (process.env.COBALT_API_KEY) {
      headers.Authorization = `Api-Key ${process.env.COBALT_API_KEY}`;
    }

    const upstream = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(50000),
      cache: "no-store"
    });

    const data = await upstream.json().catch(() => null) as Record<string, any> | null;
    const cobaltError = data?.error?.code ?? data?.text ?? null;

    if (data?.status === "error" || !upstream.ok) {
      // Cobalt sometimes rejects an otherwise public post. Try the separate
      // yt-dlp metadata service for progressive video before returning failure.
      if (mode === "video" && process.env.METADATA_API_URL && process.env.METADATA_API_KEY) {
        try {
          const fallback = await fetch(`${process.env.METADATA_API_URL.replace(/\\/$/, "")}/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-API-Key": process.env.METADATA_API_KEY, Accept: "application/json" },
            body: JSON.stringify({ url: inputUrl, mode, quality }),
            signal: AbortSignal.timeout(49000),
            cache: "no-store"
          });
          const fallbackData = await fallback.json().catch(() => null) as Record<string, any> | null;
          const fallbackUrl = safeHttpsUrl(fallbackData?.url);
          if (fallback.ok && fallbackData?.status === "ready" && fallbackUrl) {
            const title = typeof fallbackData.title === "string" ? fallbackData.title : "media";
            await logDownload({ source_url: inputUrl, platform, media_type: mode, quality, status: "processing", file_name: title });
            return json({ status: "ready", title, mode, quality, downloadUrl: fallbackUrl, expires: fallbackData.expires ?? null, extractor: "yt-dlp-fallback" });
          }
          console.warn("yt-dlp fallback did not resolve source", fallback.status, fallbackData?.detail ?? fallbackData?.error ?? "unknown");
        } catch (fallbackError) {
          console.warn("yt-dlp fallback failed", fallbackError);
        }
      }
      const errorCode = String(cobaltError ?? `extractor_http_${upstream.status}`);
      await logDownload({
        source_url: inputUrl,
        platform,
        media_type: mode,
        quality,
        status: "failed",
        error_code: errorCode
      });
      return json({
        error: "extractor_error",
        status: upstream.status,
        code: errorCode,
        detail: data?.error?.context ?? data?.text ?? "The source could not be processed."
      }, 502);
    }

    if (!data) {
      return json({ error: "invalid_extractor_response" }, 502);
    }

    // TikTok/Instagram carousels can return multiple photos/videos and
    // sometimes a separate soundtrack URL.
    if (mode === "audio" && typeof data.audio === "string") {
      const audioUrl = safeHttpsUrl(data.audio);
      if (!audioUrl) return json({ error: "invalid_audio_url" }, 502);

      const title = typeof data.audioFilename === "string" ? data.audioFilename : "audio.mp3";
      await logDownload({
        source_url: inputUrl, platform, media_type: mode, quality,
        status: "processing", file_name: title
      });
      return json({
        status: "ready", title, mode, quality,
        downloadUrl: audioUrl, expires: null
      });
    }

    if (data.status === "picker" && Array.isArray(data.picker)) {
      const allowedTypes = mode === "image"
        ? new Set(["photo", "gif"])
        : mode === "video"
          ? new Set(["video", "gif"])
          : new Set<string>();

      const items = data.picker
        .filter((item: any) => allowedTypes.has(String(item?.type)) && safeHttpsUrl(item?.url))
        .map((item: any, index: number) => ({
          label: item.type === "photo" ? `Ảnh ${index + 1}` : item.type === "gif" ? `GIF ${index + 1}` : `Video ${index + 1}`,
          url: safeHttpsUrl(item.url),
          type: item.type,
          thumbnail: safeHttpsUrl(item.thumb)
        }));

      if (items.length === 0) {
        await logDownload({
          source_url: inputUrl, platform, media_type: mode, quality,
          status: "failed", error_code: mode === "audio" ? "audio_not_available" : "no_matching_media"
        });
        return json({
          error: mode === "audio" ? "audio_not_available" : "no_matching_media",
          detail: mode === "audio"
            ? "This post did not provide a separate audio track."
            : "No media matching the selected type was found in this post."
        }, 422);
      }

      if (items.length === 1) {
        await logDownload({
          source_url: inputUrl, platform, media_type: mode, quality,
          status: "processing", file_name: String(data.filename ?? items[0].label)
        });
        return json({
          status: "ready",
          title: data.filename ?? items[0].label,
          mode,
          quality,
          mediaType: items[0].type,
          downloadUrl: items[0].url,
          expires: null
        });
      }

      await logDownload({
        source_url: inputUrl, platform, media_type: mode, quality,
        status: "processing", file_name: String(data.filename ?? "media")
      });
      return json({ status: "picker", title: data.filename ?? "media", mode, quality, items });
    }

    // Cobalt local-processing responses need a client-side remux/transcode.
    // The iOS Shortcut currently cannot perform that processing safely.
    if (data.status === "local-processing") {
      await logDownload({
        source_url: inputUrl, platform, media_type: mode, quality,
        status: "failed", error_code: "local_processing_required"
      });
      return json({
        error: "local_processing_required",
        detail: "This source requires local media processing, which the current iPhone Shortcut does not support."
      }, 422);
    }

    const resultUrl = safeHttpsUrl(data.url);
    if (!resultUrl) {
      return json({
        error: "no_download_url",
        detail: "Extractor did not return a secure HTTPS media URL.",
        extractorStatus: data.status ?? "unknown"
      }, 502);
    }

    const title = typeof data.filename === "string" ? data.filename : "media";
    await logDownload({
      source_url: inputUrl,
      platform,
      media_type: mode,
      quality,
      status: "processing",
      file_name: title
    });

    return json({
      status: "ready",
      title,
      mode,
      quality,
      downloadUrl: resultUrl,
      expires: data.expires ?? null
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown upstream error";
    await logDownload({
      source_url: inputUrl,
      platform,
      media_type: mode,
      quality,
      status: "failed",
      error_code: "extractor_unreachable"
    });
    return json({ error: "extractor_unreachable", detail: message }, 502);
  }
}
