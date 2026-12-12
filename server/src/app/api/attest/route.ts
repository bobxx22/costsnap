import { createHash } from "node:crypto";
import { createSolanaRpc } from "@solana/kit";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AttestResponse } from "@/lib/api";
import { ATTESTATION_TTL_MS, parseAttestationText, sealMatches } from "@/lib/attestation";
import {
  AttestationSendError,
  feePayerKnown,
  MEMO_V2,
  MEMO_V4,
  noteUnfunded,
  paidBySponsor,
  settlePendingProof,
  sponsorFromSecret,
  sponsorProofCandidates,
  unfundedRecently,
  verifyWalletSignature,
  writeAttestation,
  type PendingProof,
} from "@/lib/attestation-tx";
import type { UiError } from "@/lib/contract";
import { env, MissingConfigError, publicBaseUrl, requireEnv, solanaNetwork, solanaRpcUrl } from "@/lib/env";
import { clientKey, proofsPerDay, refundLimit, takeLimit } from "@/lib/limits";
import { declaresJson, fromAnotherSite, readBody } from "@/lib/request-guard";

export const runtime = "nodejs";
export const maxDuration = 60;

const Body = z.object({
  wallet: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  message: z.string().min(20).max(1200),
  token: z.string().min(20).max(100),
  signature: z.string().min(80).max(100),
});

/** A signed text with room to spare; the text itself is at most 1,200 characters. */
const MAX_BODY_BYTES = 4_096;

const fail = (error: UiError, status = 400) => NextResponse.json<AttestResponse>({ ok: false, error }, { status });

const BAD_REQUEST: UiError = { kind: "unknown", message: "The request was not understood. Go back and try again.", retryable: false };
const DAILY_CAP: UiError = { kind: "limit", message: "Today's limit of proofs is reached. Try again after 00:00 UTC.", retryable: false };
const PAUSED: UiError = { kind: "unknown", message: "Proofs are paused right now. Try again later.", retryable: false };

/** The proof has to be confirmed, or handed back as still pending, this long after the request came in. */
const ANSWER_WITHIN_MS = 50_000;

/** A limit reached inside a write: answered with 429 and the limit's own message. */
class LimitReached extends Error {
  constructor(readonly error: UiError) {
    super(error.message);
    this.name = "LimitReached";
  }
}

type Rpc = ReturnType<typeof createSolanaRpc>;
type Sponsor = Parameters<typeof sponsorProofCandidates>[1];

/** Who paid is read a few transactions at a time... */
const PAYER_READS_AT_ONCE = 20;
/** ...for at most this many copies of the text... */
const MAX_COPY_READS = 20;
/** ...and, per request, at most this many of the day's transactions this instance has not read before. */
const MAX_NEW_PAYER_READS = 100;

const isSampleText = (text: string) => text.includes("\nsample: ");

/**
 * The sponsor's proofs on chain, which every server instance sees: whether this exact text is already written
 * (a retry after a lost answer, or the same request on another instance), and whether the sponsor has paid for
 * the day's proofs of this kind (proofsPerDay: samples and people's own receipts apart) already. Only transactions
 * the sponsor paid for count: anyone can mention the sponsor or copy the memo format. Who paid is read only for
 * copies of this text, and for the day's candidates when they alone would fill the day, with a bound per request:
 * a flood of copies makes the count fail open, never slow. A failed read lets the write go ahead: when Solana
 * cannot be reached, the write finds out itself.
 */
async function sponsorDay(
  rpc: Rpc,
  sponsor: Sponsor,
  text: string,
  sample: boolean,
): Promise<{ existing: string | null; full: boolean }> {
  const cap = proofsPerDay(sample);
  const nowSec = Math.floor(Date.now() / 1000);
  const dayStartSec = nowSec - (nowSec % 86_400);
  // A text lives 30 minutes, so its copy may be from just before midnight.
  const sinceSec = Math.min(dayStartSec, nowSec - Math.ceil(ATTESTATION_TTL_MS / 1000) - 300);
  try {
    const candidates = await sponsorProofCandidates(rpc, sponsor, sinceSec);
    const copies = candidates.filter((c) => c.text === text).slice(0, MAX_COPY_READS);
    const copyPaid = await Promise.all(copies.map((c) => paidBySponsor(rpc, c.signature, sponsor).catch(() => false)));
    const copy = copies.find((_, i) => copyPaid[i]);
    if (copy) return { existing: copy.signature, full: false };
    const today = candidates.filter(
      (c) => (c.blockTimeSec === null || c.blockTimeSec >= dayStartSec) && isSampleText(c.text) === sample,
    );
    if (today.length < cap) return { existing: null, full: false };
    let paid = 0;
    let newReads = MAX_NEW_PAYER_READS;
    for (let i = 0; i < today.length && paid < cap; i += PAYER_READS_AT_ONCE) {
      const batch = today.slice(i, i + PAYER_READS_AT_ONCE).filter((c) => feePayerKnown(c.signature) || newReads-- > 0);
      const results = await Promise.all(batch.map((c) => paidBySponsor(rpc, c.signature, sponsor).catch(() => false)));
      paid += results.filter(Boolean).length;
    }
    return { existing: null, full: paid >= cap };
  } catch {
    return { existing: null, full: false };
  }
}

/**
 * Proofs being written or already written by this instance, by the hash of their text: a double tap or a retry
 * shares one transaction instead of paying for two. Across instances, sponsorDay finds a text already on chain.
 */
const writes = new Map<string, Promise<string>>();

/**
 * Proofs this instance sent but stopped waiting for while they could still land, by the hash of their text. A
 * retry of the same text waits for that transaction instead of sending a second one.
 */
const unconfirmed = new Map<string, PendingProof>();

export async function POST(req: Request) {
  const startedAt = Date.now();
  if (fromAnotherSite(req)) {
    return fail({ kind: "unknown", message: "Proofs can only be written from the CostSnap app.", retryable: false }, 403);
  }
  if (!declaresJson(req)) return fail(BAD_REQUEST, 415);
  let body: z.infer<typeof Body>;
  try {
    const text = await readBody(req, MAX_BODY_BYTES);
    if (text === null) return fail(BAD_REQUEST, 413);
    body = Body.parse(JSON.parse(text));
  } catch {
    return fail(BAD_REQUEST);
  }

  let sponsorSecret: string;
  try {
    sponsorSecret = requireEnv("SOLANA_SPONSOR_SECRET");
  } catch (err) {
    if (err instanceof MissingConfigError) {
      return fail({ kind: "unknown", message: "Proofs cannot be written right now. Try again later.", retryable: true }, 503);
    }
    throw err;
  }

  // Everything that does not cost anything is checked before a request counts against the limits, so junk
  // requests cannot use up the daily total, a device or a wallet.
  if (!sealMatches(body.message, body.token, sponsorSecret)) {
    return fail({ kind: "unknown", message: "This proof was not prepared here. Go back and match the payment again.", retryable: false });
  }
  const parsed = parseAttestationText(body.message);
  if (!parsed || parsed.signer !== body.wallet) {
    return fail({ kind: "unknown", message: "This proof belongs to another wallet. Connect that wallet or match again.", retryable: false });
  }
  const age = Date.now() - Date.parse(parsed.issuedAt);
  if (!(age >= -120_000 && age <= ATTESTATION_TTL_MS)) {
    return fail({ kind: "unknown", message: "This proof was prepared too long ago. Go back and match the payment again.", retryable: false });
  }
  const signature = Buffer.from(body.signature, "base64");
  const message = new TextEncoder().encode(body.message);
  if (signature.length !== 64 || !(await verifyWalletSignature(body.wallet, message, new Uint8Array(signature)))) {
    return fail({ kind: "sign_rejected", message: "The wallet's signature does not match the proof. Sign again.", retryable: true });
  }

  const key = createHash("sha256").update(body.message).digest("hex");
  let write = writes.get(key);
  if (!write) {
    // Stored before its first await, so a second request with the same text waits for this write instead of
    // counting and paying for one of its own.
    write = (async () => {
      const rpc = createSolanaRpc(solanaRpcUrl());
      const pending = unconfirmed.get(key);
      if (pending) {
        // Throws "unconfirmed" again while the earlier transaction may still land.
        const landed = await settlePendingProof(rpc, pending);
        unconfirmed.delete(key);
        if (landed) return landed;
      }
      // Right after the sponsor could not pay, refuse at once: no count, no reads of Solana.
      if (unfundedRecently()) throw new AttestationSendError("the sponsor could not pay a moment ago", "unfunded");
      const kind = parsed.sample ? "sample_attest" : "attest";
      const client = clientKey(req.headers, body.wallet);
      const limit = await takeLimit(kind, client);
      if (!limit.ok) throw new LimitReached(limit.error);
      const sponsor = await sponsorFromSecret(sponsorSecret);
      const day = await sponsorDay(rpc, sponsor.address, body.message, parsed.sample !== null);
      if (day.existing) {
        // Already on chain: nothing was spent, so it does not count.
        refundLimit(kind, client);
        return day.existing;
      }
      if (day.full) throw new LimitReached(DAILY_CAP);
      try {
        return await writeAttestation({
          rpc,
          sponsor,
          text: body.message,
          signer: body.wallet,
          signature: new Uint8Array(signature),
          memoProgram: env("MEMO_PROGRAM") === "v2" ? MEMO_V2 : MEMO_V4,
          deadline: startedAt + ANSWER_WITHIN_MS,
        });
      } catch (err) {
        if (err instanceof AttestationSendError && err.kind === "unconfirmed" && err.pending) {
          if (unconfirmed.size >= 1000) unconfirmed.delete(unconfirmed.keys().next().value!);
          unconfirmed.set(key, err.pending);
        }
        if (err instanceof AttestationSendError && err.kind === "unfunded") {
          // Nothing was sent, so it does not count. For the owner, in the server log: the sponsor key needs SOL.
          noteUnfunded();
          refundLimit(kind, client);
          console.error("Proofs: the sponsor key has too little SOL to pay fees");
        }
        throw err;
      }
    })();
    writes.set(key, write);
    // A failed write may be retried; a confirmed one is remembered.
    write.catch(() => writes.delete(key));
    if (writes.size > 5000) writes.delete(writes.keys().next().value!);
  }

  try {
    return ok(await write);
  } catch (err) {
    if (err instanceof LimitReached) return fail(err.error, 429);
    if (err instanceof AttestationSendError && err.kind === "unconfirmed") {
      return fail({ kind: "network", message: "Solana has not confirmed the proof yet. Try again in a minute.", retryable: true }, 504);
    }
    if (err instanceof AttestationSendError && err.kind === "expired") {
      return fail({ kind: "network", message: "Solana did not confirm the proof in time. Try again.", retryable: true }, 504);
    }
    if (err instanceof AttestationSendError && err.kind === "unfunded") return fail(PAUSED, 503);
    if (err instanceof AttestationSendError) {
      return fail({ kind: "unknown", message: "Solana refused the proof. Try again in a minute.", retryable: true }, 502);
    }
    return fail({ kind: "network", message: "No connection to Solana. Your receipt is kept; try again.", retryable: true }, 502);
  }
}

function ok(signature: string) {
  return NextResponse.json<AttestResponse>({
    ok: true,
    signature,
    network: solanaNetwork(),
    verifyUrl: `${publicBaseUrl()}/p/${signature}`,
    createdAt: new Date().toISOString(),
  });
}
