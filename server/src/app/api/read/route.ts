import { NextResponse } from "next/server";
import { z } from "zod";
import type { ReadResponse } from "@/lib/api";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { clientKey, recordSpend, spendAvailable, takeLimit } from "@/lib/limits";
import { MAX_BASE64_CHARS, READ_STATUS, prepareReceiptFile, readDepsFromEnv, readReceipt } from "@/lib/read-receipt";
import { declaresJson, fromAnotherSite, readBody } from "@/lib/request-guard";

export const runtime = "nodejs";
export const maxDuration = 30;

/** The file's base64 plus room for the rest of the JSON. */
const MAX_BODY_BYTES = MAX_BASE64_CHARS + 8 * 1024;

const Body = z.object({
  mime: z.string().max(100),
  data: z.string().min(1),
  timeZone: z.string().min(1).max(64),
  // The SHA-256 of the original file kept on the phone: ties this reading to a later proof in the activity log.
  receiptHash: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .transform((h) => h.toLowerCase())
    .optional(),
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

// The receipt and its fields are private: never cached, never logged.
const NO_STORE = { "cache-control": "no-store" };

const fail = (error: UiError, status: number) =>
  NextResponse.json<ReadResponse>({ ok: false, error }, { status, headers: NO_STORE });

export async function POST(req: Request) {
  if (fromAnotherSite(req)) return fail(FOREIGN, 403);
  if (!declaresJson(req)) return fail(BAD_REQUEST, 415);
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
  // What was read, never the file. The wallet is not known yet at this step.
  audit(req, {
    kind: "read",
    receiptSha256: parsed.receiptHash ?? null,
    data: result.ok
      ? { ok: true, fields: result.fields, unsure: result.fields.unsure, costUsd: result.costUsd }
      : { ok: false, reason: result.reason, costUsd: result.costUsd },
  });
  if (!result.ok) {
    // Only the outcome: never the file or anything read from it.
    console.warn(`read: ${result.reason}`);
    return fail(result.error, READ_STATUS[result.reason]);
  }
  return NextResponse.json<ReadResponse>({ ok: true, fields: result.fields }, { headers: NO_STORE });
}
