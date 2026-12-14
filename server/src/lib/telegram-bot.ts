/**
 * What the bot answers in a private chat: /start with a link code (links the chat to a wallet), /last, /export,
 * /unlink and /help. Updates reach it through /api/telegram/webhook, which answers Telegram at once and leaves this
 * work for after the answer. Groups, channels and other bots get no answer.
 */

import { audit, auditNow } from "./audit";
import { exportLogged, refundExport, startExport, takeExport } from "./export";
import { clientKey, takeLocalLimit } from "./limits";
import { proofRowsOf } from "./proof-index";
import type { SupabaseConfig } from "./supabase";
import {
  escapeHtml,
  exportEvent,
  forgetBlockedChat,
  isBlocked,
  linksOfChat,
  saveLink,
  sendExport,
  sendProof,
  sendText,
  shortWallet,
  takeLinkCode,
  TelegramError,
  unlinkChat,
  type ExportSent,
} from "./telegram";

export interface BotCommand {
  chatId: number;
  /** The person's Telegram @name without the @, when they have one. */
  username: string | null;
  /** The command without the slash and the bot's name, lowercase, e.g. "start"; "" for a message that is not one. */
  command: string;
  /** What follows the command, e.g. the code after /start. */
  arg: string;
}

/** The command a Telegram update carries, or null when the bot does not answer it. */
export function commandOf(update: unknown): BotCommand | null {
  if (!isObject(update) || !isObject(update.message)) return null;
  const message = update.message;
  const chat = isObject(message.chat) ? message.chat : null;
  const from = isObject(message.from) ? message.from : null;
  if (!chat || chat.type !== "private" || typeof chat.id !== "number" || !Number.isSafeInteger(chat.id)) return null;
  if (from?.is_bot === true || typeof message.text !== "string") return null;
  const name = typeof from?.username === "string" && /^[A-Za-z0-9_]{1,64}$/.test(from.username) ? from.username : null;
  const text = message.text.trim().slice(0, 300);
  const parsed = /^\/([A-Za-z0-9_]{1,32})(?:@[A-Za-z0-9_]{1,64})?(?:\s+([\s\S]*))?$/.exec(text);
  return {
    chatId: chat.id,
    username: name,
    command: parsed ? parsed[1]!.toLowerCase() : "",
    arg: parsed?.[2]?.trim() ?? "",
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const LINK_HOW = "Open Settings in the CostSnap app, sign in with your wallet and tap <b>Link Telegram</b>.";

export const TEXTS = {
  intro:
    "This bot sends your CostSnap receipt proofs to this chat: each new proof as soon as it is written, the latest one " +
    `with /last and all of them with their receipt files as a ZIP with /export.\n\nTo link this chat: ${LINK_HOW}`,
  linked: (wallet: string) =>
    `Linked to wallet <code>${escapeHtml(shortWallet(wallet))}</code>. New proofs will arrive here. /last, /export, /unlink, /help`,
  badCode: `This link has expired or was already used. To get a new one: ${LINK_HOW}`,
  notLinked: `This chat is not linked to a wallet yet. ${LINK_HOW}`,
  noProofs: "No proofs yet. Each new proof arrives here as soon as it is written.",
  unlinked: "Unlinked: this chat no longer receives proofs. To link it again, tap <b>Link Telegram</b> in the CostSnap app.",
  notLinkedNow: "This chat was not linked to a wallet.",
  exporting: "Preparing the export…",
  exportLimit: (wallet: string) =>
    `Wallet <code>${escapeHtml(shortWallet(wallet))}</code> has made 10 exports in the last 24 hours. Try again later.`,
  exportBusy: (wallet: string) =>
    `An export of wallet <code>${escapeHtml(shortWallet(wallet))}</code> is being made right now. Try again in a minute.`,
  help:
    "/last: your latest proof\n/export: all your proofs and their receipt files as a ZIP\n/unlink: stop sending proofs " +
    "to this chat\n\nEach new proof arrives here while <b>Send each new proof</b> is on in the app's Settings. A proof's " +
    "<i>Check the proof</i> link also shows its receipt file: forward it only to people who may see the receipt.",
  shortHelp: "Send /last for your latest proof, /export for all of them, or /help.",
  unavailable: "CostSnap cannot reach its records right now. Try again in a minute.",
  tooMany: "Too many commands in the last hour. Try again later.",
};

/** The activity log has no request from the person here: Telegram's servers made the call. */
const FROM_TELEGRAM = { headers: new Headers() };

/** Answers one command. Errors other than a blocked chat are thrown, for the caller's log. */
export async function handleCommand(cfg: SupabaseConfig | null, cmd: BotCommand): Promise<void> {
  if (cmd.command === "help") return sendText(cmd.chatId, TEXTS.help);
  if (cmd.command === "start" && !cmd.arg) return sendText(cmd.chatId, TEXTS.intro);
  if (!["start", "last", "export", "unlink"].includes(cmd.command)) return sendText(cmd.chatId, TEXTS.shortHelp);
  if (!cfg) return sendText(cmd.chatId, TEXTS.unavailable);
  // Commands read the database and may send files: a chat gets 60 an hour.
  if (!takeLocalLimit("bot", clientKey(new Headers({ "x-costsnap-device": `telegram:${cmd.chatId}` }))).ok) {
    return sendText(cmd.chatId, TEXTS.tooMany);
  }
  try {
    switch (cmd.command) {
      case "start":
        return await start(cfg, cmd);
      case "last":
        return await last(cfg, cmd);
      case "export":
        return await exportAll(cfg, cmd);
      case "unlink":
        return await unlink(cfg, cmd);
    }
  } catch (err) {
    if (isBlocked(err)) {
      await forgetBlockedChat(cfg, cmd.chatId, FROM_TELEGRAM);
      return;
    }
    // The database or storage failed: say so (a failed send to Telegram cannot be answered in Telegram).
    if (!(err instanceof TelegramError)) await sendText(cmd.chatId, TEXTS.unavailable).catch(() => {});
    throw err;
  }
}

async function start(cfg: SupabaseConfig, cmd: BotCommand): Promise<void> {
  const wallet = await takeLinkCode(cfg, cmd.arg);
  if (!wallet) return sendText(cmd.chatId, TEXTS.badCode);
  await saveLink(cfg, wallet, cmd.chatId, cmd.username);
  audit(FROM_TELEGRAM, { kind: "telegram_link", wallet, data: { step: "linked" } });
  await sendText(cmd.chatId, TEXTS.linked(wallet));
}

async function last(cfg: SupabaseConfig, cmd: BotCommand): Promise<void> {
  const links = await linksOfChat(cfg, cmd.chatId);
  if (links.length === 0) return sendText(cmd.chatId, TEXTS.notLinked);
  const [latest] = await proofRowsOf(
    cfg,
    links.map((l) => l.wallet),
    1,
  );
  if (!latest) return sendText(cmd.chatId, TEXTS.noProofs);
  const sentAs = await sendProof(cfg, cmd.chatId, latest);
  audit(FROM_TELEGRAM, {
    kind: "telegram_send",
    wallet: latest.signer,
    receiptSha256: latest.receipt_sha256,
    proofSignature: latest.signature,
    data: { via: "bot", sentAs },
  });
}

async function exportAll(cfg: SupabaseConfig, cmd: BotCommand): Promise<void> {
  const links = await linksOfChat(cfg, cmd.chatId);
  if (links.length === 0) return sendText(cmd.chatId, TEXTS.notLinked);
  await sendText(cmd.chatId, TEXTS.exporting);
  for (const { wallet } of links) {
    // One export of a wallet at a time, and two at most on this instance: the archive is built in memory.
    const release = startExport(wallet);
    if (!release) {
      await sendText(cmd.chatId, TEXTS.exportBusy(wallet));
      continue;
    }
    try {
      if (!(await takeExport(cfg, wallet))) {
        await sendText(cmd.chatId, TEXTS.exportLimit(wallet));
        continue;
      }
      let sent: ExportSent;
      try {
        sent = await sendExport(cfg, cmd.chatId, wallet);
      } catch (err) {
        refundExport(wallet);
        throw err;
      }
      // Written before the next wallet's export starts: the next count includes it.
      await auditNow(FROM_TELEGRAM, exportEvent(wallet, sent, "bot"));
      exportLogged(wallet);
    } finally {
      release();
    }
  }
}

async function unlink(cfg: SupabaseConfig, cmd: BotCommand): Promise<void> {
  const wallets = await unlinkChat(cfg, cmd.chatId);
  for (const wallet of wallets) audit(FROM_TELEGRAM, { kind: "telegram_unlink", wallet, data: { via: "bot" } });
  await sendText(cmd.chatId, wallets.length > 0 ? TEXTS.unlinked : TEXTS.notLinkedNow);
}
