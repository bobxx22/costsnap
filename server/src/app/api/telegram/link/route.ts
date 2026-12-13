import { z } from "zod";
import type { TelegramLinkResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";
import { botUsername, ensureWebhook, newLinkCode, TelegramError, telegramOn } from "@/lib/telegram";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;

const FOREIGN: UiError = { kind: "unknown", message: "Telegram can only be linked from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Telegram is not available right now. Try again later.", retryable: false };
const TELEGRAM_DOWN: UiError = { kind: "network", message: "Telegram cannot be reached right now. Try again in a minute.", retryable: true };
const UNREACHABLE: UiError = { kind: "network", message: "Telegram cannot be linked right now. Try again in a minute.", retryable: true };

/**
 * A t.me link that opens the bot with a one-time code (valid 15 minutes): tapping Start in Telegram links that chat
 * to the signed-in wallet. The bot's webhook is set up first, so the code is answered.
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
  if (!cfg || !telegramOn()) return failure(OFF, 503);
  let name: string;
  try {
    await ensureWebhook();
    name = await botUsername();
  } catch (err) {
    console.warn(`telegram link: the bot could not be set up (${err instanceof HttpError ? err.message : "error"})`);
    return failure(TELEGRAM_DOWN, err instanceof TelegramError ? 502 : 503);
  }
  let code: { code: string; expiresAt: string };
  try {
    code = await newLinkCode(cfg, auth.wallet);
  } catch (err) {
    console.warn(`telegram link: the code could not be stored (${err instanceof HttpError ? err.message : "error"})`);
    return failure(UNREACHABLE, 503);
  }
  audit(req, { kind: "telegram_link", wallet: auth.wallet, data: { step: "code", expiresAt: code.expiresAt } });
  return success<OkData<TelegramLinkResponse>>({ url: `https://t.me/${name}?start=${code.code}`, expiresAt: code.expiresAt });
}
