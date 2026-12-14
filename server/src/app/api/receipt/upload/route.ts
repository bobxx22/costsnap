import { z } from "zod";
import type { UploadResponse } from "@/lib/api";
import { BAD_REQUEST, failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { ATTESTATION_TTL_MS, parseAttestationText, sealMatches } from "@/lib/attestation";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { env } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { clientKey, takeLimit, takeLocalLimit } from "@/lib/limits";
import { checkUpload, receiptState, stagingLink, type EnsureResult, type ReceiptState } from "@/lib/receipt-store";
import { SAMPLE } from "@/lib/sample";
import { supabaseConfig } from "@/lib/supabase";

export const runtime = "nodejs";
export const maxDuration = 60;

/** A prepared text and its seal; the file itself goes straight to storage. */
const MAX_BODY_BYTES = 4_096;

const Body = z.object({
  message: z.string().min(20).max(1200),
  token: z.string().min(20).max(100),
});

const FOREIGN: UiError = { kind: "unknown", message: "Receipts can only be saved from the CostSnap app.", retryable: false };
const NOT_OURS: UiError = { kind: "unknown", message: "This proof was not prepared here. Go back and match the payment again.", retryable: false };
const TOO_OLD: UiError = { kind: "unknown", message: "This proof was prepared too long ago. Go back and match the payment again.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Receipts cannot be saved right now. Try again later.", retryable: true };
const UNREACHABLE: UiError = {
  kind: "network",
  message: "Receipt storage cannot be reached right now. Try again in a minute.",
  retryable: true,
};

/** Uploads this instance is checking right now, by "<wallet>/<SHA-256>": each is read by one request at a time. */
const checking = new Set<string>();

/**
 * Makes sure the wallet that signs a prepared text holds the receipt file it names, before the wallet signs: answers
 * stored, or a link to PUT the file to (then the app asks again, and the server reads the file back and checks it).
 * The link is always for the wallet's own staging path: another wallet's checked file never counts, and no link ever
 * reaches the path a checked file is kept under. The text names a wallet but proves no control of it: the upload
 * makes an unconfirmed holder, which the wallet's own signature confirms in /api/attest.
 */
export async function POST(req: Request) {
  const refused = refuseForeign(req, FOREIGN);
  if (refused) return refused;
  const parsedBody = await parseBody(req, MAX_BODY_BYTES, Body);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body;

  const secret = env("SOLANA_SPONSOR_SECRET");
  if (!secret) return failure(OFF, 503);
  if (!sealMatches(body.message, body.token, secret)) return failure(NOT_OURS, 400);
  const parsed = parseAttestationText(body.message);
  if (!parsed) return failure(BAD_REQUEST, 400);
  const age = Date.now() - Date.parse(parsed.issuedAt);
  if (!(age >= -120_000 && age <= ATTESTATION_TTL_MS)) return failure(TOO_OLD, 400);

  // The bundled sample file is part of the server, and without storage there is nothing to hold (/api/attest does
  // not ask for the file then either).
  if (parsed.receiptHash === SAMPLE.receiptHash) return success<Stored>({ stored: true });
  const cfg = supabaseConfig();
  if (!cfg) return success<Stored>({ stored: true });

  // Counted per phone and network only: the wallet in the text is not proven, and counting it would let anyone use up
  // another wallet's uploads.
  const client = clientKey(req.headers);
  const calls = takeLocalLimit("upload_call", client);
  if (!calls.ok) return failure(calls.error, 429);

  let state: ReceiptState;
  try {
    state = await receiptState(cfg, parsed.receiptHash, parsed.signer);
  } catch (err) {
    return unreachable(err);
  }
  if (state.held) return success<Stored>({ stored: true });

  // Reading an upload back, and each link (up to 25 MiB stored for a while), is counted in the database before it
  // happens, for everyone together too.
  const units = await takeLimit("upload", client);
  if (!units.ok) return failure(units.error, 429);

  const key = `${parsed.signer}/${parsed.receiptHash}`;
  let result: EnsureResult;
  if (checking.has(key)) {
    // Another request is reading this upload right now: this one reads nothing and is answered as if nothing had
    // arrived yet. The next call sees what that check did.
    result = { stored: false, rejected: null, removed: false };
  } else {
    checking.add(key);
    try {
      result = await checkUpload(cfg, parsed.receiptHash, parsed.signer, state.file);
    } catch (err) {
      return unreachable(err);
    } finally {
      checking.delete(key);
    }
  }

  // Whoever had the text could have uploaded: the log says so.
  const event = { kind: "upload" as const, wallet: parsed.signer, receiptSha256: parsed.receiptHash };
  if (result.stored) {
    audit(req, { ...event, data: { stored: true, bytes: result.bytes, contentType: result.contentType, walletProven: false } });
    return success<Stored>({ stored: true });
  }
  if (result.rejected) {
    audit(req, { ...event, data: { stored: false, rejected: result.rejected, removed: result.removed, walletProven: false } });
  }

  let uploadUrl: string;
  try {
    uploadUrl = await stagingLink(cfg, parsed.receiptHash, parsed.signer);
  } catch (err) {
    return unreachable(err);
  }
  return success<Stored>({ stored: false, uploadUrl });
}

function unreachable(err: unknown) {
  console.warn(`receipt upload: storage failed (${err instanceof HttpError ? err.message : "error"})`);
  return failure(UNREACHABLE, 503);
}

type Stored = OkData<UploadResponse>;
