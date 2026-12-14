/**
 * The Telegram bot: calls to the Bot API, its setup (the webhook Telegram calls, the command list, the descriptions),
 * the one-time codes that link a chat to a wallet, and the proof cards and exports it sends to a linked chat.
 *
 * The bot token only travels in the path of a call to the Bot API: it is never logged or put in an error, which carry
 * the method, the HTTP status and Telegram's error code. TELEGRAM_API_URL points the calls at a fake server in tests.
 * Every text is HTML (parse_mode "HTML") and every value put into one is escaped.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { formatFiat, formatToken, parseAttestationText } from "./attestation";
import { audit, type AuditEvent } from "./audit";
import { env, publicBaseUrl } from "./env";
import { buildExport, exportFileName, removeOldExports, storeExport, type BuiltExport } from "./export";
import { HttpError, MINUTE } from "./http";
import { later } from "./later";
import { proofRow, type ProofRow } from "./proof-index";
import { heldFile, RECEIPTS_BUCKET, receiptExtension } from "./receipt-store";
import { SAMPLE } from "./sample";
import { download, rest, rpc, type SupabaseConfig } from "./supabase";
import { viewLink } from "./view-key";

const TELEGRAM_API = "https://api.telegram.org";
const CALL_TIMEOUT_MS = 20_000;
export const WEBHOOK_PATH = "/api/telegram/webhook";
const WEBHOOK_LABEL = "costsnap telegram webhook v1";

/** What a bot may send: photos up to 10 MB, other files up to 50 MB. */
export const PHOTO_MAX_BYTES = 10_000_000;
export const DOCUMENT_MAX_BYTES = 50_000_000;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const DOCUMENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"]);

/** Whether the bot is configured. */
export function telegramOn(): boolean {
  return env("TELEGRAM_BOT_TOKEN") !== undefined;
}

/* ---------- Calls ---------- */

/** A call Telegram refused or that got no answer (status 0). Never carries the token or Telegram's text. */
export class TelegramError extends HttpError {
  constructor(
    readonly method: string,
    status: number,
    host: string,
    readonly code: number | null,
    reason: string,
  ) {
    super(status, host, `Telegram ${method}: ${reason}`);
    this.name = "TelegramError";
  }
}

/** Telegram's answer when the person blocked the bot (or the chat is gone for it). */
export const isBlocked = (err: unknown) => err instanceof TelegramError && err.status === 403;

/** One Bot API call, JSON or multipart (FormData), with a 20-second limit. Returns the call's result. */
export async function telegramCall<T = unknown>(method: string, params: Record<string, unknown> | FormData = {}): Promise<T> {
  const base = (env("TELEGRAM_API_URL") ?? TELEGRAM_API).replace(/\/+$/, "");
  const host = new URL(base).host;
  const token = env("TELEGRAM_BOT_TOKEN");
  if (!token) throw new TelegramError(method, 0, host, null, "no bot token");
  const multipart = params instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`${base}/bot${token}/${method}`, {
      method: "POST",
      headers: multipart ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: multipart ? params : JSON.stringify(params),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    throw new TelegramError(method, 0, host, null, (err as Error).name === "TimeoutError" ? "timed out" : "network error");
  }
  const body = (await res.json().catch(() => null)) as { ok?: unknown; result?: unknown; error_code?: unknown } | null;
  if (res.ok && body?.ok === true) return body.result as T;
  const code = typeof body?.error_code === "number" ? body.error_code : null;
  throw new TelegramError(method, res.status, host, code, `HTTP ${res.status}${code !== null && code !== res.status ? ` (${code})` : ""}`);
}

/* ---------- Setup ---------- */

/** The secret Telegram sends back with every update: base64url(HMAC-SHA256(key = bot token, label)), 43 characters. */
export function webhookSecret(token: string): string {
  return createHmac("sha256", token).update(WEBHOOK_LABEL).digest("base64url");
}

/** Whether an update's X-Telegram-Bot-Api-Secret-Token is the bot's. Compared in constant time. */
export function webhookSecretMatches(given: string | null, token: string): boolean {
  if (!given) return false;
  const expected = Buffer.from(webhookSecret(token));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * The address Telegram calls. It ends with a short fingerprint of the secret, so that after the token changes the URL
 * differs too and the next setup sets the webhook again with the new secret (Telegram never reports the secret back).
 */
export function webhookUrl(token: string): string {
  const fingerprint = createHash("sha256").update(webhookSecret(token)).digest("hex").slice(0, 12);
  return `${publicBaseUrl()}${WEBHOOK_PATH}?v=${fingerprint}`;
}

export const BOT_COMMANDS = [
  { command: "start", description: "Link this chat to your wallet" },
  { command: "last", description: "Your latest proof" },
  { command: "export", description: "All your proofs and receipt files as a ZIP" },
  { command: "unlink", description: "Stop sending proofs to this chat" },
  { command: "help", description: "What this bot does" },
];

const BOT_DESCRIPTION =
  "CostSnap sends your receipt proofs here: each new proof as soon as it is written, your latest one with /last and all " +
  "of them with their receipt files as a ZIP with /export. To link this chat, open Settings in the CostSnap app, sign in " +
  "with your wallet and tap Link Telegram.";
const BOT_SHORT_DESCRIPTION = "Your CostSnap receipt proofs: each new one as it is written, /last and /export.";

let setUp: Promise<void> | null = null;

/**
 * Makes sure Telegram calls this server's webhook, once per instance: when getWebhookInfo shows another address, it
 * sets the webhook (with the secret, for messages only), the command list and the descriptions. A failure is not kept.
 */
export function ensureWebhook(): Promise<void> {
  setUp ??= (async () => {
    const token = env("TELEGRAM_BOT_TOKEN");
    if (!token) throw new TelegramError("setWebhook", 0, "api.telegram.org", null, "no bot token");
    const url = webhookUrl(token);
    const info = await telegramCall<{ url?: unknown }>("getWebhookInfo");
    if (info?.url === url) return;
    await telegramCall("setWebhook", { url, secret_token: webhookSecret(token), allowed_updates: ["message"] });
    await telegramCall("setMyCommands", { commands: BOT_COMMANDS });
    await telegramCall("setMyDescription", { description: BOT_DESCRIPTION });
    await telegramCall("setMyShortDescription", { short_description: BOT_SHORT_DESCRIPTION });
  })().catch((err: unknown) => {
    setUp = null;
    throw err;
  });
  return setUp;
}

let username: Promise<string> | null = null;

/** The bot's @username (without the @), from getMe once per instance. */
export function botUsername(): Promise<string> {
  username ??= telegramCall<{ username?: unknown }>("getMe")
    .then((me) => {
      if (typeof me?.username !== "string" || !/^[A-Za-z0-9_]{5,64}$/.test(me.username)) {
        throw new TelegramError("getMe", 502, "api.telegram.org", null, "no username");
      }
      return me.username;
    })
    .catch((err: unknown) => {
      username = null;
      throw err;
    });
  return username;
}

/* ---------- Texts ---------- */

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** "7xKX…gAsU" */
export function shortWallet(wallet: string): string {
  return wallet.length > 9 ? `${wallet.slice(0, 4)}…${wallet.slice(-4)}` : wallet;
}

/** "2026-12-10 19:55 UTC" */
function utcMinute(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function merchantOf(row: Pick<ProofRow, "fields" | "valuation">): string | null {
  const fields = isObject(row.fields) ? row.fields : null;
  const receipt = isObject(row.valuation) && isObject(row.valuation.receipt) ? row.valuation.receipt : null;
  const merchant = [fields?.merchant, receipt?.merchant].find((m): m is string => typeof m === "string" && m.trim() !== "");
  if (!merchant) return null;
  const flat = merchant.replace(/\s+/g, " ").trim();
  return flat.length > 100 ? `${flat.slice(0, 99)}…` : flat;
}

/**
 * A proof as a Telegram caption (HTML, well under 1,024 characters): the receipt, the payment and its value, and the
 * proof page with its view key, which shows the receipt file to whoever holds the link.
 */
export function proofCard(row: Pick<ProofRow, "signature" | "text" | "fields" | "valuation">): string {
  const link = `<a href="${escapeHtml(viewLink(row.signature))}">Check the proof</a>`;
  const a = parseAttestationText(row.text);
  if (!a) return `<b>CostSnap proof</b>\n${link}`;
  const cur = a.receiptTotal.currency;
  const when = [a.receiptTime.date, a.receiptTime.time, a.receiptTime.timeZone].filter(Boolean).join(" ");
  return [
    `<b>CostSnap proof</b>${a.sample ? " · SAMPLE" : ""}`,
    `<b>${escapeHtml(merchantOf(row) ?? "Receipt")}</b>: ${formatFiat(a.receiptTotal.amount, cur)} ${cur}, ${escapeHtml(when)}`,
    `Paid ${formatToken(a.paid.amount)} ${escapeHtml(a.paid.symbol)} at ${utcMinute(a.paid.time)}, worth ` +
      `${formatFiat(a.value.amount, cur)} ${cur} (gap ${formatFiat(a.receiptTotal.amount - a.value.amount, cur)} ${cur})`,
    link,
  ].join("\n");
}

/* ---------- Links between chats and wallets ---------- */

export interface LinkRow {
  wallet: string;
  chat_id: number;
  username: string | null;
  auto_send: boolean;
}

const LINK_COLUMNS = "wallet,chat_id,username,auto_send";

/** The chat linked to the wallet, or null. Throws SupabaseError. */
export async function linkOf(cfg: SupabaseConfig, wallet: string): Promise<LinkRow | null> {
  const { rows } = await rest<LinkRow>(cfg, "select", "costsnap_telegram_links", {
    query: { select: LINK_COLUMNS, wallet: `eq.${wallet}`, limit: 1 },
  });
  return rows[0] ?? null;
}

/** The wallets linked to a chat (a chat may receive the proofs of several wallets). Throws SupabaseError. */
export async function linksOfChat(cfg: SupabaseConfig, chatId: number): Promise<LinkRow[]> {
  const { rows } = await rest<LinkRow>(cfg, "select", "costsnap_telegram_links", {
    query: { select: LINK_COLUMNS, chat_id: `eq.${chatId}`, order: "linked_at.asc", limit: 20 },
  });
  return rows;
}

/** Links the wallet to the chat, replacing the chat it had; its auto-send setting stays. Throws SupabaseError. */
export async function saveLink(cfg: SupabaseConfig, wallet: string, chatId: number, name: string | null): Promise<void> {
  await rest(cfg, "upsert", "costsnap_telegram_links", {
    body: { wallet, chat_id: chatId, username: name, linked_at: new Date().toISOString() },
    onConflict: "wallet",
  });
}

/** Unlinks the wallet; returns whether it was linked. Throws SupabaseError. */
export async function unlinkWallet(cfg: SupabaseConfig, wallet: string): Promise<boolean> {
  const { rows } = await rest(cfg, "delete", "costsnap_telegram_links", { query: { wallet: `eq.${wallet}` }, returning: true });
  return rows.length > 0;
}

/** Unlinks every wallet from the chat; returns those wallets. Throws SupabaseError. */
export async function unlinkChat(cfg: SupabaseConfig, chatId: number): Promise<string[]> {
  const { rows } = await rest<{ wallet: string }>(cfg, "delete", "costsnap_telegram_links", {
    query: { chat_id: `eq.${chatId}` },
    returning: true,
  });
  return rows.map((r) => r.wallet);
}

/** Turns sending each new proof on or off; returns the link, or null when the wallet has none. Throws SupabaseError. */
export async function setAutoSend(cfg: SupabaseConfig, wallet: string, autoSend: boolean): Promise<LinkRow | null> {
  const { rows } = await rest<LinkRow>(cfg, "update", "costsnap_telegram_links", {
    query: { wallet: `eq.${wallet}`, select: LINK_COLUMNS },
    body: { auto_send: autoSend },
    returning: true,
  });
  return rows[0] ?? null;
}

/* ---------- One-time link codes ---------- */

export const LINK_CODE_TTL_MS = 15 * MINUTE;
/** 18 random bytes in base64url: 24 characters, all allowed in a t.me start parameter. */
export const LINK_CODE = /^[A-Za-z0-9_-]{24}$/;

/** A new code for t.me/<bot>?start=<code>, valid 15 minutes. Throws SupabaseError. */
export async function newLinkCode(cfg: SupabaseConfig, wallet: string, now: number = Date.now()): Promise<{ code: string; expiresAt: string }> {
  const code = randomBytes(18).toString("base64url");
  const expiresAt = new Date(now + LINK_CODE_TTL_MS).toISOString();
  await rest(cfg, "insert", "costsnap_telegram_codes", { body: { code, wallet, expires_at: expiresAt } });
  return { code, expiresAt };
}

/** Uses up a code: the wallet it was made for, or null when it is unknown, used or expired. Throws SupabaseError. */
export async function takeLinkCode(cfg: SupabaseConfig, code: string): Promise<string | null> {
  if (!LINK_CODE.test(code)) return null;
  const wallet = await rpc<unknown>(cfg, "costsnap_take_telegram_code", { p_code: code });
  return typeof wallet === "string" && wallet ? wallet : null;
}

/* ---------- Sending ---------- */

export async function sendText(chatId: number, html: string): Promise<void> {
  await telegramCall("sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
}

async function sendFile(
  method: "sendPhoto" | "sendDocument",
  chatId: number,
  file: { bytes: Uint8Array<ArrayBuffer>; contentType: string; name: string } | { url: string },
  caption: string,
): Promise<void> {
  const field = method === "sendPhoto" ? "photo" : "document";
  if ("url" in file) {
    await telegramCall(method, { chat_id: chatId, [field]: file.url, caption, parse_mode: "HTML" });
    return;
  }
  // Multipart encoding turns the caption's line breaks into CRLF; Telegram drops the CR of any text it receives.
  const form = new FormData();
  form.set("chat_id", String(chatId));
  form.set("caption", caption);
  form.set("parse_mode", "HTML");
  form.set(field, new Blob([file.bytes], { type: file.contentType }), file.name);
  await telegramCall(method, form);
}

/** A refusal of the file itself (too big, a photo Telegram will not scale...): the card then goes without it. */
const refusedFile = (err: unknown) => err instanceof TelegramError && (err.status === 400 || err.status === 413);

/**
 * Sends a proof card to a chat with its receipt file when the proof's signer holds one (that wallet's own upload was
 * checked): a JPEG, PNG or WebP up to 10 MB as a photo, a PDF, HEIC or larger photo as a document, and a receipt typed
 * by hand as the card alone. When Telegram refuses the file, the card goes as a message. Throws TelegramError (a 403:
 * the bot is blocked) or SupabaseError.
 */
export async function sendProof(cfg: SupabaseConfig, chatId: number, row: ProofRow): Promise<"photo" | "document" | "message"> {
  const caption = proofCard(row);
  const hash = row.receipt_sha256;
  try {
    if (hash === SAMPLE.receiptHash) {
      await sendFile("sendPhoto", chatId, { url: `${publicBaseUrl()}/sample-receipt.png` }, caption);
      return "photo";
    }
    const file = hash ? await heldFile(cfg, hash, row.signer) : null;
    if (file && hash && DOCUMENT_TYPES.has(file.contentType) && file.bytes <= DOCUMENT_MAX_BYTES) {
      const bytes = await download(cfg, RECEIPTS_BUCKET, hash, { maxBytes: DOCUMENT_MAX_BYTES });
      if (bytes && bytes.length > 0) {
        const named = { bytes, contentType: file.contentType, name: `receipt-${hash.slice(0, 8)}.${receiptExtension(file.contentType)}` };
        if (PHOTO_TYPES.has(file.contentType) && bytes.length <= PHOTO_MAX_BYTES) {
          try {
            await sendFile("sendPhoto", chatId, named, caption);
            return "photo";
          } catch (err) {
            if (!refusedFile(err)) throw err;
          }
        }
        await sendFile("sendDocument", chatId, named, caption);
        return "document";
      }
    }
  } catch (err) {
    if (!refusedFile(err)) throw err;
  }
  await sendText(chatId, caption);
  return "message";
}

/* ---------- Delivery of each new proof ---------- */

/** Claims the proof's delivery: true for the one run that may send it. Throws SupabaseError. */
async function claimDelivery(cfg: SupabaseConfig, signature: string, at: string): Promise<boolean> {
  const { rows } = await rest(cfg, "update", "costsnap_proofs", {
    query: { signature: `eq.${signature}`, telegram_sent_at: "is.null", select: "signature" },
    body: { telegram_sent_at: at },
    returning: true,
  });
  return rows.length > 0;
}

/** Gives a claim back after a send that failed, so a later run may try again. */
async function releaseDelivery(cfg: SupabaseConfig, signature: string, at: string): Promise<void> {
  await rest(cfg, "update", "costsnap_proofs", {
    query: { signature: `eq.${signature}`, telegram_sent_at: `eq.${at}` },
    body: { telegram_sent_at: null },
  }).catch(() => {});
}

export type DeliveryResult = "sent" | "off" | "missing" | "not_linked" | "already_sent" | "blocked";

/**
 * Sends a newly written proof to the chat linked to its wallet when the link has auto-send on. Once per proof:
 * telegram_sent_at is claimed before the send (two runs for one proof never both send) and given back when the send
 * fails. When Telegram answers 403 (the person blocked the bot), the chat's links are removed.
 * Throws when the send fails for another reason, so the caller's log shows it.
 */
export async function deliverNewProof(cfg: SupabaseConfig, signature: string, req: { headers: Headers }): Promise<DeliveryResult> {
  if (!telegramOn()) return "off";
  const row = await proofRow(cfg, signature);
  if (!row) return "missing";
  if (row.telegram_sent_at) return "already_sent";
  const link = await linkOf(cfg, row.signer);
  if (!link || !link.auto_send) return "not_linked";
  const at = new Date().toISOString();
  if (!(await claimDelivery(cfg, signature, at))) return "already_sent";
  try {
    const sentAs = await sendProof(cfg, link.chat_id, row);
    audit(req, { kind: "telegram_send", wallet: row.signer, receiptSha256: row.receipt_sha256, proofSignature: signature, data: { via: "auto", sentAs } });
    return "sent";
  } catch (err) {
    await releaseDelivery(cfg, signature, at);
    if (isBlocked(err)) {
      await forgetBlockedChat(cfg, link.chat_id, req);
      return "blocked";
    }
    throw err;
  }
}

/** Removes the links of a chat whose person blocked the bot, and logs it for each wallet. */
export async function forgetBlockedChat(cfg: SupabaseConfig, chatId: number, req: { headers: Headers }): Promise<void> {
  const wallets = await unlinkChat(cfg, chatId);
  for (const wallet of wallets) audit(req, { kind: "telegram_unlink", wallet, data: { via: "blocked" } });
}

/* ---------- Exports ---------- */

export type ExportSent = Pick<BuiltExport, "count" | "files" | "leftOut"> & { bytes: number; sentAs: "document" | "link" | "none" };

/**
 * Builds the wallet's export and sends it to the chat: as a document up to 50 MB, else as a link valid an hour; a
 * wallet without proofs gets a line saying so. Throws TelegramError or SupabaseError.
 */
export async function sendExport(cfg: SupabaseConfig, chatId: number, wallet: string, now: Date = new Date()): Promise<ExportSent> {
  const short = `<code>${escapeHtml(shortWallet(wallet))}</code>`;
  const built = await buildExport(cfg, wallet, now);
  const sent = { count: built.count, files: built.files, leftOut: built.leftOut, bytes: built.zip.length };
  if (built.count === 0) {
    await sendText(chatId, `Wallet ${short} has no proofs with CostSnap yet.`);
    return { ...sent, sentAs: "none" };
  }
  const caption =
    `CostSnap export of wallet ${short}: ${built.count} proof${built.count === 1 ? "" : "s"}, ` +
    `${built.files} receipt file${built.files === 1 ? "" : "s"}.` +
    (built.truncated ? " The newest 500 proofs only." : "");
  if (built.zip.length <= DOCUMENT_MAX_BYTES) {
    await sendFile("sendDocument", chatId, { bytes: built.zip, contentType: "application/zip", name: exportFileName(wallet, now) }, caption);
    return { ...sent, sentAs: "document" };
  }
  const stored = await storeExport(cfg, wallet, built.zip, now);
  later(() => removeOldExports(cfg, wallet), "remove old exports");
  await sendText(chatId, `${caption}\nIt is too large to send here: <a href="${escapeHtml(stored.url)}">download the ZIP</a> within an hour.`);
  return { ...sent, sentAs: "link" };
}

/** The activity-log event of an export sent to Telegram. */
export function exportEvent(wallet: string, sent: ExportSent, via: "app" | "bot"): AuditEvent {
  return { kind: "export", wallet, data: { deliver: "telegram", via, ...sent } };
}
