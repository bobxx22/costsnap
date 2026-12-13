import { env } from "@/lib/env";
import { later } from "@/lib/later";
import { readBody } from "@/lib/request-guard";
import { supabaseConfig } from "@/lib/supabase";
import { webhookSecretMatches } from "@/lib/telegram";
import { commandOf, handleCommand } from "@/lib/telegram-bot";

export const runtime = "nodejs";
// The answer goes at once; an /export builds and sends its ZIP after it, within this time.
export const maxDuration = 120;

/** An update is a small JSON object; anything larger is not one this bot answers. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Updates from Telegram. Only calls carrying the bot's secret (X-Telegram-Bot-Api-Secret-Token, set with the webhook)
 * are read; the answer is always a quick 200, so Telegram does not send the update again, and the command is answered
 * after it.
 */
export async function POST(req: Request) {
  const token = env("TELEGRAM_BOT_TOKEN");
  if (!token || !webhookSecretMatches(req.headers.get("x-telegram-bot-api-secret-token"), token)) {
    return new Response(null, { status: 401 });
  }
  const text = await readBody(req, MAX_BODY_BYTES).catch(() => null);
  let update: unknown = null;
  try {
    update = text ? JSON.parse(text) : null;
  } catch {
    update = null;
  }
  const command = commandOf(update);
  if (command) {
    const cfg = supabaseConfig();
    later(() => handleCommand(cfg, command), `telegram /${command.command || "message"}`);
  }
  return new Response(null, { status: 200 });
}
