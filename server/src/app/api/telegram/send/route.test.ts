import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { createSession } from "@/lib/session";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { OTHER_WALLET, WALLET, proofRowOf, signatureOf } from "@/test/proofs";
import { POST } from "./route";

const SECRET = "made-up-sponsor-secret";
const CHAT = 31337;
const MINE = signatureOf(1);
const THEIRS = signatureOf(2);

function post(proof: string, wallet: string | null = WALLET) {
  return POST(
    new Request("http://localhost/api/telegram/send", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "send-device",
        ...(wallet ? { authorization: `Bearer ${createSession(wallet, SECRET).session}` } : {}),
      },
      body: JSON.stringify({ proof }),
    }),
  );
}

let telegram: FakeTelegram;
let db: FakeTables;
let calls: FakeCall[];

beforeEach(async () => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  telegram = await startFakeTelegram();
  db = new FakeTables()
    .put("costsnap_telegram_links", { wallet: WALLET, chat_id: CHAT, username: null, auto_send: false, linked_at: "2026-12-12T09:00:00Z" })
    .put("costsnap_proofs", proofRowOf(MINE, { merchant: "Bakery" }), proofRowOf(THEIRS, { signer: OTHER_WALLET }));
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  await telegram.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/telegram/send", () => {
  it("sends one of the wallet's proofs to its chat now, auto-send or not", async () => {
    const res = await post(MINE);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sent: true });
    expect(telegram.of("sendMessage")).toEqual([expect.objectContaining({ params: expect.objectContaining({ chat_id: CHAT, text: expect.stringContaining("<b>Bakery</b>") }) })]);
    await settleLater();
    expect(calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json)).toEqual([
      expect.objectContaining({ kind: "telegram_send", wallet: WALLET, proof_signature: MINE, data: { via: "app", sentAs: "message" } }),
    ]);
    // A manual send does not count as the automatic delivery.
    expect(db.rows("costsnap_proofs")[0]!.telegram_sent_at).toBeNull();
  });

  it("answers a proof of another wallet exactly like an unknown one, and sends nothing", async () => {
    const theirs = await post(THEIRS);
    const unknown = await post(signatureOf(3));
    expect(theirs.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await theirs.json()).toEqual(await unknown.json());
    expect(telegram.calls).toHaveLength(0);
  });

  it("answers 409 when the wallet has no chat linked", async () => {
    db.rows("costsnap_telegram_links").length = 0;
    const res = await post(MINE);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/Link it in Settings/);
  });

  it("removes the link and says so when the bot is blocked in the chat", async () => {
    telegram.fail("sendMessage", 403);
    const res = await post(MINE);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/blocked/);
    expect(db.rows("costsnap_telegram_links")).toEqual([]);
  });

  it("answers 502 when Telegram fails, 503 when the database fails, 401 without a session", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    telegram.fail("sendMessage", 500);
    expect((await post(MINE)).status).toBe(502);
    db.down.add("costsnap_proofs");
    expect((await post(MINE)).status).toBe(503);
    expect((await post(MINE, null)).status).toBe(401);
  });

  it("answers 503 while the bot is off", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect((await post(MINE)).status).toBe(503);
  });
});
