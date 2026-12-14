import { z } from "zod";
import type { ProofFileResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { publicBaseUrl } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { proofRow } from "@/lib/proof-index";
import { heldFile, receiptLink } from "@/lib/receipt-store";
import { SAMPLE } from "@/lib/sample";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;
/** How long the link to the file works. */
const LINK_TTL_SEC = 5 * 60;

const Body = z.object({ proof: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/) });

const FOREIGN: UiError = { kind: "unknown", message: "Receipt files can only be opened from the CostSnap app.", retryable: false };
// The same answer for a proof of another wallet as for an unknown one: it says nothing about other wallets.
const NOT_HELD: UiError = { kind: "unknown", message: "CostSnap holds no receipt file for this proof.", retryable: false };
const UNREACHABLE: UiError = {
  kind: "network",
  message: "Receipt storage cannot be reached right now. Try again in a minute.",
  retryable: true,
};

/**
 * A link, valid 5 minutes, to the receipt file of one of the signed-in wallet's proofs, when that wallet holds the
 * file (its own upload of it was checked): naming another wallet's file in a proof never opens it.
 */
export async function POST(req: Request) {
  const refused = refuseForeign(req, FOREIGN);
  if (refused) return refused;
  const auth = requireSession(req);
  if (!auth.ok) return auth.response;
  const parsed = await parseBody(req, MAX_BODY_BYTES, Body);
  if (!parsed.ok) return parsed.response;
  const limit = takeLocalLimit("account", clientKey(req.headers, auth.wallet));
  if (!limit.ok) return failure(limit.error, 429);

  const cfg = supabaseConfig();
  if (!cfg) return failure(NOT_HELD, 404);
  const proof = parsed.body.proof;
  try {
    const row = await proofRow(cfg, proof);
    const hash = row && row.signer === auth.wallet ? row.receipt_sha256 : null;
    if (!hash) return failure(NOT_HELD, 404);
    const expiresAt = new Date(Date.now() + LINK_TTL_SEC * 1000).toISOString();
    let link: OkData<ProofFileResponse>;
    if (hash === SAMPLE.receiptHash) {
      // The bundled sample file is public on the site.
      link = { url: `${publicBaseUrl()}/sample-receipt.png`, contentType: "image/png", expiresAt };
    } else {
      const file = await heldFile(cfg, hash, auth.wallet);
      if (!file) return failure(NOT_HELD, 404);
      link = { url: await receiptLink(cfg, hash, LINK_TTL_SEC), contentType: file.contentType, expiresAt };
    }
    audit(req, { kind: "proof_file", wallet: auth.wallet, receiptSha256: hash, proofSignature: proof, data: { contentType: link.contentType } });
    return success<OkData<ProofFileResponse>>(link);
  } catch (err) {
    console.warn(`proof file: storage failed (${err instanceof HttpError ? err.message : "error"})`);
    return failure(UNREACHABLE, 503);
  }
}
