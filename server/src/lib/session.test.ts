import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, json } from "@/test/fake-supabase";
import { sealMatches, sealText } from "./attestation";
import {
  SESSION_TTL_MS,
  SIGN_IN_TTL_MS,
  checkSignIn,
  consumeNonce,
  createChallenge,
  createSession,
  parseSignInText,
  readSession,
  requireSession,
  signInText,
} from "./session";

// Wallets and secrets below are made up for the tests.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const SECRET = "made-up-sponsor-secret";
const T0 = Date.parse("2026-12-13T12:00:00Z");

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the sign-in text", () => {
  it("names the wallet, a random nonce and the time, and says it moves no funds", () => {
    const { message } = createChallenge(WALLET, SECRET, T0 + 456);
    const lines = message.split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe("CostSnap sign-in");
    expect(lines[1]).toBe(`wallet: ${WALLET}`);
    expect(lines[2]).toMatch(/^nonce: [A-Za-z0-9_-]{22}$/);
    expect(lines[3]).toBe("issued: 2026-12-13T12:00:00Z");
    expect(lines[4]).toBe("Signing this only signs you in to CostSnap. It moves no funds and costs nothing.");
    expect(createChallenge(WALLET, SECRET, T0).message).not.toBe(createChallenge(WALLET, SECRET, T0).message);
    expect(parseSignInText(message)).toEqual({ wallet: WALLET, nonce: lines[2]!.slice(7), issuedAt: "2026-12-13T12:00:00Z" });
  });

  it("reads back nothing but its own format", () => {
    const good = signInText(WALLET, "a".repeat(22), "2026-12-13T12:00:00Z");
    expect(parseSignInText(good)).not.toBeNull();
    expect(parseSignInText(`${good}\nextra: line`)).toBeNull();
    expect(parseSignInText(good.replace("a".repeat(22), "a".repeat(21)))).toBeNull();
    expect(parseSignInText(good.replace(WALLET, "0xNotBase58"))).toBeNull();
    expect(parseSignInText(good.replace("It moves no funds", "It moves funds"))).toBeNull();
  });

  it("is checked for its seal, wallet and age", () => {
    const { message, token } = createChallenge(WALLET, SECRET, T0);
    expect(checkSignIn({ wallet: WALLET, message, token }, SECRET, T0 + 60_000)).toMatchObject({ ok: true, sign: { wallet: WALLET } });
    expect(checkSignIn({ wallet: WALLET, message, token: `${token.slice(0, -1)}x` }, SECRET, T0)).toEqual({ ok: false, reason: "not_sealed" });
    expect(checkSignIn({ wallet: WALLET, message, token }, "another-secret", T0)).toEqual({ ok: false, reason: "not_sealed" });
    expect(checkSignIn({ wallet: OTHER, message, token }, SECRET, T0)).toEqual({ ok: false, reason: "wrong_wallet" });
    expect(checkSignIn({ wallet: WALLET, message, token }, SECRET, T0 + SIGN_IN_TTL_MS + 1000)).toEqual({ ok: false, reason: "expired" });
    expect(checkSignIn({ wallet: WALLET, message, token }, SECRET, T0 - 3 * 60_000)).toEqual({ ok: false, reason: "expired" });
  });

  it("never passes as an attestation seal, nor an attestation seal as a sign-in", () => {
    const { message, token } = createChallenge(WALLET, SECRET, T0);
    expect(sealMatches(message, token, SECRET)).toBe(false);
    expect(checkSignIn({ wallet: WALLET, message, token: sealText(message, SECRET) }, SECRET, T0)).toEqual({ ok: false, reason: "not_sealed" });
  });
});

describe("each sign-in text works once", () => {
  it("in memory without Supabase", async () => {
    expect(await consumeNonce("nonce-memory-1", WALLET, T0)).toBe("fresh");
    expect(await consumeNonce("nonce-memory-1", WALLET, T0 + 1000)).toBe("replay");
    expect(await consumeNonce("nonce-memory-2", WALLET, T0 + 1000)).toBe("fresh");
  });

  it("in the database: a duplicate key is a replay, any other failure is not let through", async () => {
    const seen = new Set<string>();
    const { calls } = fakeSupabase((call) => {
      const { nonce } = call.json as { nonce: string };
      if (nonce === "down") return new Response("unavailable", { status: 503 });
      if (seen.has(nonce)) return json({ code: "23505", message: "duplicate key" }, 409);
      seen.add(nonce);
      return new Response(null, { status: 201 });
    });
    expect(await consumeNonce("nonce-db", WALLET)).toBe("fresh");
    expect(await consumeNonce("nonce-db", WALLET)).toBe("replay");
    await expect(consumeNonce("down", WALLET)).rejects.toMatchObject({ status: 503 });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/rest/v1/costsnap_sign_in_nonces", json: { nonce: "nonce-db", wallet: WALLET } });
  });
});

describe("sessions", () => {
  it("carry the wallet for 30 days", () => {
    const { session, expiresAt, claims } = createSession(WALLET, SECRET, T0);
    expect(session).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(expiresAt).toBe(new Date(T0 + SESSION_TTL_MS).toISOString());
    expect(readSession(session, SECRET, T0 + 1000)).toEqual(claims);
    expect(claims).toMatchObject({ w: WALLET, iat: T0 / 1000, exp: (T0 + SESSION_TTL_MS) / 1000 });
    expect(readSession(session, SECRET, T0 + SESSION_TTL_MS + 1000)).toBeNull();
  });

  it("refuse a forged or altered token", () => {
    const { session } = createSession(WALLET, SECRET, T0);
    const [, payload, mac] = session.split(".");
    // Another wallet in the payload, with the old MAC.
    const altered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString()), w: OTHER })).toString("base64url");
    expect(readSession(`v1.${altered}.${mac}`, SECRET, T0)).toBeNull();
    // A token made with another secret, or with the attestation seal's key.
    expect(readSession(createSession(WALLET, "another-secret", T0).session, SECRET, T0)).toBeNull();
    expect(readSession(`v1.${payload}.${sealText(`v1.${payload}`, SECRET)}`, SECRET, T0)).toBeNull();
    expect(readSession(`v2.${payload}.${mac}`, SECRET, T0)).toBeNull();
    expect(readSession(`v1.${payload}`, SECRET, T0)).toBeNull();
    expect(readSession(`v1.${"x".repeat(600)}.${mac}`, SECRET, T0)).toBeNull();
  });

  it("answer 401 session_expired for a missing, forged or expired session, and the wallet otherwise", async () => {
    const request = (authorization?: string) =>
      new Request("http://localhost/api/me", { method: "POST", headers: authorization ? { authorization } : {} });
    const { session } = createSession(WALLET, SECRET, Date.now());
    const good = requireSession(request(`Bearer ${session}`));
    expect(good).toMatchObject({ ok: true, wallet: WALLET });

    const expired = createSession(WALLET, SECRET, Date.now() - SESSION_TTL_MS - 1000).session;
    for (const header of [undefined, "Bearer", `Basic ${session}`, `Bearer ${session}x`, `Bearer ${expired}`]) {
      const refused = requireSession(request(header));
      expect(refused.ok).toBe(false);
      if (refused.ok) continue;
      expect(refused.response.status).toBe(401);
      expect(refused.response.headers.get("cache-control")).toBe("no-store");
      expect(await refused.response.json()).toEqual({
        ok: false,
        code: "session_expired",
        error: { kind: "unknown", message: "Sign in with your wallet again.", retryable: false },
      });
    }
  });

  it("answer 503 when the server cannot check sessions at all", () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "");
    const res = requireSession(new Request("http://localhost/api/me", { method: "POST", headers: { authorization: "Bearer x" } }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.response.status).toBe(503);
  });
});
