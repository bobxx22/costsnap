import { createHash } from "node:crypto";
import { createSolanaRpc } from "@solana/kit";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { AttestResponse } from "@/lib/api";
import { ATTESTATION_TTL_MS, parseAttestationText, sealMatches } from "@/lib/attestation";
import { AttestationSendError, MEMO_V2, MEMO_V4, sponsorFromSecret, verifyWalletSignature, writeAttestation } from "@/lib/attestation-tx";
import type { UiError } from "@/lib/contract";
import { env, MissingConfigError, publicBaseUrl, requireEnv, solanaNetwork, solanaRpcUrl } from "@/lib/env";
import { clientKey, takeLimit } from "@/lib/limits";

export const runtime = "nodejs";
export const maxDuration = 60;

const Body = z.object({
  wallet: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  message: z.string().min(20).max(1200),
  token: z.string().min(20).max(100),
  signature: z.string().min(80).max(100),
});

const fail = (error: UiError, status = 400) => NextResponse.json<AttestResponse>({ ok: false, error }, { status });

/**
 * Proofs being written or already written by this instance, by the hash of their text: a double tap or a retry
 * shares one transaction instead of paying for two. (Across instances, the 30-minute life of a text and the
 * per-wallet limit bound how often the same signed text can be written.)
 */
const writes = new Map<string, Promise<string>>();

export async function POST(req: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return fail({ kind: "unknown", message: "The request was not understood. Go back and try again.", retryable: false });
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
    const limit = await takeLimit("attest", clientKey(req.headers, body.wallet));
    if (!limit.ok) return fail(limit.error, 429);
    write = (async () => {
      const rpc = createSolanaRpc(solanaRpcUrl());
      const sponsor = await sponsorFromSecret(sponsorSecret);
      return writeAttestation({
        rpc,
        sponsor,
        text: body.message,
        signer: body.wallet,
        signature: new Uint8Array(signature),
        memoProgram: env("MEMO_PROGRAM") === "v2" ? MEMO_V2 : MEMO_V4,
      });
    })();
    writes.set(key, write);
    // A failed write may be retried; a confirmed one is remembered.
    write.catch(() => writes.delete(key));
    if (writes.size > 5000) writes.delete(writes.keys().next().value!);
  }

  try {
    return ok(await write);
  } catch (err) {
    if (err instanceof AttestationSendError && err.kind === "expired") {
      return fail({ kind: "network", message: "Solana did not confirm the proof in time. Try again.", retryable: true }, 504);
    }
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
