import { z } from "zod";
import type { IdentityStartResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { HttpError } from "@/lib/http";
import { DiditError, diditConfig, startIdentityCheck, type StartResult } from "@/lib/identity";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;

const FOREIGN: UiError = { kind: "unknown", message: "Identity checks can only be started from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Identity checks are not available right now. Try again later.", retryable: false };
const SERVICE_DOWN: UiError = {
  kind: "network",
  message: "The identity check service cannot be reached right now. Try again in a minute.",
  retryable: true,
};
const UNREACHABLE: UiError = { kind: "network", message: "Identity checks cannot be started right now. Try again in a minute.", retryable: true };

/**
 * A link to a passport or ID check with Didit for the signed-in wallet, or none when the wallet passed it already.
 * Didit reports the result to /api/identity/webhook; the app reads it through /api/me.
 */
export async function POST(req: Request) {
  const refused = refuseForeign(req, FOREIGN);
  if (refused) return refused;
  const auth = requireSession(req);
  if (!auth.ok) return auth.response;
  const parsed = await parseBody(req, MAX_BODY_BYTES, z.object({}));
  if (!parsed.ok) return parsed.response;
  const limit = takeLocalLimit("account", clientKey(req.headers, auth.wallet));
  if (!limit.ok) return failure(limit.error, 429);

  const cfg = supabaseConfig();
  const didit = diditConfig();
  if (!cfg || !didit) return failure(OFF, 503);
  let result: StartResult;
  try {
    result = await startIdentityCheck(cfg, didit, auth.wallet);
  } catch (err) {
    console.warn(`identity start: failed (${err instanceof HttpError ? err.message : "error"})`);
    return err instanceof DiditError ? failure(SERVICE_DOWN, 502) : failure(UNREACHABLE, 503);
  }
  if (result.started) {
    audit(req, { kind: "identity_start", wallet: auth.wallet, data: { provider: "didit", sessionId: result.sessionId, status: result.status } });
  }
  return success<OkData<IdentityStartResponse>>({ url: result.url, identity: result.identity });
}
