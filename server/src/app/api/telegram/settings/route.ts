import { z } from "zod";
import type { TelegramSettingsResponse } from "@/lib/api";
import { telegramFromRow } from "@/lib/account";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";
import { linkOf, setAutoSend, unlinkWallet } from "@/lib/telegram";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;

const Body = z.object({ autoSend: z.boolean().optional(), unlink: z.boolean().optional() });

const FOREIGN: UiError = { kind: "unknown", message: "Telegram settings can only be changed from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Telegram is not available right now. Try again later.", retryable: false };
const UNREACHABLE: UiError = {
  kind: "network",
  message: "Telegram settings cannot be changed right now. Try again in a minute.",
  retryable: true,
};

/** Turns sending each new proof on or off, or unlinks the chat; answers the link as it is now. */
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
  if (!cfg) return failure(OFF, 503);
  const { autoSend, unlink } = parsed.body;
  try {
    if (unlink) {
      if (await unlinkWallet(cfg, auth.wallet)) audit(req, { kind: "telegram_unlink", wallet: auth.wallet, data: { via: "app" } });
      return success<OkData<TelegramSettingsResponse>>({ telegram: telegramFromRow(null) });
    }
    if (autoSend !== undefined) {
      const row = await setAutoSend(cfg, auth.wallet, autoSend);
      if (row) audit(req, { kind: "telegram_link", wallet: auth.wallet, data: { step: "settings", autoSend } });
      return success<OkData<TelegramSettingsResponse>>({ telegram: telegramFromRow(row) });
    }
    return success<OkData<TelegramSettingsResponse>>({ telegram: telegramFromRow(await linkOf(cfg, auth.wallet)) });
  } catch (err) {
    console.warn(`telegram settings: the database failed (${err instanceof HttpError ? err.message : "error"})`);
    return failure(UNREACHABLE, 503);
  }
}
