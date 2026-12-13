import { audit } from "@/lib/audit";
import { HttpError } from "@/lib/http";
import { applyIdentityEvent, checkWebhook, diditConfig, identityEvent } from "@/lib/identity";
import { readBodyBytes } from "@/lib/request-guard";
import { supabaseConfig } from "@/lib/supabase";

export const runtime = "nodejs";
export const maxDuration = 30;

/** A webhook with its decision is some kilobytes; this leaves plenty of room. */
const MAX_BODY_BYTES = 1024 * 1024;

const answer = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

/**
 * Status changes of identity checks, from Didit. The raw body must carry Didit's signature (X-Signature or
 * X-Signature-V2) and be at most 5 minutes old (X-Timestamp). Only the session's status and environment are kept; the
 * decision with the person's data is never read. 200 when handled (or not about a check here); 500 when the database
 * failed, so Didit sends it again.
 */
export async function POST(req: Request) {
  const didit = diditConfig();
  const cfg = supabaseConfig();
  if (!didit || !cfg) return answer(503);
  const raw = await readBodyBytes(req, MAX_BODY_BYTES).catch(() => null);
  if (raw === null) return answer(413);
  if (checkWebhook(raw, req.headers, didit.webhookSecret) !== "ok") return answer(401);

  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    return answer(400);
  }
  const event = identityEvent(body);
  if (!event) return answer(200);
  try {
    const result = await applyIdentityEvent(cfg, event);
    // Didit's servers made the call: the log keeps no network or device for it, and only the status.
    if (result === "applied") audit({ headers: new Headers() }, { kind: "identity_update", wallet: event.wallet, data: { status: event.status } });
    return answer(200);
  } catch (err) {
    console.warn(`identity webhook: the database failed (${err instanceof HttpError ? err.message : "error"})`);
    return answer(500);
  }
}
