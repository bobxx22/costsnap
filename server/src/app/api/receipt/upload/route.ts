import { z } from "zod";
import type { UploadResponse } from "@/lib/api";
import { BAD_REQUEST, failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { ATTESTATION_TTL_MS, parseAttestationText, sealMatches } from "@/lib/attestation";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { env } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { clientKey, takeLimit, takeLocalLimit } from "@/lib/limits";
import { ensureReceipt, stagingLink, type EnsureResult } from "@/lib/receipt-store";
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

/**
 * Makes sure the wallet that signs a prepared text holds the receipt file it names, before the wallet signs: answers
 * stored, or a link to PUT the file to (then the app asks again, and the server reads the file back and checks it).
 * The link is always for the wallet's own staging path: another wallet's checked file never counts, and no link ever
 * reaches the path a checked file is kept under.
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

  const client = clientKey(req.headers, parsed.signer);
  const calls = takeLocalLimit("upload_call", client);
  if (!calls.ok) return failure(calls.error, 429);

  let result: EnsureResult;
  try {
    result = await ensureReceipt(cfg, parsed.receiptHash, parsed.signer);
  } catch (err) {
    return unreachable(err);
  }

  const event = { kind: "upload" as const, wallet: parsed.signer, receiptSha256: parsed.receiptHash };
  if (result.stored) {
    if (result.via === "verified") audit(req, { ...event, data: { stored: true, bytes: result.bytes, contentType: result.contentType } });
    return success<Stored>({ stored: true });
  }
  if (result.rejected) audit(req, { ...event, data: { stored: false, rejected: result.rejected, removed: result.removed } });

  // Each link lets the phone store up to 25 MiB for a while: counted in the database, for everyone together too.
  const links = await takeLimit("upload", client);
  if (!links.ok) return failure(links.error, 429);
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
