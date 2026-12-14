import { NextResponse } from "next/server";
import { z } from "zod";
import type { MatchResponse } from "@/lib/api";
import { auditWith, latestRead } from "@/lib/audit";
import type { ReceiptFields, UiError } from "@/lib/contract";
import { MissingConfigError, env } from "@/lib/env";
import { later } from "@/lib/later";
import { clientHashes, clientKey, coinGeckoCallsAvailable, takeLimit } from "@/lib/limits";
import { defaultMatchDeps, runMatch, type MatchDeps } from "@/lib/match-service";
import { savePrepared, textSha256 } from "@/lib/proof-index";
import { declaresJson, fromAnotherSite, readBody } from "@/lib/request-guard";
import { supabaseConfig } from "@/lib/supabase";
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
  demo: z.boolean().optional(),
  paymentSignature: z
    .string()
    .regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/)
    .optional(),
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

const BAD_REQUEST: UiError = { kind: "unknown", message: "The request was not understood. Go back and try again.", retryable: false };

/** The instance has used its CoinGecko calls for the day: worded like the daily total, which it stands beside. */
const DEMO_OFF: UiError = { kind: "unknown", message: "Test mode is off on this server.", retryable: false };

const SEARCHES_PAUSED: UiError = {
  kind: "limit",
  message: "Today's limit of payment searches is reached. Try again after 00:00 UTC, or try the sample receipt.",
  retryable: false,
};

export async function POST(req: Request) {
  if (fromAnotherSite(req)) {
    return fail({ kind: "unknown", message: "Payments can only be searched from the CostSnap app.", retryable: false }, 403);
  }
  if (!declaresJson(req)) return fail(BAD_REQUEST, 415);
  let body: z.infer<typeof Body>;
  try {
    const text = await readBody(req, MAX_BODY_BYTES);
    if (text === null) return fail(BAD_REQUEST, 413);
    body = Body.parse(JSON.parse(text));
  } catch {
    return fail(BAD_REQUEST, 400);
  }

  // The sample searches one fixed public payment, which its own cache answers: a pasted transaction is never part of
  // it. A lookup by signature reads and prices a new transaction, so it always counts as a search ("match") and its
  // CoinGecko calls count against the instance's budget.
  if (body.sample === true && body.paymentSignature !== undefined) return fail(BAD_REQUEST, 400);
  // A search of a wallet counts against that wallet too. Searches of people's own receipts stop for the day once this
  // instance's CoinGecko calls reach the budget; the sample, which the cache answers, keeps working.
  const sample = body.sample === true;
  // Test mode (test builds only) is answered only while the server allows it, so it can be switched off.
  if (!sample && body.demo === true && env("ALLOW_DEMO_PAYER") !== "1") return fail(DEMO_OFF, 403);
  if (!sample && !coinGeckoCallsAvailable()) return fail(SEARCHES_PAUSED, 429);
  const limit = sample
    ? await takeLimit("sample_match", clientKey(req.headers))
    : await takeLimit("match", clientKey(req.headers, body.wallet));
  if (!limit.ok) return fail(limit.error, 429);

  let deps: MatchDeps;
  try {
    deps = defaultMatchDeps({ sample });
  } catch (err) {
    if (err instanceof MissingConfigError) {
      return fail({ kind: "unknown", message: "Matching is not available right now. Try again later.", retryable: true }, 503);
    }
    throw err;
  }

  const result = await runMatch(body, deps, Date.now());
  remember(req, body, result);
  if (!result.ok) return fail(result.error, STATUS[result.error.kind]);
  return NextResponse.json<MatchResponse>(result);
}

const FIELD_KEYS = ["date", "time", "timeZone", "amount", "currency", "merchant"] as const;

/**
 * After the answer: keeps the fields and valuation behind each offered text (so a written proof can be filed with
 * them), and logs what was asked and offered, with the fields the person changed since this phone read the receipt
 * (and which reading that was).
 */
function remember(req: Request, body: z.infer<typeof Body>, result: MatchResponse): void {
  const cfg = supabaseConfig();
  if (!cfg) return;
  const options = result.ok ? result.options : [];
  if (options.length > 0) later(() => savePrepared(cfg, body.wallet, options), "prepared texts");
  const receiptSha256 = body.receiptHash.toLowerCase();
  // The same salted hashes the log row gets: the reading compared with is this phone's own.
  const from = clientHashes(clientKey(req.headers));
  auditWith(req, "match", async () => {
    const read = await latestRead(cfg, receiptSha256, from).catch(() => null);
    return {
      kind: "match",
      wallet: body.wallet,
      receiptSha256,
      data: {
        fields: body.receipt,
        edited: read ? editedFields(read.data.fields, body.receipt) : null,
        readId: read?.id ?? null,
        sample: body.sample === true,
        demo: body.demo === true,
        paymentSignature: body.paymentSignature ?? null,
        options: options.map((o) => ({
          payment: o.candidate.payment.signature,
          token: o.candidate.payment.token.symbol,
          amount: o.candidate.payment.amount,
          score: o.candidate.score,
          textSha256: textSha256(o.attestation.message),
        })),
        suggested: result.ok ? result.suggested : null,
        ...(result.ok ? {} : { errorKind: result.error.kind }),
      },
    };
  });
}

/** The fields that differ from what was read, with both values; {} when nothing changed. */
function editedFields(read: unknown, submitted: ReceiptFields): Record<string, { before: unknown; after: unknown }> {
  const before = typeof read === "object" && read !== null ? (read as Record<string, unknown>) : {};
  const edited: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of FIELD_KEYS) {
    const was = before[key] ?? null;
    const now = submitted[key] ?? null;
    if (was !== now) edited[key] = { before: was, after: now };
  }
  return edited;
}
