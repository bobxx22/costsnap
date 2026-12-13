import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { createSession } from "@/lib/session";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { OTHER_WALLET, WALLET } from "@/test/proofs";
import { POST } from "./route";

const SECRET = "made-up-sponsor-secret";

function post(payload: unknown, wallet: string | null = WALLET) {
  return POST(
    new Request("http://localhost/api/telegram/settings", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "settings-device",
        ...(wallet ? { authorization: `Bearer ${createSession(wallet, SECRET).session}` } : {}),
      },
      body: JSON.stringify(payload),
    }),
  );
}

let db: FakeTables;
let calls: FakeCall[];

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  db = new FakeTables().put(
    "costsnap_telegram_links",
    { wallet: WALLET, chat_id: 77, username: "ann_example", auto_send: true, linked_at: "2026-12-12T09:00:00Z" },
    { wallet: OTHER_WALLET, chat_id: 78, username: null, auto_send: true, linked_at: "2026-12-12T09:00:00Z" },
  );
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const audits = () => calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json as Record<string, unknown>);

describe("POST /api/telegram/settings", () => {
  it("turns sending each new proof off and on for the wallet's own link only", async () => {
    const off = await post({ autoSend: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true, telegram: { linked: true, username: "@ann_example", autoSend: false } });
    expect(db.rows("costsnap_telegram_links").map((r) => r.auto_send)).toEqual([false, true]);
    expect(await (await post({ autoSend: true })).json()).toMatchObject({ telegram: { autoSend: true } });
    await settleLater();
    expect(audits().map((a) => a.data)).toEqual([
      { step: "settings", autoSend: false },
      { step: "settings", autoSend: true },
    ]);
  });

  it("unlinks the wallet's chat", async () => {
    const res = await post({ unlink: true });
    expect(await res.json()).toEqual({ ok: true, telegram: { linked: false, username: null, autoSend: true } });
    expect(db.rows("costsnap_telegram_links").map((r) => r.wallet)).toEqual([OTHER_WALLET]);
    await settleLater();
    expect(audits()).toEqual([expect.objectContaining({ kind: "telegram_unlink", wallet: WALLET, data: { via: "app" } })]);
  });

  it("answers the link as it is when nothing changes, and nothing linked for a wallet without a chat", async () => {
    expect(await (await post({})).json()).toMatchObject({ telegram: { linked: true, autoSend: true } });
    await post({ unlink: true });
    expect(await (await post({ autoSend: false })).json()).toEqual({ ok: true, telegram: { linked: false, username: null, autoSend: true } });
    expect(await (await post({})).json()).toEqual({ ok: true, telegram: { linked: false, username: null, autoSend: true } });
  });

  it("answers 401 without a session, 400 for a wrong body and 503 when the database is off or down", async () => {
    expect((await post({ autoSend: false }, null)).status).toBe(401);
    expect((await post({ autoSend: "no" })).status).toBe(400);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.down.add("costsnap_telegram_links");
    expect((await post({ autoSend: false })).status).toBe(503);
    vi.stubEnv("SUPABASE_URL", "");
    expect((await post({ autoSend: false })).status).toBe(503);
  });
});
