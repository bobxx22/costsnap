import { z } from "zod";
import type { ExportResponse } from "@/lib/api";
import { failure, parseBody, refuseForeign, success, type OkData } from "@/lib/api-route";
import { auditNow } from "@/lib/audit";
import type { UiError } from "@/lib/contract";
import {
  buildExport,
  EXPORT_LIMIT,
  exportLogged,
  refundExport,
  removeOldExports,
  storeExport,
  sweepExports,
  takeExport,
} from "@/lib/export";
import { HttpError } from "@/lib/http";
import { later } from "@/lib/later";
import { clientKey, takeLocalLimit } from "@/lib/limits";
import { MAX_EXPORT_PROOFS, proofCountOf } from "@/lib/proof-index";
import { requireSession } from "@/lib/session";
import { supabaseConfig } from "@/lib/supabase";
import { exportEvent, forgetBlockedChat, isBlocked, linkOf, sendExport, telegramOn, type ExportSent, type LinkRow } from "@/lib/telegram";

export const runtime = "nodejs";
// Up to 500 proofs and 150 MiB of receipt files are read, zipped and stored (or sent to Telegram after the answer).
export const maxDuration = 120;

const MAX_BODY_BYTES = 1_024;

const Body = z.object({ deliver: z.enum(["download", "telegram"]) });

const FOREIGN: UiError = { kind: "unknown", message: "Proofs can only be exported from the CostSnap app.", retryable: false };
const OFF: UiError = { kind: "unknown", message: "Export is not available right now. Try again later.", retryable: false };
const TELEGRAM_OFF: UiError = { kind: "unknown", message: "Telegram is not available right now. Try again later.", retryable: false };
const NOT_LINKED: UiError = { kind: "unknown", message: "Telegram is not linked. Link it in Settings first.", retryable: false };
const UNREACHABLE: UiError = { kind: "network", message: "The export cannot be made right now. Try again in a minute.", retryable: true };

/**
 * Every proof of the signed-in wallet with its receipt file, in one ZIP: "download" answers with a link valid an hour;
 * "telegram" answers at once with the number of proofs and sends the ZIP to the linked chat after the answer.
 * A wallet may export 10 times in 24 hours.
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
  if (!cfg) return failure(OFF, 503);
  const wallet = auth.wallet;
  const deliver = parsed.body.deliver;

  let link: LinkRow | null = null;
  if (deliver === "telegram") {
    if (!telegramOn()) return failure(TELEGRAM_OFF, 503);
    try {
      link = await linkOf(cfg, wallet);
    } catch (err) {
      return unreachable(err);
    }
    if (!link) return failure(NOT_LINKED, 409);
  }
  if (!(await takeExport(cfg, wallet))) return failure(EXPORT_LIMIT, 429);

  if (deliver === "telegram" && link) {
    let count: number;
    try {
      count = Math.min(await proofCountOf(cfg, wallet), MAX_EXPORT_PROOFS);
    } catch (err) {
      refundExport(wallet);
      return unreachable(err);
    }
    const chatId = link.chat_id;
    later(async () => {
      let sent: ExportSent;
      try {
        sent = await sendExport(cfg, chatId, wallet);
      } catch (err) {
        refundExport(wallet);
        if (isBlocked(err)) return forgetBlockedChat(cfg, chatId, req);
        throw err;
      }
      await auditNow(req, exportEvent(wallet, sent, "app"));
      exportLogged(wallet);
    }, "export to Telegram");
    return success<OkData<ExportResponse>>({ count, url: null, expiresAt: null });
  }

  try {
    const now = new Date();
    const built = await buildExport(cfg, wallet, now);
    const stored = await storeExport(cfg, wallet, built.zip, now);
    // Written before the answer: the next export's count includes it.
    await auditNow(req, {
      kind: "export",
      wallet,
      data: { deliver, count: built.count, files: built.files, leftOut: built.leftOut, bytes: built.zip.length },
    });
    exportLogged(wallet);
    later(async () => {
      await removeOldExports(cfg, wallet);
      await sweepExports(cfg);
    }, "remove old exports");
    return success<OkData<ExportResponse>>({ count: built.count, url: stored.url, expiresAt: stored.expiresAt });
  } catch (err) {
    refundExport(wallet);
    return unreachable(err);
  }
}

function unreachable(err: unknown) {
  console.warn(`export: failed (${err instanceof HttpError ? err.message : "error"})`);
  return failure(UNREACHABLE, 503);
}
