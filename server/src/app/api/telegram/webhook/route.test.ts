import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startExport } from "@/lib/export";
import { settleLater } from "@/lib/later";
import { webhookSecret } from "@/lib/telegram";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { FAKE_BOT_TOKEN, startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { OTHER_WALLET, WALLET, proofRowOf, signatureOf } from "@/test/proofs";
import { POST } from "./route";

// Chats, wallets, codes and proofs are made up; Telegram is a fake server on this machine.
const CHAT = 5151;
const CODE = "AbCdEfGhIjKlMnOpQrStUvWx";
const SECRET = "made-up-sponsor-secret";

let telegram: FakeTelegram;
let db: FakeTables;
let calls: FakeCall[];

beforeEach(async () => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  telegram = await startFakeTelegram();
  db = new FakeTables();
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  await telegram.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function deliver(text: string, opts: { secret?: string | null; chat?: Record<string, unknown> } = {}) {
  const secret = opts.secret === undefined ? webhookSecret(FAKE_BOT_TOKEN) : opts.secret;
  return POST(
    new Request("http://localhost/api/telegram/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", ...(secret !== null ? { "x-telegram-bot-api-secret-token": secret } : {}) },
      body: JSON.stringify({
        update_id: 1,
        message: {
          message_id: 9,
          date: 1765900000,
          chat: opts.chat ?? { id: CHAT, type: "private" },
          from: { id: CHAT, is_bot: false, first_name: "Ann", username: "ann_example" },
          text,
        },
      }),
    }),
  );
}

/** The bot's replies to the chat, in order. */
const replies = () => telegram.of("sendMessage").map((c) => String(c.params.text));
const audits = () => calls.filter((c) => c.path === "/rest/v1/costsnap_audit" && c.method === "POST").map((c) => c.json as Record<string, unknown>);
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

describe("POST /api/telegram/webhook", () => {
  it("refuses a call without the bot's secret, and does nothing for it", async () => {
    db.put("costsnap_telegram_codes", { code: CODE, wallet: WALLET, expires_at: minutesFromNow(15), used_at: null });
    for (const secret of [null, "", "x".repeat(43), webhookSecret("987:another-made-up-token")]) {
      expect((await deliver(`/start ${CODE}`, { secret })).status).toBe(401);
    }
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect((await deliver(`/start ${CODE}`)).status).toBe(401);
    await settleLater();
    expect(telegram.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(db.rows("costsnap_telegram_codes")[0]!.used_at).toBeNull();
  });

  it("links the chat with a good code, once", async () => {
    db.put("costsnap_telegram_codes", { code: CODE, wallet: WALLET, expires_at: minutesFromNow(15), used_at: null });
    const res = await deliver(`/start ${CODE}`);
    expect(res.status).toBe(200);
    await settleLater();
    expect(db.rows("costsnap_telegram_links")).toEqual([
      expect.objectContaining({ wallet: WALLET, chat_id: CHAT, username: "ann_example", linked_at: expect.any(String) }),
    ]);
    expect(replies()).toEqual([
      "Linked to wallet <code>7xKX…gAsU</code>. New proofs will arrive here. /last, /export, /unlink, /help",
    ]);
    expect(audits()).toEqual([expect.objectContaining({ kind: "telegram_link", wallet: WALLET, data: { step: "linked" }, device_hash: null, network_hash: null })]);

    // The same code again: used.
    await deliver(`/start ${CODE}`);
    await settleLater();
    expect(replies()[1]).toMatch(/expired or was already used/);
    expect(db.rows("costsnap_telegram_links")).toHaveLength(1);
  });

  it("refuses an expired or unknown code and says how to get a new one", async () => {
    db.put("costsnap_telegram_codes", { code: CODE, wallet: WALLET, expires_at: minutesFromNow(-1), used_at: null });
    await deliver(`/start ${CODE}`);
    await deliver("/start NoSuchCode_NoSuchCode_00");
    await deliver("/start not-a-code");
    await settleLater();
    expect(replies()).toHaveLength(3);
    for (const reply of replies()) expect(reply).toMatch(/expired or was already used.*Link Telegram/s);
    expect(db.rows("costsnap_telegram_links")).toEqual([]);
  });

  it("keeps a wallet's auto-send setting when it is linked to another chat", async () => {
    db.put("costsnap_telegram_links", { wallet: WALLET, chat_id: 1, username: null, auto_send: false, linked_at: "2026-12-01T00:00:00Z" });
    db.put("costsnap_telegram_codes", { code: CODE, wallet: WALLET, expires_at: minutesFromNow(15), used_at: null });
    await deliver(`/start ${CODE}`);
    await settleLater();
    expect(db.rows("costsnap_telegram_links")).toEqual([expect.objectContaining({ wallet: WALLET, chat_id: CHAT, auto_send: false })]);
  });

  it("explains itself on a plain /start, /help and anything else", async () => {
    await deliver("/start");
    await deliver("/help");
    await deliver("what is this?");
    await settleLater();
    expect(replies()[0]).toMatch(/^This bot sends your CostSnap receipt proofs/);
    expect(replies()[1]).toMatch(/^\/last: your latest proof/);
    expect(replies()[1]).toMatch(/forward it only to people who may see the receipt/);
    expect(replies()[2]).toBe("Send /last for your latest proof, /export for all of them, or /help.");
  });

  it("unlinks every wallet of the chat on /unlink", async () => {
    db.put(
      "costsnap_telegram_links",
      { wallet: WALLET, chat_id: CHAT, username: "ann_example", auto_send: true, linked_at: "2026-12-12T09:00:00Z" },
      { wallet: OTHER_WALLET, chat_id: CHAT, username: "ann_example", auto_send: true, linked_at: "2026-12-12T09:01:00Z" },
      { wallet: "So11111111111111111111111111111111111111112", chat_id: 999, username: null, auto_send: true, linked_at: "2026-12-12T09:02:00Z" },
    );
    await deliver("/unlink");
    await settleLater();
    expect(db.rows("costsnap_telegram_links").map((r) => r.chat_id)).toEqual([999]);
    expect(replies()).toEqual([expect.stringMatching(/^Unlinked: this chat no longer receives proofs/)]);
    expect(audits().map((a) => [a.kind, a.wallet, a.data])).toEqual([
      ["telegram_unlink", WALLET, { via: "bot" }],
      ["telegram_unlink", OTHER_WALLET, { via: "bot" }],
    ]);
    await deliver("/unlink");
    await settleLater();
    expect(replies()[1]).toBe("This chat was not linked to a wallet.");
  });

  it("sends the latest proof of the chat's wallets on /last", async () => {
    db.put(
      "costsnap_telegram_links",
      { wallet: WALLET, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" },
      { wallet: OTHER_WALLET, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" },
    );
    db.put(
      "costsnap_proofs",
      proofRowOf(signatureOf(1), { merchant: "Older", writtenAt: "2026-12-10T10:00:00+00:00" }),
      proofRowOf(signatureOf(2), { signer: OTHER_WALLET, merchant: "Newest", writtenAt: "2026-12-12T10:00:00+00:00" }),
      proofRowOf(signatureOf(3), { signer: "So11111111111111111111111111111111111111112", merchant: "Not theirs", writtenAt: "2026-12-13T10:00:00+00:00" }),
    );
    await deliver("/last");
    await settleLater();
    expect(replies()).toEqual([expect.stringContaining("<b>Newest</b>")]);
    expect(audits()).toEqual([expect.objectContaining({ kind: "telegram_send", wallet: OTHER_WALLET, proof_signature: signatureOf(2), data: { via: "bot", sentAs: "message" } })]);
  });

  it("asks an unlinked chat to link first, and says when there are no proofs", async () => {
    await deliver("/last");
    await deliver("/export");
    await settleLater();
    expect(replies()).toEqual([expect.stringMatching(/not linked/), expect.stringMatching(/not linked/)]);
    db.put("costsnap_telegram_links", { wallet: WALLET, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    await deliver("/last");
    await settleLater();
    expect(replies()[2]).toBe("No proofs yet. Each new proof arrives here as soon as it is written.");
  });

  it("sends each linked wallet's export as a ZIP on /export", async () => {
    db.put("costsnap_telegram_links", { wallet: WALLET, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    db.put("costsnap_proofs", proofRowOf(signatureOf(4), { merchant: "Bakery" }));
    await deliver("/export");
    await settleLater();
    expect(replies()).toEqual(["Preparing the export…"]);
    const [doc] = telegram.of("sendDocument");
    expect(doc!.params).toMatchObject({ chat_id: String(CHAT), parse_mode: "HTML", caption: expect.stringMatching(/^CostSnap export of wallet <code>7xKX…gAsU<\/code>: 1 proof, 0 receipt files\./) });
    expect(doc!.files.document!.name).toMatch(/^costsnap-proofs-7xKX-\d{4}-\d{2}-\d{2}\.zip$/);
    const files = unzipSync(doc!.files.document!.bytes);
    expect(Object.keys(files).sort()).toEqual(["README.txt", "proofs.csv", "proofs.json"]);
    expect(strFromU8(files["proofs.csv"]!)).toContain(signatureOf(4));
    expect(audits()).toEqual([expect.objectContaining({ kind: "export", wallet: WALLET, data: expect.objectContaining({ deliver: "telegram", via: "bot", count: 1, sentAs: "document" }) })]);
  });

  it("says so on /export while an export of the wallet is being made, without counting it (S6)", async () => {
    db.put("costsnap_telegram_links", { wallet: WALLET, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    const release = startExport(WALLET)!;
    try {
      await deliver("/export");
      await settleLater();
    } finally {
      release();
    }
    expect(replies()).toEqual(["Preparing the export…", "An export of wallet <code>7xKX…gAsU</code> is being made right now. Try again in a minute."]);
    expect(telegram.of("sendDocument")).toHaveLength(0);
    expect(audits()).toEqual([]);
  });

  it("answers 200 and nothing else for groups, other bots and junk", async () => {
    expect((await deliver("/last", { chat: { id: -100, type: "group" } })).status).toBe(200);
    const junk = await POST(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": webhookSecret(FAKE_BOT_TOKEN) },
        body: "{not json",
      }),
    );
    expect(junk.status).toBe(200);
    await settleLater();
    expect(telegram.calls).toHaveLength(0);
  });

  it("removes the chat's links when the person has blocked the bot", async () => {
    db.put("costsnap_telegram_links", { wallet: WALLET, chat_id: CHAT, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" });
    db.put("costsnap_proofs", proofRowOf(signatureOf(5)));
    telegram.fail("sendMessage", 403);
    await deliver("/last");
    await settleLater();
    expect(db.rows("costsnap_telegram_links")).toEqual([]);
  });

  it("says so when its records cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.down.add("costsnap_telegram_links");
    await deliver("/last");
    await settleLater();
    expect(replies()).toEqual(["CostSnap cannot reach its records right now. Try again in a minute."]);
  });
});
