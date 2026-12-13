import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { createSession } from "@/lib/session";
import { webhookSecret, webhookUrl } from "@/lib/telegram";
import { fakeSupabase } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { FAKE_BOT_NAME, FAKE_BOT_TOKEN, startFakeTelegram, type FakeTelegram } from "@/test/fake-telegram";
import { WALLET } from "@/test/proofs";

const SECRET = "made-up-sponsor-secret";

let telegram: FakeTelegram;

/** A fresh route and bot module (the bot's setup runs once per instance), with the matching settleLater. */
async function route() {
  vi.resetModules();
  const { settleLater: settle } = await import("@/lib/later");
  return Object.assign((await import("./route")).POST, { settle });
}

function post(POST: (req: Request) => Promise<Response>, session: string | null, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/telegram/link", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "link-device",
        ...(session ? { authorization: `Bearer ${session}` } : {}),
        ...headers,
      },
      body: "{}",
    }),
  );
}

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

describe("POST /api/telegram/link", () => {
  it("sets the bot up, stores a 15-minute code and answers its t.me link", async () => {
    const POST = await route();
    const db = new FakeTables();
    const { calls } = fakeSupabase(db.handle);
    const before = Date.now();
    const res = await post(POST, createSession(WALLET, SECRET).session);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: true; url: string; expiresAt: string };
    const code = new RegExp(`^https://t\\.me/${FAKE_BOT_NAME}\\?start=([A-Za-z0-9_-]{24})$`).exec(body.url)?.[1];
    expect(code).toBeDefined();
    const ttl = Date.parse(body.expiresAt) - before;
    expect(ttl).toBeGreaterThan(14.9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000 + 1_000);
    expect(db.rows("costsnap_telegram_codes")).toEqual([expect.objectContaining({ code, wallet: WALLET, expires_at: body.expiresAt })]);

    expect(telegram.webhook).toEqual({ url: webhookUrl(FAKE_BOT_TOKEN), secret: webhookSecret(FAKE_BOT_TOKEN) });
    await POST.settle();
    const logged = calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json);
    expect(logged).toEqual([expect.objectContaining({ kind: "telegram_link", wallet: WALLET, data: { step: "code", expiresAt: body.expiresAt } })]);
    // The code itself is never logged.
    expect(JSON.stringify(logged)).not.toContain(code!);

    // A second link: a new code, and no new setup.
    const again = (await (await post(POST, createSession(WALLET, SECRET).session)).json()) as { url: string };
    expect(again.url).not.toBe(body.url);
    expect(telegram.of("setWebhook")).toHaveLength(1);
    expect(telegram.of("getMe")).toHaveLength(1);
  });

  it("answers 401 without a session, and 503 while Telegram or the database is off", async () => {
    const POST = await route();
    fakeSupabase(new FakeTables().handle);
    const unsigned = await post(POST, null);
    expect(unsigned.status).toBe(401);
    expect((await unsigned.json()).code).toBe("session_expired");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect((await post(POST, createSession(WALLET, SECRET).session)).status).toBe(503);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", FAKE_BOT_TOKEN);
    vi.stubEnv("SUPABASE_URL", "");
    expect((await post(POST, createSession(WALLET, SECRET).session)).status).toBe(503);
    expect(telegram.calls).toHaveLength(0);
  });

  it("answers 502 when Telegram cannot be reached, and stores no code", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const POST = await route();
    const db = new FakeTables();
    fakeSupabase(db.handle);
    telegram.fail("getWebhookInfo", 500);
    const res = await post(POST, createSession(WALLET, SECRET).session);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatchObject({ kind: "network", retryable: true });
    expect(db.rows("costsnap_telegram_codes")).toEqual([]);
  });

  it("refuses other sites", async () => {
    const POST = await route();
    fakeSupabase(new FakeTables().handle);
    expect((await post(POST, createSession(WALLET, SECRET).session, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});
