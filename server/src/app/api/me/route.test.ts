import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_TTL_MS, createSession } from "@/lib/session";
import { fakeSupabase, json } from "@/test/fake-supabase";

// The wallet, the secret and the rows are made up; the Seeker lookup never leaves the test.
const getSeekerGenesisTokens = vi.fn(async () => [{ memberNumber: 77n, mint: "M", tokenAccount: "T" }]);
vi.mock("@solana-mobile/skr-genesis-token", () => ({ getSeekerGenesisTokens }));

const { POST } = await import("./route");

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SECRET = "made-up-sponsor-secret";

function post(session: string | null, payload: unknown = {}, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/me", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "me-device",
        ...(session ? { authorization: `Bearer ${session}` } : {}),
        ...headers,
      },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/me", () => {
  it("answers the signed-in wallet's account, without Supabase too", async () => {
    const { session } = createSession(WALLET, SECRET);
    const res = await post(session);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      account: {
        wallet: WALLET,
        seeker: { member: 77 },
        identity: { status: "none", testMode: false, updatedAt: null },
        telegram: { linked: false, username: null, autoSend: true },
        proofCount: 0,
        features: { storage: false, telegram: false, identity: false },
      },
    });
    // An empty body is fine too.
    expect((await post(session, "")).status).toBe(200);
  });

  it("counts the wallet's proofs and reads its links from the database", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "made-up-token");
    fakeSupabase((call) => {
      if (call.path === "/rest/v1/costsnap_proofs") return json([], 206, { "content-range": "0-0/3" });
      if (call.path === "/rest/v1/costsnap_telegram_links") return json([{ username: "fan", auto_send: true }]);
      return json([]);
    });
    const { session } = createSession(WALLET, SECRET);
    const body = (await (await post(session)).json()) as { account: object };
    expect(body.account).toMatchObject({
      proofCount: 3,
      telegram: { linked: true, username: "@fan", autoSend: true },
      features: { storage: true, telegram: true, identity: false },
    });
  });

  it("answers 401 session_expired without a session, with a forged one or an expired one", async () => {
    const expired = createSession(WALLET, SECRET, Date.now() - SESSION_TTL_MS - 60_000).session;
    const forged = createSession(WALLET, "another-secret").session;
    for (const session of [null, expired, forged]) {
      const res = await post(session);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        ok: false,
        code: "session_expired",
        error: { kind: "unknown", message: "Sign in with your wallet again.", retryable: false },
      });
    }
  });

  it("refuses other sites and bodies that are not JSON before looking at the session", async () => {
    const { session } = createSession(WALLET, SECRET);
    expect((await post(session, {}, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(session, {}, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(session, "[1,")).status).toBe(400);
  });
});
