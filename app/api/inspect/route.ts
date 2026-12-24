import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Mode = "video" | "audio" | "image";

const VIDEO_QUALITIES = [
  { value: "4320", label: "4320p (8K)" },
  { value: "2160", label: "2160p (4K)" },
  { value: "1440", label: "1440p (2K)" },
  { value: "1080", label: "1080p (Full HD)" },
  { value: "720", label: "720p (HD)" },
  { value: "480", label: "480p" },
  { value: "360", label: "360p" },
  { value: "240", label: "240p" },
  { value: "144", label: "144p" },
  { value: "max", label: "Chất lượng cao nhất" }
];

const AUDIO_QUALITIES = [
  { value: "320", label: "320 kbps" },
  { value: "256", label: "256 kbps" },
  { value: "128", label: "128 kbps" },
  { value: "96", label: "96 kbps" },
  { value: "64", label: "64 kbps" },
  { value: "8", label: "8 kbps" }
];

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" }
  });

function authorized(req: NextRequest): boolean {
  const expected = process.env.API_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  const supplied = header.toLowerCase().startsWith("bearer ")
    ? header.slice(7).trim()
    : "";

  if (!expected || !supplied || supplied.length !== expected.length) return false;

  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  }
  return mismatch === 0;
}

function supportedPlatform(value: URL): boolean {
  const host = value.hostname.toLowerCase().replace(/^www\./, "");
  return (
    host === "tiktok.com" || host.endsWith(".tiktok.com") ||
    host === "facebook.com" || host.endsWith(".facebook.com") || host === "fb.watch" ||
    host === "instagram.com" || host.endsWith(".instagram.com") ||
    host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be"
  );
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return json({ error: "unauthorized", message: "Missing or invalid API token." }, 401);
  }

  let body: { url?: unknown; mode?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
  }

  const inputUrl = typeof body.url === "string" ? body.url.trim() : "";
  if (!inputUrl || inputUrl.length > 4096) {
    return json({ error: "invalid_url", message: "Provide a media URL." }, 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(inputUrl);
  } catch {
    return json({ error: "invalid_url", message: "The supplied URL is not valid." }, 400);
  }

  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !supportedPlatform(parsed)) {
    return json({
      error: "unsupported_platform",
      message: "Supported platforms: TikTok, Facebook, Instagram and YouTube."
    }, 400);
  }

  if (body.mode !== "video" && body.mode !== "audio" && body.mode !== "image") {
    return json({ error: "invalid_mode", message: "mode must be video, audio or image." }, 400);
  }

  const mode = body.mode as Mode;

  // These are supported quality choices, not a guarantee that the source
  // contains every resolution/bitrate. Cobalt selects the closest available
  // option when /api/resolve processes the selected value.
  const qualities = mode === "video"
    ? VIDEO_QUALITIES
    : mode === "audio"
      ? AUDIO_QUALITIES
      : [{ value: "original", label: "Chất lượng gốc" }];

  return json({
    status: "ok",
    mode,
    url: parsed.toString(),
    qualities,
    rawQualities: qualities.map((item) => item.value),
    selectedQuality: qualities[0].value,
    defaultQuality: qualities[0].value,
    qualityType: mode === "audio" ? "bitrate" : mode === "image" ? "original" : "resolution",
    note: mode === "image"
      ? "Ảnh được tải ở chất lượng gốc; không có lựa chọn độ phân giải riêng."
      : "Danh sách là các mức chất lượng được hỗ trợ; mức thực tế phụ thuộc video/nguồn."
  });
}

export async function GET() {
  return json({
    service: "universal-media-downloader-inspect",
    status: "ok",
    method: "POST",
    requiredHeaders: ["Authorization: Bearer <API_TOKEN>"],
    requiredBody: { url: "https://...", mode: "video | audio | image" }
  });
}
