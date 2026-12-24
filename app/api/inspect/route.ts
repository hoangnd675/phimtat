import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function authorized(req: NextRequest): boolean {
  const expected = process.env.API_TOKEN ?? "";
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

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return json({ error: "unauthorized", message: "Missing or invalid API token." }, 401);
  }

  const metadataUrl = process.env.METADATA_API_URL;
  const metadataKey = process.env.METADATA_API_KEY;
  if (!metadataUrl || !metadataKey) {
    return json({
      error: "metadata_not_configured",
      message: "Media inspection is not configured yet.",
    }, 503);
  }

  let body: { url?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (typeof body.url !== "string" || body.url.length > 4096) {
    return json({ error: "invalid_url" }, 400);
  }

  try {
    const upstream = await fetch(`${metadataUrl.replace(/\/$/, "")}/inspect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": metadataKey,
        Accept: "application/json",
      },
      body: JSON.stringify({ url: body.url }),
      cache: "no-store",
      signal: AbortSignal.timeout(50000),
    });
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      return json({
        error: "inspection_failed",
        detail: typeof data?.detail === "string" ? data.detail : "The source could not be inspected.",
      }, upstream.status);
    }
    return json(data);
  } catch {
    return json({ error: "metadata_unreachable" }, 502);
  }
}
