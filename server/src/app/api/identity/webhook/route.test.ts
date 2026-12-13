import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson } from "@/lib/identity";
import { settleLater } from "@/lib/later";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { WALLET } from "@/test/proofs";
import { POST } from "./route";

// The secret, the session and the payloads are made up.
const SECRET = "made-up-webhook-secret";
const SESSION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

const nowSec = () => Math.floor(Date.now() / 1000);

function payload(status: string, createdAt: number, over: Record<string, unknown> = {}) {
  return {
    event_id: `event-${status}-${createdAt}`,
    session_id: SESSION,
    status,
    webhook_type: "status.updated",
    created_at: createdAt,
    timestamp: nowSec(),
    vendor_data: WALLET,
    metadata: { wallet: WALLET },
    environment: "live",
    decision: { id_verification: { first_name: "Made", last_name: "Up", document_number: "X0000000", portrait_image: "https://example.invalid/face.jpg" } },
    ...over,
  };
}

function send(body: unknown, opts: { secret?: string; timestamp?: number; v2?: boolean } = {}) {
  const raw = JSON.stringify(body);
  const secret = opts.secret ?? SECRET;
  const signed = opts.v2 ? canonicalJson(body) : raw;
  const signature = createHmac("sha256", secret).update(signed).digest("hex");
  return POST(
    new Request("http://localhost/api/identity/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-timestamp": String(opts.timestamp ?? nowSec()),
        [opts.v2 ? "x-signature-v2" : "x-signature"]: signature,
      },
      body: raw,
    }),
  );
}

let db: FakeTables;
let calls: FakeCall[];

beforeEach(() => {
  vi.stubEnv("DIDIT_API_KEY", "made-up-didit-key");
  vi.stubEnv("DIDIT_WORKFLOW_ID", "11111111-2222-3333-4444-555555555555");
  vi.stubEnv("DIDIT_WEBHOOK_SECRET", SECRET);
  db = new FakeTables().put("costsnap_identity", {
    wallet: WALLET,
    provider: "didit",
    session_id: SESSION,
    status: "Not Started",
    environment: null,
    updated_at: "2026-12-16T15:00:00Z",
    approved_at: null,
    event_at: null,
  });
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const row = () => db.rows("costsnap_identity")[0]!;
const audits = () => calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json as Record<string, unknown>);

describe("POST /api/identity/webhook", () => {
  it("records a signed status change and logs only the status", async () => {
    const t = nowSec() - 10;
    const res = await send(payload("Approved", t));
    expect(res.status).toBe(200);
    expect(row()).toMatchObject({ status: "Approved", environment: "live", approved_at: new Date(t * 1000).toISOString() });
    await settleLater();
    expect(audits()).toEqual([
      expect.objectContaining({ kind: "identity_update", wallet: WALLET, data: { status: "Approved" }, device_hash: null, network_hash: null, app: null }),
    ]);
    // Nothing about the person reaches the database.
    const written = JSON.stringify(calls.filter((c) => c.method !== "GET").map((c) => c.json));
    for (const secret of ["Made", "X0000000", "face.jpg"]) expect(written).not.toContain(secret);
  });

  it("accepts X-Signature-V2 too", async () => {
    expect((await send(payload("In Review", nowSec() - 5), { v2: true })).status).toBe(200);
    expect(row().status).toBe("In Review");
  });

  it("refuses a bad signature and a call more than 5 minutes old, changing nothing", async () => {
    expect((await send(payload("Approved", nowSec()), { secret: "another-secret" })).status).toBe(401);
    expect((await send(payload("Approved", nowSec()), { timestamp: nowSec() - 301 })).status).toBe(401);
    expect((await send(payload("Approved", nowSec()), { timestamp: nowSec() + 301 })).status).toBe(401);
    expect(row().status).toBe("Not Started");
    await settleLater();
    expect(calls).toHaveLength(0);
  });

  it("never lets an older event overwrite a newer one, whatever order they arrive in", async () => {
    const t = nowSec() - 100;
    await send(payload("Declined", t + 50));
    await send(payload("In Review", t));
    expect(row()).toMatchObject({ status: "Declined", event_at: new Date((t + 50) * 1000).toISOString() });
    await settleLater();
    expect(audits().map((a) => a.data)).toEqual([{ status: "Declined" }]);
  });

  it("answers 200 for events it does not record: another session, another kind, an unknown wallet", async () => {
    expect((await send(payload("Approved", nowSec(), { session_id: "ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee" }))).status).toBe(200);
    expect((await send(payload("Approved", nowSec(), { webhook_type: "transaction.created" }))).status).toBe(200);
    expect((await send(payload("Approved", nowSec(), { vendor_data: "nobody", metadata: {} }))).status).toBe(200);
    expect(row().status).toBe("Not Started");
  });

  it("answers 500 when the database fails, so Didit sends it again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.down.add("costsnap_identity");
    expect((await send(payload("Approved", nowSec()))).status).toBe(500);
  });

  it("answers 503 while identity checks are off, and 400 for a signed body that is not JSON", async () => {
    const raw = "not json";
    const res = await POST(
      new Request("http://localhost/api/identity/webhook", {
        method: "POST",
        headers: { "x-timestamp": String(nowSec()), "x-signature": createHmac("sha256", SECRET).update(raw).digest("hex") },
        body: raw,
      }),
    );
    expect(res.status).toBe(400);
    vi.stubEnv("DIDIT_WEBHOOK_SECRET", "");
    expect((await send(payload("Approved", nowSec()))).status).toBe(503);
  });
});
