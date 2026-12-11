import { NextResponse } from "next/server";
import { z } from "zod";
import type { ReadResponse } from "@/lib/api";
import type { UiError } from "@/lib/contract";
import { clientKey, recordSpend, spendAvailable, takeLimit } from "@/lib/limits";
import { MAX_BASE64_CHARS, READ_STATUS, prepareReceiptFile, readDepsFromEnv, readReceipt } from "@/lib/read-receipt";

export const runtime = "nodejs";
export const maxDuration = 30;

/** The file's base64 plus room for the rest of the JSON. */
const MAX_BODY_BYTES = MAX_BASE64_CHARS + 8 * 1024;

const Body = z.object({
  mime: z.string().max(100),
  data: z.string().min(1),
  timeZone: z.string().min(1).max(64),
});

const BAD_REQUEST: UiError = {
  kind: "unknown",
  message: "The request was not understood. Update the app and try again.",
  retryable: false,
};
const TOO_LARGE: UiError = {
  kind: "unreadable_receipt",
  message: "The file is larger than 4.5 MB. Take the photo again or choose a smaller file.",
  retryable: false,
};
const PAUSED: UiError = {
  kind: "limit",
  message: "Receipt reading is paused until 00:00 UTC. Enter the fields by hand.",
  retryable: false,
};
const FOREIGN: UiError = { kind: "unknown", message: "Receipts can only be read from the CostSnap app.", retryable: false };

/**
 * A request a browser sent from another site's page, which could otherwise spend the reading budget through
 * its visitors. The app sends neither header.
 */
function fromAnotherSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (req.headers.get("host") ?? new URL(req.url).host);
  } catch {
    return true;
  }
}

// The receipt and its fields are private: never cached, never logged.
const NO_STORE = { "cache-control": "no-store" };

const fail = (error: UiError, status: number) =>
  NextResponse.json<ReadResponse>({ ok: false, error }, { status, headers: NO_STORE });

/** The body as text, or null once it grows past `max` bytes (whatever Content-Length said). */
async function readBody(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(req: Request) {
  if (fromAnotherSite(req)) return fail(FOREIGN, 403);
  const text = await readBody(req, MAX_BODY_BYTES).catch(() => undefined);
  if (text === null) return fail(TOO_LARGE, 413);
  let parsed: z.infer<typeof Body>;
  try {
    parsed = Body.parse(JSON.parse(text ?? ""));
  } catch {
    return fail(BAD_REQUEST, 400);
  }

  // Size, type and time zone first, so a file that cannot be read does not use up the limits.
  const file = prepareReceiptFile(parsed);
  if (!file.ok) return fail(file.error, READ_STATUS[file.reason]);

  const limit = await takeLimit("read", clientKey(req.headers));
  if (!limit.ok) return fail(limit.error, 429);
  if (!(await spendAvailable())) return fail(PAUSED, 503);

  const result = await readReceipt(parsed, readDepsFromEnv());
  if (result.costUsd > 0) await recordSpend(result.costUsd);
  if (!result.ok) {
    // Only the outcome: never the file or anything read from it.
    console.warn(`read: ${result.reason}`);
    return fail(result.error, READ_STATUS[result.reason]);
  }
  return NextResponse.json<ReadResponse>({ ok: true, fields: result.fields }, { headers: NO_STORE });
}
