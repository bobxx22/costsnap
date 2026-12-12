import { NextResponse } from "next/server";
import { z } from "zod";
import type { MatchResponse } from "@/lib/api";
import type { UiError } from "@/lib/contract";
import { MissingConfigError } from "@/lib/env";
import { clientKey, takeLimit } from "@/lib/limits";
import { defaultMatchDeps, runMatch, type MatchDeps } from "@/lib/match-service";
import { isValidTimeZone } from "@/lib/time";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Bodies are a few hundred bytes; anything far larger is refused unread. */
const MAX_BODY_BYTES = 16_384;

const Receipt = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable(),
  timeZone: z.string().min(1).max(64).refine(isValidTimeZone),
  amount: z.number().positive().max(1e12),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase()),
  merchant: z.string().max(200).nullable(),
  unsure: z.array(z.enum(["date", "time", "amount", "currency", "merchant"])).max(5),
});

const Body = z.object({
  wallet: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  receipt: Receipt,
  receiptHash: z.string().regex(/^[0-9a-fA-F]{64}$/),
  sample: z.boolean().optional(),
});

const STATUS: Record<UiError["kind"], number> = {
  network: 502,
  rate_unavailable: 422,
  limit: 429,
  unknown: 500,
  no_payments: 404,
  unreadable_receipt: 422,
  sign_rejected: 400,
};

const fail = (error: UiError, status: number) => NextResponse.json<MatchResponse>({ ok: false, error }, { status });

export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    const declared = Number(req.headers.get("content-length"));
    if (declared > MAX_BODY_BYTES) throw new Error("too large");
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) throw new Error("too large");
    body = Body.parse(JSON.parse(text));
  } catch {
    return fail({ kind: "unknown", message: "The request was not understood. Go back and try again.", retryable: false }, 400);
  }

  const limit = await takeLimit("match", clientKey(req.headers));
  if (!limit.ok) return fail(limit.error, 429);

  let deps: MatchDeps;
  try {
    deps = defaultMatchDeps();
  } catch (err) {
    if (err instanceof MissingConfigError) {
      return fail({ kind: "unknown", message: "Matching is not available right now. Try again later.", retryable: true }, 503);
    }
    throw err;
  }

  const result = await runMatch(body, deps, Date.now());
  if (!result.ok) return fail(result.error, STATUS[result.error.kind]);
  return NextResponse.json<MatchResponse>(result);
}
