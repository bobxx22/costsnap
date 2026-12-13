import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { WALLET } from "@/test/proofs";
import {
  applyIdentityEvent,
  canonicalJson,
  checkWebhook,
  identityEvent,
  identityFromRow,
  startIdentityCheck,
  supersedes,
  type DiditConfig,
  type IdentityEvent,
} from "./identity";
import { supabaseConfig } from "./supabase";

// Keys, sessions and payloads are made up; Didit is never called.
const DIDIT: DiditConfig = { apiKey: "made-up-didit-key", workflowId: "11111111-2222-3333-4444-555555555555", webhookSecret: "made-up-webhook-secret" };
const SESSION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const NOW = 1_765_900_000;

const hex = (data: string | Buffer, secret = DIDIT.webhookSecret) => createHmac("sha256", secret).update(data).digest("hex");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("webhook signatures", () => {
  const body = { session_id: SESSION, status: "Approved", webhook_type: "status.updated", created_at: NOW - 5, timestamp: NOW, vendor_data: WALLET, score: 97.0, name: "Zoë", nested: { b: 1, a: [2.5, { d: 1, c: 2 }] } };
  // As a server might send it: its own key order and spacing, whole floats written with ".0".
  const raw = Buffer.from(JSON.stringify(body, null, 1).replace('"score": 97', '"score": 97.0'));
  const headers = (h: Record<string, string>) => new Headers({ "x-timestamp": String(NOW), ...h });

  it("accept X-Signature over the raw bytes", () => {
    expect(checkWebhook(raw, headers({ "x-signature": hex(raw) }), DIDIT.webhookSecret, NOW)).toBe("ok");
    expect(checkWebhook(raw, headers({ "x-signature": hex(raw).toUpperCase() }), DIDIT.webhookSecret, NOW)).toBe("ok");
  });

  it("accept X-Signature-V2 over the canonical JSON: sorted keys, compact, whole floats as integers, text unescaped", () => {
    const canonical = canonicalJson(JSON.parse(raw.toString("utf8")));
    expect(canonical).toBe(
      '{"created_at":1765899995,"name":"Zoë","nested":{"a":[2.5,{"c":2,"d":1}],"b":1},"score":97,"session_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee","status":"Approved","timestamp":1765900000,"vendor_data":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU","webhook_type":"status.updated"}',
    );
    expect(checkWebhook(raw, headers({ "x-signature-v2": hex(canonical) }), DIDIT.webhookSecret, NOW)).toBe("ok");
  });

  it("accept the -Previous headers Didit sends for a day after the secret changes", () => {
    const canonical = canonicalJson(JSON.parse(raw.toString("utf8")));
    expect(checkWebhook(raw, headers({ "x-signature": "0".repeat(64), "x-signature-previous": hex(raw) }), DIDIT.webhookSecret, NOW)).toBe("ok");
    expect(checkWebhook(raw, headers({ "x-signature-v2-previous": hex(canonical) }), DIDIT.webhookSecret, NOW)).toBe("ok");
  });

  it("refuse a wrong secret, a changed body, a missing signature and the deprecated simple signature alone", () => {
    expect(checkWebhook(raw, headers({ "x-signature": hex(raw, "another-secret") }), DIDIT.webhookSecret, NOW)).toBe("bad_signature");
    const changed = Buffer.from(raw.toString("utf8").replace("Approved", "Declined"));
    expect(checkWebhook(changed, headers({ "x-signature": hex(raw), "x-signature-v2": hex(canonicalJson(body)) }), DIDIT.webhookSecret, NOW)).toBe("bad_signature");
    expect(checkWebhook(raw, headers({}), DIDIT.webhookSecret, NOW)).toBe("bad_signature");
    const simple = hex(`${NOW}:${SESSION}:Approved:status.updated`);
    expect(checkWebhook(raw, headers({ "x-signature-simple": simple }), DIDIT.webhookSecret, NOW)).toBe("bad_signature");
    expect(checkWebhook(Buffer.from("not json"), headers({ "x-signature-v2": hex("not json") }), DIDIT.webhookSecret, NOW)).toBe("bad_signature");
  });

  it("refuse a call more than 300 seconds off, or without X-Timestamp", () => {
    const signed = { "x-signature": hex(raw) };
    expect(checkWebhook(raw, headers(signed), DIDIT.webhookSecret, NOW + 300)).toBe("ok");
    expect(checkWebhook(raw, headers(signed), DIDIT.webhookSecret, NOW - 300)).toBe("ok");
    expect(checkWebhook(raw, headers(signed), DIDIT.webhookSecret, NOW + 301)).toBe("stale");
    expect(checkWebhook(raw, headers(signed), DIDIT.webhookSecret, NOW - 301)).toBe("stale");
    expect(checkWebhook(raw, new Headers(signed), DIDIT.webhookSecret, NOW)).toBe("stale");
    expect(checkWebhook(raw, new Headers({ ...signed, "x-timestamp": "soon" }), DIDIT.webhookSecret, NOW)).toBe("stale");
  });
});

describe("statuses", () => {
  const at = "2026-12-12T09:00:00Z";
  const check = (status: string, environment: string | null = "live") => identityFromRow({ status, environment, updated_at: at });

  it("map every Didit status, and claim nothing for an unknown one", () => {
    expect(check("Approved").status).toBe("approved");
    expect(check("Declined").status).toBe("declined");
    expect(check("In Review").status).toBe("in_review");
    for (const s of ["Not Started", "In Progress", "Awaiting User", "Resubmitted"]) expect(check(s).status).toBe("pending");
    for (const s of ["Abandoned", "Expired", "Kyc Expired", "approved", "Something New"]) expect(check(s).status).toBe("none");
    expect(identityFromRow(null)).toEqual({ status: "none", testMode: false, updatedAt: null });
  });

  it("count a check as test mode unless it ran in Didit's live environment and the server is not in test mode", () => {
    expect(check("Approved", "live").testMode).toBe(false);
    expect(check("Approved", "sandbox").testMode).toBe(true);
    expect(check("Approved", null).testMode).toBe(true);
    vi.stubEnv("DIDIT_TEST_MODE", "1");
    expect(check("Approved", "live").testMode).toBe(true);
  });
});

describe("events", () => {
  const payload = (over: Record<string, unknown> = {}) => ({
    event_id: "e1",
    session_id: SESSION,
    status: "In Review",
    webhook_type: "status.updated",
    created_at: NOW,
    timestamp: NOW + 60,
    vendor_data: WALLET,
    metadata: { wallet: WALLET },
    environment: "live",
    decision: { id_verification: { first_name: "Made", last_name: "Up", document_number: "X0000000" } },
    ...over,
  });

  it("keep only the wallet, the session, the status, the environment and the time", () => {
    const event = identityEvent(payload());
    expect(event).toEqual({ wallet: WALLET, sessionId: SESSION, status: "In Review", environment: "live", createdAt: NOW * 1000 });
    expect(JSON.stringify(event)).not.toContain("X0000000");
  });

  it("take the wallet from the metadata when vendor_data is missing, and the time from an ISO string too", () => {
    expect(identityEvent(payload({ vendor_data: undefined, created_at: "2026-12-16T15:46:40Z" }))).toMatchObject({
      wallet: WALLET,
      createdAt: Date.parse("2026-12-16T15:46:40Z"),
    });
  });

  it("ignore events about other things, unknown statuses and incomplete bodies", () => {
    expect(identityEvent(payload({ webhook_type: "transaction.created" }))).toBeNull();
    expect(identityEvent(payload({ webhook_type: "user.status.updated" }))).toBeNull();
    expect(identityEvent(payload({ status: "Something New" }))).toBeNull();
    expect(identityEvent(payload({ vendor_data: "not a wallet", metadata: {} }))).toBeNull();
    expect(identityEvent(payload({ session_id: "../x" }))).toBeNull();
    expect(identityEvent(payload({ created_at: undefined }))).toBeNull();
    expect(identityEvent([])).toBeNull();
    expect(identityEvent(payload({ webhook_type: "data.updated" }))).not.toBeNull();
  });

  it("order by Didit's time: a newer event wins, an older one never overwrites, and in the same second the later stage wins", () => {
    const row = (status: string, at: string | null) => ({ status, event_at: at });
    const t = "2026-12-16T15:46:40.000Z";
    const ms = Date.parse(t);
    expect(supersedes({ status: "In Progress", createdAt: ms }, row("Not Started", null))).toBe(true);
    expect(supersedes({ status: "Approved", createdAt: ms + 1000 }, row("In Review", t))).toBe(true);
    expect(supersedes({ status: "In Review", createdAt: ms - 1000 }, row("Approved", t))).toBe(false);
    expect(supersedes({ status: "Approved", createdAt: ms }, row("In Progress", t))).toBe(true);
    expect(supersedes({ status: "In Progress", createdAt: ms }, row("Approved", t))).toBe(false);
    expect(supersedes({ status: "Approved", createdAt: ms }, row("Approved", t))).toBe(false);
  });
});

describe("recording events", () => {
  const event = (status: string, secondsAfter: number, environment: string | null = "live"): IdentityEvent => ({
    wallet: WALLET,
    sessionId: SESSION,
    status,
    environment,
    createdAt: (NOW + secondsAfter) * 1000,
  });

  function project(status = "Not Started") {
    const db = new FakeTables().put("costsnap_identity", {
      wallet: WALLET,
      provider: "didit",
      session_id: SESSION,
      status,
      environment: null,
      updated_at: "2026-12-16T15:00:00Z",
      approved_at: null,
      event_at: null,
    });
    const { calls } = fakeSupabase(db.handle);
    return { db, calls, cfg: supabaseConfig()! };
  }

  it("applies newer events and drops older ones that arrive late", async () => {
    const { db, cfg } = project();
    expect(await applyIdentityEvent(cfg, event("In Progress", 0))).toBe("applied");
    expect(await applyIdentityEvent(cfg, event("Approved", 120))).toBe("applied");
    expect(await applyIdentityEvent(cfg, event("In Review", 60))).toBe("older");
    const row = db.rows("costsnap_identity")[0]!;
    expect(row).toMatchObject({
      status: "Approved",
      environment: "live",
      event_at: new Date((NOW + 120) * 1000).toISOString(),
      updated_at: new Date((NOW + 120) * 1000).toISOString(),
      approved_at: new Date((NOW + 120) * 1000).toISOString(),
    });
    expect(identityFromRow(row as never)).toMatchObject({ status: "approved", testMode: false });
  });

  it("keeps the time of the last change when the same status comes again", async () => {
    const { db, cfg } = project();
    expect(await applyIdentityEvent(cfg, event("In Review", 0))).toBe("applied");
    expect(await applyIdentityEvent(cfg, event("In Review", 30))).toBe("unchanged");
    expect(db.rows("costsnap_identity")[0]).toMatchObject({ updated_at: new Date(NOW * 1000).toISOString(), event_at: new Date((NOW + 30) * 1000).toISOString() });
  });

  it("writes only if the row is still as it was read, and reads again when it changed in between", async () => {
    const db = new FakeTables().put("costsnap_identity", { wallet: WALLET, session_id: SESSION, status: "Not Started", environment: null, updated_at: "2026-12-16T15:00:00Z", approved_at: null, event_at: null });
    let racing = true;
    const { calls } = fakeSupabase((call) => {
      // Another event lands between this one's read and its write.
      if (racing && call.method === "PATCH") {
        racing = false;
        Object.assign(db.rows("costsnap_identity")[0]!, { status: "Approved", event_at: new Date((NOW + 300) * 1000).toISOString() });
      }
      return db.handle(call);
    });
    expect(await applyIdentityEvent(supabaseConfig()!, event("In Progress", 10))).toBe("older");
    expect(db.rows("costsnap_identity")[0]).toMatchObject({ status: "Approved" });
    const write = calls.find((c) => c.method === "PATCH")!;
    expect(Object.fromEntries(write.url.searchParams)).toEqual({
      wallet: `eq.${WALLET}`,
      session_id: `eq.${SESSION}`,
      status: "eq.Not Started",
      event_at: "is.null",
    });
  });

  it("ignores an event of another session or of a wallet without a check here", async () => {
    const { db, cfg } = project();
    expect(await applyIdentityEvent(cfg, { ...event("Approved", 10), sessionId: "ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee" })).toBe("unknown_session");
    expect(await applyIdentityEvent(cfg, { ...event("Approved", 10), wallet: "So11111111111111111111111111111111111111112" })).toBe("unknown_session");
    expect(db.rows("costsnap_identity")[0]).toMatchObject({ status: "Not Started" });
  });

  it("keeps a sandbox check in test mode", async () => {
    const { db, cfg } = project();
    await applyIdentityEvent(cfg, event("Approved", 10, "sandbox"));
    expect(identityFromRow(db.rows("costsnap_identity")[0] as never)).toMatchObject({ status: "approved", testMode: true });
  });
});

describe("starting a check", () => {
  let didit: Array<{ headers: Headers; body: Record<string, unknown> }>;
  let diditAnswer: Response | (() => Response);

  beforeEach(() => {
    didit = [];
    diditAnswer = () => json({ session_id: SESSION, session_number: 1, session_token: "AbCdEf123456", url: "https://verify.didit.me/en/session/AbCdEf123456", status: "Not Started", vendor_data: WALLET }, 201);
  });

  function project(rows: Record<string, unknown>[] = []) {
    const db = new FakeTables().put("costsnap_identity", ...rows);
    fakeSupabase((call: FakeCall) => {
      if (call.url.host === "verification.didit.me") {
        expect(call.path).toBe("/v3/session/");
        didit.push({ headers: call.headers, body: call.json as Record<string, unknown> });
        return typeof diditAnswer === "function" ? diditAnswer() : diditAnswer;
      }
      return db.handle(call);
    });
    return { db, cfg: supabaseConfig()! };
  }

  it("creates a Didit session for the wallet and records it", async () => {
    const { db, cfg } = project();
    const result = await startIdentityCheck(cfg, DIDIT, WALLET);
    expect(result).toMatchObject({ started: true, url: "https://verify.didit.me/en/session/AbCdEf123456", sessionId: SESSION, identity: { status: "pending", testMode: true } });
    expect(didit).toHaveLength(1);
    expect(didit[0]!.headers.get("x-api-key")).toBe(DIDIT.apiKey);
    expect(didit[0]!.body).toEqual({
      workflow_id: DIDIT.workflowId,
      vendor_data: WALLET,
      callback: "costsnap://identity-done",
      callback_method: "both",
      metadata: { wallet: WALLET },
    });
    expect(db.rows("costsnap_identity")).toEqual([
      expect.objectContaining({ wallet: WALLET, provider: "didit", session_id: SESSION, status: "Not Started", environment: null, event_at: null, approved_at: null }),
    ]);
  });

  it("starts nothing for a wallet that passed already", async () => {
    const { cfg } = project([{ wallet: WALLET, session_id: SESSION, status: "Approved", environment: "live", updated_at: "2026-12-16T15:00:00Z", approved_at: "2026-12-16T15:00:00Z", event_at: "2026-12-16T15:00:00Z" }]);
    expect(await startIdentityCheck(cfg, DIDIT, WALLET)).toEqual({
      started: false,
      url: null,
      identity: { status: "approved", testMode: false, updatedAt: "2026-12-16T15:00:00.000Z" },
    });
    expect(didit).toHaveLength(0);
  });

  it("replaces a finished check with a new session, but keeps the record of a session Didit hands back unfinished", async () => {
    const { db, cfg } = project([{ wallet: WALLET, session_id: "old-session-0000", status: "Declined", environment: "live", updated_at: "2026-12-10T15:00:00Z", approved_at: null, event_at: "2026-12-10T15:00:00Z" }]);
    await startIdentityCheck(cfg, DIDIT, WALLET);
    expect(db.rows("costsnap_identity")).toEqual([expect.objectContaining({ session_id: SESSION, status: "Not Started", event_at: null })]);

    Object.assign(db.rows("costsnap_identity")[0]!, { status: "In Progress", event_at: "2026-12-16T15:10:00Z" });
    const again = await startIdentityCheck(cfg, DIDIT, WALLET);
    expect(again).toMatchObject({ started: true, identity: { status: "pending" } });
    expect(db.rows("costsnap_identity")[0]).toMatchObject({ status: "In Progress", event_at: "2026-12-16T15:10:00Z" });
  });

  it("throws DiditError when Didit refuses or answers something unexpected, and records nothing", async () => {
    const { db, cfg } = project();
    diditAnswer = () => json({ detail: "not enough credits" }, 403);
    await expect(startIdentityCheck(cfg, DIDIT, WALLET)).rejects.toMatchObject({ name: "DiditError", status: 403 });
    diditAnswer = () => json({ session_id: SESSION, url: "javascript:alert(1)" }, 201);
    await expect(startIdentityCheck(cfg, DIDIT, WALLET)).rejects.toMatchObject({ name: "DiditError", status: 502 });
    expect(db.rows("costsnap_identity")).toEqual([]);
    const err = await startIdentityCheck(cfg, DIDIT, WALLET).catch((e: unknown) => e);
    expect(String(err)).not.toContain(DIDIT.apiKey);
  });
});
