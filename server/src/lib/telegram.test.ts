import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { FAKE_BOT_NAME, FAKE_BOT_TOKEN, startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { OTHER_WALLET, WALLET, proofRowOf, signatureOf } from "@/test/proofs";
import { settleLater } from "./later";
import {
  BOT_COMMANDS,
  deliverNewProof,
  escapeHtml,
  proofCard,
  sendProof,
  telegramCall,
  TelegramError,
  webhookSecret,
  webhookSecretMatches,
  webhookUrl,
} from "./telegram";
import { viewKey } from "./view-key";

const SECRET = "made-up-sponsor-secret";
const CHAT = 4242;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PDF = new Uint8Array(Buffer.from("%PDF-1.7 made up"));

let telegram: FakeTelegram;

beforeEach(async () => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  telegram = await startFakeTelegram();
});

afterEach(async () => {
  await settleLater();
  await telegram.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Visible text of an HTML caption, as Telegram counts it. */
const visible = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

describe("the webhook secret", () => {
  it("is 43 characters of the allowed set, derived from the token", () => {
    const secret = webhookSecret(FAKE_BOT_TOKEN);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(webhookSecret(FAKE_BOT_TOKEN)).toBe(secret);
    expect(webhookSecret("987:another-made-up-token")).not.toBe(secret);
  });

  it("matches only exactly", () => {
    const secret = webhookSecret(FAKE_BOT_TOKEN);
    expect(webhookSecretMatches(secret, FAKE_BOT_TOKEN)).toBe(true);
    expect(webhookSecretMatches(null, FAKE_BOT_TOKEN)).toBe(false);
    expect(webhookSecretMatches("", FAKE_BOT_TOKEN)).toBe(false);
    expect(webhookSecretMatches(secret.slice(0, 42), FAKE_BOT_TOKEN)).toBe(false);
    expect(webhookSecretMatches(`${secret}x`, FAKE_BOT_TOKEN)).toBe(false);
    expect(webhookSecretMatches(FAKE_BOT_TOKEN, FAKE_BOT_TOKEN)).toBe(false);
  });

  it("puts a fingerprint of the secret in the webhook address, so a new token means a new address", () => {
    const url = webhookUrl(FAKE_BOT_TOKEN);
    expect(url).toMatch(/^https:\/\/proofs\.example\/api\/telegram\/webhook\?v=[0-9a-f]{12}$/);
    expect(url).not.toContain(webhookSecret(FAKE_BOT_TOKEN));
    expect(webhookUrl("987:another-made-up-token")).not.toBe(url);
  });
});

describe("calls to the Bot API", () => {
  it("sends JSON to /bot<token>/<method> and returns the result", async () => {
    const result = await telegramCall<{ message_id: number }>("sendMessage", { chat_id: CHAT, text: "hi" });
    expect(result.message_id).toBe(1);
    expect(telegram.calls).toEqual([{ method: "sendMessage", token: FAKE_BOT_TOKEN, params: { chat_id: CHAT, text: "hi" }, files: {} }]);
  });

  it("never puts the token in an error", async () => {
    telegram.fail("sendMessage", 403);
    const err = await telegramCall("sendMessage", { chat_id: CHAT, text: "hi" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TelegramError);
    expect(err).toMatchObject({ status: 403, code: 403, method: "sendMessage" });
    const shown = `${String(err)} ${JSON.stringify(err)} ${(err as Error).stack ?? ""}`;
    expect(shown).not.toContain(FAKE_BOT_TOKEN);
    expect(shown).not.toContain("made-up-token");
    // Nor Telegram's own text.
    expect(shown).not.toContain("blocked by the user");

    await telegram.close();
    const offline = await telegramCall("getMe").catch((e: unknown) => e);
    expect(offline).toMatchObject({ status: 0 });
    expect(String(offline)).not.toContain(FAKE_BOT_TOKEN);
  });

  it("makes no call without a token", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    await expect(telegramCall("getMe")).rejects.toMatchObject({ status: 0 });
    expect(telegram.calls).toHaveLength(0);
  });
});

describe("setup", () => {
  /** A fresh module: setup runs once per instance. */
  async function fresh() {
    vi.resetModules();
    return import("./telegram");
  }

  it("sets the webhook with its secret, the commands and the descriptions when the address differs, once", async () => {
    const { ensureWebhook, botUsername } = await fresh();
    await ensureWebhook();
    await ensureWebhook();
    expect(telegram.calls.map((c) => c.method)).toEqual([
      "getWebhookInfo",
      "setWebhook",
      "setMyCommands",
      "setMyDescription",
      "setMyShortDescription",
    ]);
    expect(telegram.of("setWebhook")[0]!.params).toEqual({
      url: webhookUrl(FAKE_BOT_TOKEN),
      secret_token: webhookSecret(FAKE_BOT_TOKEN),
      allowed_updates: ["message"],
    });
    expect(telegram.webhook.url).toMatch(/^https:\/\/proofs\.example\/api\/telegram\/webhook\?v=/);
    expect((telegram.of("setMyCommands")[0]!.params.commands as typeof BOT_COMMANDS).map((c) => c.command)).toEqual([
      "start",
      "last",
      "export",
      "unlink",
      "help",
    ]);
    expect(String(telegram.of("setMyShortDescription")[0]!.params.short_description).length).toBeLessThanOrEqual(120);
    expect(String(telegram.of("setMyDescription")[0]!.params.description).length).toBeLessThanOrEqual(512);

    expect(await botUsername()).toBe(FAKE_BOT_NAME);
    expect(await botUsername()).toBe(FAKE_BOT_NAME);
    expect(telegram.of("getMe")).toHaveLength(1);
  });

  it("leaves a webhook that already points here alone", async () => {
    await telegram.close();
    telegram = await startFakeTelegram({ webhookUrl: webhookUrl(FAKE_BOT_TOKEN) });
    const { ensureWebhook } = await fresh();
    await ensureWebhook();
    expect(telegram.calls.map((c) => c.method)).toEqual(["getWebhookInfo"]);
  });

  it("tries again after a failure", async () => {
    const { ensureWebhook } = await fresh();
    telegram.fail("getWebhookInfo", 500);
    await expect(ensureWebhook()).rejects.toBeInstanceOf(Error);
    await ensureWebhook();
    expect(telegram.of("setWebhook")).toHaveLength(1);
  });
});

describe("the proof card", () => {
  it("shows the receipt, the payment and its value, and links the proof with its view key", () => {
    const sig = signatureOf(1);
    const card = proofCard(proofRowOf(sig));
    expect(card).toBe(
      [
        "<b>CostSnap proof</b>",
        "<b>Café Lisboa</b>: 12.40 EUR, 2026-12-12 10:00 Europe/Lisbon",
        "Paid 13.3 USDC at 2026-12-12 10:02 UTC, worth 12.24 EUR (gap 0.16 EUR)",
        `<a href="https://proofs.example/p/${sig}?k=${viewKey(sig, SECRET)}">Check the proof</a>`,
      ].join("\n"),
    );
  });

  it("marks a sample, names an unnamed receipt and leaves out a missing time", () => {
    const card = proofCard(proofRowOf(signatureOf(2), { sample: true, merchant: null, time: null }));
    expect(card.split("\n")[0]).toBe("<b>CostSnap proof</b> · SAMPLE");
    expect(card.split("\n")[1]).toBe("<b>Receipt</b>: 12.40 EUR, 2026-12-12 Europe/Lisbon");
  });

  it("escapes the merchant and stays short", () => {
    const card = proofCard(proofRowOf(signatureOf(3), { merchant: `<b>Tom & "Jerry"</b> ${"x".repeat(300)}` }));
    expect(card).toContain("<b>&lt;b&gt;Tom &amp; &quot;Jerry&quot;&lt;/b&gt; xxx");
    expect(card).not.toContain("<b>Tom");
    expect(visible(card).length).toBeLessThanOrEqual(1024);
    expect(card.length).toBeLessThanOrEqual(1024);
  });

  it("escapes every HTML character", () => {
    expect(escapeHtml(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
  });
});

describe("sending a proof", () => {
  const HASH = "cd".repeat(32);

  function project(file: { bytes: Uint8Array; type: string } | null) {
    const db = new FakeTables();
    if (file) {
      db.put("costsnap_receipt_files", { sha256: HASH, bytes: file.bytes.length, content_type: file.type, first_wallet: WALLET, stored_at: "2026-12-12T10:04:00Z" });
      db.put("costsnap_receipt_holders", { sha256: HASH, wallet: WALLET, verified_at: "2026-12-12T10:04:00Z", confirmed: true });
      db.putObject("costsnap-receipts", HASH, file.bytes, file.type);
    }
    const { calls } = fakeSupabase(db.handle);
    return Object.assign(db, { calls });
  }
  const cfg = () => ({ url: "https://project.supabase.example", key: "sb_secret_made_up_for_tests" });

  it("sends a held photo as a photo, with the card as its caption", async () => {
    project({ bytes: JPEG, type: "image/jpeg" });
    const row = proofRowOf(signatureOf(4), { receiptHash: HASH });
    expect(await sendProof(cfg(), CHAT, row)).toBe("photo");
    const [call] = telegram.of("sendPhoto");
    expect(call!.params).toEqual({ chat_id: String(CHAT), caption: proofCard(row), parse_mode: "HTML" });
    expect(call!.files.photo).toEqual({ name: `receipt-${HASH.slice(0, 8)}.jpg`, type: "image/jpeg", bytes: JPEG });
  });

  it("sends a PDF as a document, and a receipt typed by hand as the card alone", async () => {
    project({ bytes: PDF, type: "application/pdf" });
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(5), { receiptHash: HASH }))).toBe("document");
    expect(telegram.of("sendDocument")[0]!.files.document).toMatchObject({ name: `receipt-${HASH.slice(0, 8)}.pdf`, type: "application/pdf" });

    project({ bytes: new Uint8Array(Buffer.from("costsnap manual receipt v1\ntotal 12.40")), type: "text/plain" });
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(6), { receiptHash: HASH }))).toBe("message");
    expect(telegram.of("sendMessage")[0]!.params).toMatchObject({ chat_id: CHAT, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  });

  it("falls back to a document, then to the card alone, when Telegram refuses the file", async () => {
    project({ bytes: JPEG, type: "image/jpeg" });
    telegram.fail("sendPhoto", 400);
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(7), { receiptHash: HASH }))).toBe("document");
    telegram.fail("sendPhoto", 400);
    telegram.fail("sendDocument", 400);
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(8), { receiptHash: HASH }))).toBe("message");
    expect(telegram.of("sendMessage")).toHaveLength(1);
  });

  it("sends the card alone for a proof whose signer never uploaded the file it names (S1)", async () => {
    const { calls } = project({ bytes: JPEG, type: "image/jpeg" });
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(12), { signer: OTHER_WALLET, receiptHash: HASH }))).toBe("message");
    expect(telegram.of("sendPhoto")).toHaveLength(0);
    expect(telegram.of("sendDocument")).toHaveLength(0);
    expect(calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
  });

  it("sends the card alone while the signer has not confirmed the upload made for it (E4)", async () => {
    const db = project({ bytes: JPEG, type: "image/jpeg" });
    db.rows("costsnap_receipt_holders")[0]!.confirmed = false;
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(13), { receiptHash: HASH }))).toBe("message");
    expect(telegram.of("sendPhoto")).toHaveLength(0);
    expect(db.calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
  });

  it("sends the card alone when no file is held, and the public sample file for a sample", async () => {
    project(null);
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(9), { receiptHash: HASH }))).toBe("message");
    expect(await sendProof(cfg(), CHAT, proofRowOf(signatureOf(10), { sample: true }))).toBe("photo");
    expect(telegram.of("sendPhoto")[0]!.params).toMatchObject({ photo: "https://proofs.example/sample-receipt.png", chat_id: CHAT });
  });

  it("passes a blocked chat on to the caller", async () => {
    project(null);
    telegram.fail("sendMessage", 403);
    await expect(sendProof(cfg(), CHAT, proofRowOf(signatureOf(11), { receiptHash: HASH }))).rejects.toMatchObject({ status: 403 });
  });
});

describe("delivery of a new proof", () => {
  const SIG = signatureOf(20);
  const req = { headers: new Headers({ "x-costsnap-device": "deliver-device" }) };

  function project(opts: { autoSend?: boolean; sentAt?: string | null; linked?: boolean } = {}) {
    const db = new FakeTables();
    db.put("costsnap_proofs", { ...proofRowOf(SIG, { merchant: "Bakery" }), telegram_sent_at: opts.sentAt ?? null });
    if (opts.linked !== false) {
      db.put("costsnap_telegram_links", { wallet: WALLET, chat_id: CHAT, username: "fan", auto_send: opts.autoSend ?? true, linked_at: "2026-12-12T09:00:00Z" });
      db.put("costsnap_telegram_links", { wallet: OTHER_WALLET, chat_id: CHAT, username: "fan", auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    }
    const { calls } = fakeSupabase(db.handle);
    return { db, calls };
  }
  const cfg = () => ({ url: "https://project.supabase.example", key: "sb_secret_made_up_for_tests" });
  const sentAt = (db: FakeTables) => db.rows("costsnap_proofs")[0]!.telegram_sent_at;
  const audits = (calls: FakeCall[]) => calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json as Record<string, unknown>);

  it("sends it once to the linked chat, whatever runs it again", async () => {
    const { db, calls } = project();
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("sent");
    expect(sentAt(db)).toEqual(expect.any(String));
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("already_sent");
    expect(telegram.of("sendMessage")).toHaveLength(1);
    expect(telegram.of("sendMessage")[0]!.params).toMatchObject({ chat_id: CHAT, text: expect.stringContaining("<b>Bakery</b>") });
    await settleLater();
    expect(audits(calls)).toEqual([expect.objectContaining({ kind: "telegram_send", wallet: WALLET, proof_signature: SIG, data: { via: "auto", sentAs: "message" } })]);
  });

  it("never sends one proof twice when two runs start together", async () => {
    project();
    const results = await Promise.all([deliverNewProof(cfg(), SIG, req), deliverNewProof(cfg(), SIG, req), deliverNewProof(cfg(), SIG, req)]);
    expect(results.filter((r) => r === "sent")).toHaveLength(1);
    expect(telegram.of("sendMessage")).toHaveLength(1);
  });

  it("skips a proof already delivered, a wallet without a link, and a link with auto-send off", async () => {
    project({ sentAt: "2026-12-12T10:07:00Z" });
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("already_sent");
    project({ linked: false });
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("not_linked");
    const { db } = project({ autoSend: false });
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("not_linked");
    expect(sentAt(db)).toBeNull();
    expect(await deliverNewProof(cfg(), signatureOf(21), req)).toBe("missing");
    expect(telegram.calls).toHaveLength(0);
  });

  it("removes the chat's links when the person blocked the bot, and leaves the proof undelivered", async () => {
    const { db, calls } = project();
    telegram.fail("sendMessage", 403);
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("blocked");
    expect(db.rows("costsnap_telegram_links")).toEqual([]);
    expect(sentAt(db)).toBeNull();
    await settleLater();
    expect(audits(calls).map((a) => [a.kind, a.wallet, a.data])).toEqual([
      ["telegram_unlink", WALLET, { via: "blocked" }],
      ["telegram_unlink", OTHER_WALLET, { via: "blocked" }],
    ]);
  });

  it("gives the delivery back when Telegram fails, so it can be sent later", async () => {
    const { db } = project();
    telegram.fail("sendMessage", 500);
    await expect(deliverNewProof(cfg(), SIG, req)).rejects.toMatchObject({ status: 500 });
    expect(sentAt(db)).toBeNull();
    expect(db.rows("costsnap_telegram_links")).toHaveLength(2);
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("sent");
  });

  it("does nothing while the bot is off", async () => {
    project();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect(await deliverNewProof(cfg(), SIG, req)).toBe("off");
  });
});
