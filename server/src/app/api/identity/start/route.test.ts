import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { createSession } from "@/lib/session";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { WALLET } from "@/test/proofs";
import { POST } from "./route";

// Keys and sessions are made up; Didit is answered by the fake.
const SECRET = "made-up-sponsor-secret";
const SESSION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const URL_ = "https://verify.didit.me/en/session/AbCdEf123456";

function post(session: string | null = createSession(WALLET, SECRET).session) {
  return POST(
    new Request("http://localhost/api/identity/start", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": "identity-device", ...(session ? { authorization: `Bearer ${session}` } : {}) },
      body: "{}",
    }),
  );
}

let db: FakeTables;
let calls: FakeCall[];
let didit: Response;

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("DIDIT_API_KEY", "made-up-didit-key");
  vi.stubEnv("DIDIT_WORKFLOW_ID", "11111111-2222-3333-4444-555555555555");
  vi.stubEnv("DIDIT_WEBHOOK_SECRET", "made-up-webhook-secret");
  db = new FakeTables();
  didit = json({ session_id: SESSION, url: URL_, status: "Not Started" }, 201);
  calls = fakeSupabase((call) => (call.url.host === "verification.didit.me" ? didit : db.handle(call))).calls;
});

afterEach(async () => {
  await settleLater();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/identity/start", () => {
  it("answers Didit's link and the pending check, and logs the start", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, url: URL_, identity: { status: "pending", testMode: true, updatedAt: expect.any(String) } });
    expect(db.rows("costsnap_identity")).toEqual([expect.objectContaining({ wallet: WALLET, session_id: SESSION, status: "Not Started" })]);
    await settleLater();
    expect(calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json)).toEqual([
      expect.objectContaining({ kind: "identity_start", wallet: WALLET, data: { provider: "didit", sessionId: SESSION, status: "Not Started" } }),
    ]);
  });

  it("answers no link for a wallet that passed already", async () => {
    db.put("costsnap_identity", { wallet: WALLET, session_id: SESSION, status: "Approved", environment: "live", updated_at: "2026-12-16T15:00:00Z", approved_at: "2026-12-16T15:00:00Z", event_at: "2026-12-16T15:00:00Z" });
    expect(await (await post()).json()).toEqual({ ok: true, url: null, identity: { status: "approved", testMode: false, updatedAt: "2026-12-16T15:00:00.000Z" } });
    expect(calls.some((c) => c.url.host === "verification.didit.me")).toBe(false);
  });

  it("answers 502 when Didit refuses, 503 when the feature is off, 401 without a session", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    didit = json({ detail: "made-up refusal" }, 500);
    const refused = await post();
    expect(refused.status).toBe(502);
    expect((await refused.json()).error).toMatchObject({ kind: "network", retryable: true });
    expect((await post(null)).status).toBe(401);
    vi.stubEnv("DIDIT_WORKFLOW_ID", "");
    expect((await post()).status).toBe(503);
  });
});
