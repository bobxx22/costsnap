import { z } from "zod";
import type { ProofsResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import type { UiError } from "@/lib/contract";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { proofsOf } from "@/lib/proof-index";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;

const FOREIGN: UiError = { kind: "unknown", message: "Your proofs can only be opened from the CostSnap app.", retryable: false };
const UNREACHABLE: UiError = { kind: "network", message: "Your proofs cannot be loaded right now. Try again in a minute.", retryable: true };

/** The signed-in wallet's proofs the server holds, newest first, at most 200. */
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
  if (!cfg) return success<OkData<ProofsResponse>>({ proofs: [] });
  try {
    return success<OkData<ProofsResponse>>({ proofs: await proofsOf(cfg, auth.wallet) });
  } catch (err) {
    console.warn(`proofs: the database could not be read (${err instanceof HttpError ? err.message : "error"})`);
    return failure(UNREACHABLE, 503);
  }
}
