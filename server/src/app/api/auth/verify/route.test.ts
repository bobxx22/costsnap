import { generateKeyPairSigner, signBytes, type KeyPairSigner } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { createChallenge, readSession } from "@/lib/session";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";

// Keys are made fresh for each test; the secret is made up. The Seeker lookup never leaves the test.
vi.mock("@solana-mobile/skr-genesis-token", () => ({ getSeekerGenesisTokens: vi.fn(async () => []) }));

const { POST } = await import("./route");

const SECRET = "made-up-sponsor-secret";

let device = 0;
function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": `verify-device-${device}`, ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

/** A sign-in request as the app sends it: a sealed text for the wallet, signed by `signer` (the wallet itself by default). */
async function signedIn(wallet: KeyPairSigner, opts: { now?: number; signer?: KeyPairSigner; token?: string } = {}) {
  const { message, token } = createChallenge(wallet.address, SECRET, opts.now ?? Date.now());
  const signature = await signBytes((opts.signer ?? wallet).keyPair.privateKey, new TextEncoder().encode(message));
  return { wallet: wallet.address, message, token: opts.token ?? token, signature: Buffer.from(signature).toString("base64") };
}

beforeEach(() => {
  device++;
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/auth/verify", () => {
  it("trades a signed sign-in text for a 30-day session and the account", async () => {
    const wallet = await generateKeyPairSigner();
    const res = await post(await signedIn(wallet));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: true; session: string; expiresAt: string; account: { wallet: string; features: object } };
    expect(readSession(body.session, SECRET)?.w).toBe(wallet.address);
    expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(body.account).toMatchObject({ wallet: wallet.address, seeker: null, proofCount: 0, features: { storage: false, telegram: false, identity: false } });
  });

  it("refuses the same signed text a second time", async () => {
    const wallet = await generateKeyPairSigner();
    const body = await signedIn(wallet);
    expect((await post(body)).status).toBe(200);
    const replay = await post(body);
    expect(replay.status).toBe(409);
    expect((await replay.json()).error.message).toMatch(/already used/);
  });

  it("uses each text once across instances through the database, and logs the sign-in without the session", async () => {
    const nonces = new Set<string>();
    const { calls } = fakeSupabase((call: FakeCall) => {
      if (call.path === "/rest/v1/costsnap_sign_in_nonces") {
        const { nonce } = call.json as { nonce: string };
        if (nonces.has(nonce)) return json({ code: "23505", message: "duplicate key" }, 409);
        nonces.add(nonce);
        return new Response(null, { status: 201 });
      }
      if (call.path === "/rest/v1/costsnap_audit") return new Response(null, { status: 201 });
      if (call.method === "GET") return json([], 200, { "content-range": "*/0" });
      return undefined;
    });
    const wallet = await generateKeyPairSigner();
    const body = await signedIn(wallet);
    const first = await post(body);
    expect(first.status).toBe(200);
    const { session } = (await first.json()) as { session: string };
    expect((await post(body)).status).toBe(409);
    await settleLater();
    const logged = calls.filter((c) => c.path === "/rest/v1/costsnap_audit");
    expect(logged).toHaveLength(1);
    expect(logged[0]!.json).toMatchObject({ kind: "sign_in", wallet: wallet.address, data: { session: readSession(session, SECRET)!.sid } });
    expect(Buffer.from(logged[0]!.bytes!).toString()).not.toContain(session);
  });

  it("refuses rather than lets a text through unchecked when the database fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeSupabase(() => new Response("down", { status: 503 }));
    const res = await post(await signedIn(await generateKeyPairSigner()));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatchObject({ kind: "network", retryable: true });
  });

  it("refuses a text signed by another key, sealed elsewhere, for another wallet or too old", async () => {
    const wallet = await generateKeyPairSigner();
    const other = await generateKeyPairSigner();

    const wrongKey = await post(await signedIn(wallet, { signer: other }));
    expect(wrongKey.status).toBe(400);
    expect((await wrongKey.json()).error).toMatchObject({ kind: "sign_rejected" });

    const forged = await post(await signedIn(wallet, { token: "x".repeat(43) }));
    expect(forged.status).toBe(400);
    expect((await forged.json()).error.message).toMatch(/not prepared here/);

    const otherWallet = await post({ ...(await signedIn(wallet)), wallet: other.address });
    expect(otherWallet.status).toBe(400);
    expect((await otherWallet.json()).error.message).toMatch(/another wallet/);

    const old = await post(await signedIn(wallet, { now: Date.now() - 11 * 60_000 }));
    expect(old.status).toBe(400);
    expect((await old.json()).error.message).toMatch(/took too long/);
  });

  it("refuses other sites, other content types, big bodies and bodies it does not understand", async () => {
    const body = await signedIn(await generateKeyPairSigner());
    expect((await post(body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(JSON.stringify({ ...body, pad: "x".repeat(3000) }))).status).toBe(413);
    expect((await post({ ...body, signature: "short" })).status).toBe(400);
  });

  it("allows 30 sign-ins per phone an hour", async () => {
    const wallet = await generateKeyPairSigner();
    for (let i = 0; i < 30; i++) expect((await post(await signedIn(wallet))).status).toBe(200);
    const refused = await post(await signedIn(wallet));
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.kind).toBe("limit");
  });
});
