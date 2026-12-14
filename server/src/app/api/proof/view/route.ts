import { audit } from "@/lib/audit";
import { env, publicBaseUrl } from "@/lib/env";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { proofRow } from "@/lib/proof-index";
import { heldFile, receiptExtension, receiptLink } from "@/lib/receipt-store";
import { SAMPLE } from "@/lib/sample";
import { supabaseConfig } from "@/lib/supabase";
import { viewKeyMatches } from "@/lib/view-key";

export const runtime = "nodejs";
export const maxDuration = 30;

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
/** How long the link to the file works. */
const LINK_TTL_SEC = 5 * 60;

const NO_STORE = { "cache-control": "no-store" };
const notFound = () => new Response("Not found", { status: 404, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });

/**
 * The receipt file of a proof, for whoever holds the proof's private view link: a valid key for a proof whose signer
 * holds its file (that wallet's own upload was checked) answers 302 to a storage link valid 5 minutes (with
 * download=1, one that saves the file). Anything else is 404, the same for a wrong key as for a file that is not held.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const sig = url.searchParams.get("sig") ?? "";
  const key = url.searchParams.get("k");
  const secret = env("SOLANA_SPONSOR_SECRET");
  if (!SIGNATURE.test(sig) || !secret || !viewKeyMatches(sig, key, secret)) return notFound();
  if (!takeLocalLimit("proof", clientKey(req.headers)).ok) {
    return new Response("Too many requests", { status: 429, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
  }
  const cfg = supabaseConfig();
  if (!cfg) return notFound();
  const download = url.searchParams.get("download") === "1";
  try {
    const row = await proofRow(cfg, sig);
    const hash = row?.receipt_sha256;
    if (!row || !hash) return notFound();
    let location: string;
    if (hash === SAMPLE.receiptHash) {
      // The bundled sample file is public on the site.
      location = `${publicBaseUrl()}/sample-receipt.png`;
    } else {
      const file = await heldFile(cfg, hash, row.signer);
      if (!file) return notFound();
      location = await receiptLink(cfg, hash, LINK_TTL_SEC);
      if (download) location += `${location.includes("?") ? "&" : "?"}download=${encodeURIComponent(`receipt-${hash.slice(0, 8)}.${receiptExtension(file.contentType)}`)}`;
    }
    audit(req, { kind: "proof_file", wallet: row.signer, receiptSha256: hash, proofSignature: sig, data: { via: "view_link", download } });
    return new Response(null, { status: 302, headers: { ...NO_STORE, location } });
  } catch (err) {
    console.warn(`proof view: storage failed (${err instanceof HttpError ? err.message : "error"})`);
    return new Response("Receipt storage cannot be reached right now. Try again in a minute.", {
      status: 503,
      headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" },
    });
  }
}
