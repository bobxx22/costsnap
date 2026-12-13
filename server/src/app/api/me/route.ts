import { z } from "zod";
import type { MeResponse } from "@/lib/api";
import { accountOf } from "@/lib/account";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import type { UiError } from "@/lib/contract";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;

const FOREIGN: UiError = { kind: "unknown", message: "Your account can only be opened from the CostSnap app.", retryable: false };

/** The signed-in wallet's account. Answers without Supabase too, with the features that need it off. */
export async function POST(req: Request) {
  const refused = refuseForeign(req, FOREIGN);
  if (refused) return refused;
  const auth = requireSession(req);
  if (!auth.ok) return auth.response;
  const parsed = await parseBody(req, MAX_BODY_BYTES, z.object({}));
  if (!parsed.ok) return parsed.response;
  const limit = takeLocalLimit("account", clientKey(req.headers, auth.wallet));
  if (!limit.ok) return failure(limit.error, 429);
  return success<OkData<MeResponse>>({ account: await accountOf(auth.wallet) });
}
