import { z } from "zod";
import type { TelegramSendResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { audit } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import { HttpError } from "@/lib/http";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { proofRow, type ProofRow } from "@/lib/proof-index";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";
import { forgetBlockedChat, isBlocked, linkOf, sendProof, TelegramError, telegramOn, type LinkRow } from "@/lib/telegram";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY_BYTES = 1_024;

const Body = z.object({ proof: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/) });

const FOREIGN: UiError = { kind: "unknown", message: "Proofs can only be sent from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Telegram is not available right now. Try again later.", retryable: false };
const NOT_LINKED: UiError = { kind: "unknown", message: "Telegram is not linked. Link it in Settings first.", retryable: false };
// The same answer for a proof of another wallet as for an unknown one.
const NOT_YOURS: UiError = { kind: "unknown", message: "CostSnap has no such proof of this wallet.", retryable: false };
const BLOCKED: UiError = {
  kind: "unknown",
  message: "Telegram did not deliver it: the CostSnap bot is blocked in that chat. Link Telegram again in Settings.",
  retryable: false,
};
const TELEGRAM_DOWN: UiError = { kind: "network", message: "Telegram cannot be reached right now. Try again in a minute.", retryable: true };
const UNREACHABLE: UiError = { kind: "network", message: "The proof cannot be sent right now. Try again in a minute.", retryable: true };

/** Sends one of the signed-in wallet's proofs to its linked Telegram chat now, with the receipt file when held. */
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
  if (!cfg || !telegramOn()) return failure(OFF, 503);
  let link: LinkRow | null;
  let row: ProofRow | null;
  try {
    [link, row] = await Promise.all([linkOf(cfg, auth.wallet), proofRow(cfg, parsed.body.proof)]);
  } catch (err) {
    console.warn(`telegram send: the database failed (${err instanceof HttpError ? err.message : "error"})`);
    return failure(UNREACHABLE, 503);
  }
  if (!row || row.signer !== auth.wallet) return failure(NOT_YOURS, 404);
  if (!link) return failure(NOT_LINKED, 409);

  try {
    const sentAs = await sendProof(cfg, link.chat_id, row);
    audit(req, {
      kind: "telegram_send",
      wallet: auth.wallet,
      receiptSha256: row.receipt_sha256,
      proofSignature: row.signature,
      data: { via: "app", sentAs },
    });
    return success<OkData<TelegramSendResponse>>({ sent: true });
  } catch (err) {
    if (isBlocked(err)) {
      await forgetBlockedChat(cfg, link.chat_id, req).catch(() => {});
      return failure(BLOCKED, 409);
    }
    console.warn(`telegram send: failed (${err instanceof HttpError ? err.message : "error"})`);
    return err instanceof TelegramError ? failure(TELEGRAM_DOWN, 502) : failure(UNREACHABLE, 503);
  }
}
