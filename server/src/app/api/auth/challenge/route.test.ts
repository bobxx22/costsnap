import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSignIn } from "@/lib/session";
import { POST } from "./route";

// The wallet and the secret are made up for the tests.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SECRET = "made-up-sponsor-secret";

let device = 0;
function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/auth/challenge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": `challenge-device-${device}`, ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

beforeEach(() => {
  device++;
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/auth/challenge", () => {
  it("answers a sealed sign-in text for the wallet", async () => {
    const res = await post({ wallet: WALLET });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: true; message: string; token: string };
    expect(body.ok).toBe(true);
    expect(body.message.split("\n")[1]).toBe(`wallet: ${WALLET}`);
    expect(body.message).toContain("It moves no funds and costs nothing.");
    expect(checkSignIn({ wallet: WALLET, message: body.message, token: body.token }, SECRET).ok).toBe(true);
  });

  it("refuses what it does not understand, other sites and other content types", async () => {
    expect((await post({ wallet: "0xNotBase58" })).status).toBe(400);
    expect((await post("{")).status).toBe(400);
    expect((await post({ wallet: WALLET }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ wallet: WALLET }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(JSON.stringify({ wallet: WALLET, pad: "x".repeat(2000) }))).status).toBe(413);
  });

  it("is unavailable without the server's secret", async () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "");
    expect((await post({ wallet: WALLET })).status).toBe(503);
  });

  it("allows 60 sign-in texts per phone an hour", async () => {
    for (let i = 0; i < 60; i++) expect((await post({ wallet: WALLET })).status).toBe(200);
    const refused = await post({ wallet: WALLET });
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.kind).toBe("limit");
  });
});
