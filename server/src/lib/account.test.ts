import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";

// Wallets, member numbers and rows below are made up for the tests.

const getSeekerGenesisTokens = vi.fn();
vi.mock("@solana-mobile/skr-genesis-token", () => ({ getSeekerGenesisTokens }));

const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

/** A fresh copy, so the Seeker cache starts empty. */
async function account() {
  vi.resetModules();
  return import("./account");
}

beforeEach(() => {
  getSeekerGenesisTokens.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getSeekerGenesisTokens.mockReset();
});

function database(rows: { identity?: unknown[]; telegram?: unknown[]; count?: number; down?: boolean }) {
  return fakeSupabase((call: FakeCall) => {
    if (rows.down) return new Response("down", { status: 503 });
    if (call.path === "/rest/v1/costsnap_identity") return json(rows.identity ?? []);
    if (call.path === "/rest/v1/costsnap_telegram_links") return json(rows.telegram ?? []);
    if (call.path === "/rest/v1/costsnap_proofs") return json([], 200, { "content-range": rows.count ? `0-0/${rows.count}` : "*/0" });
    return undefined;
  });
}

describe("the account", () => {
  it("answers without Supabase, with the features that need it off", async () => {
    const { accountOf } = await account();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "made-up-token");
    expect(await accountOf(WALLET)).toEqual({
      wallet: WALLET,
      seeker: null,
      identity: { status: "none", testMode: false, updatedAt: null },
      telegram: { linked: false, username: null, autoSend: true },
      proofCount: 0,
      features: { storage: false, telegram: false, identity: false },
    });
  });

  it("reads the identity check, the Telegram link and the proof count", async () => {
    const { accountOf } = await account();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "made-up-token");
    vi.stubEnv("DIDIT_API_KEY", "k");
    vi.stubEnv("DIDIT_WORKFLOW_ID", "w");
    vi.stubEnv("DIDIT_WEBHOOK_SECRET", "s");
    getSeekerGenesisTokens.mockResolvedValue([{ memberNumber: 1234n, mint: "M", tokenAccount: "T" }]);
    const { calls } = database({
      identity: [{ status: "Approved", environment: "live", updated_at: "2026-12-12T09:00:00+00:00" }],
      telegram: [{ username: "costsnap_fan", auto_send: false }],
      count: 7,
    });
    expect(await accountOf(WALLET)).toEqual({
      wallet: WALLET,
      seeker: { member: 1234 },
      identity: { status: "approved", testMode: false, updatedAt: "2026-12-12T09:00:00.000Z" },
      telegram: { linked: true, username: "@costsnap_fan", autoSend: false },
      proofCount: 7,
      features: { storage: true, telegram: true, identity: true },
    });
    const count = calls.find((c) => c.path === "/rest/v1/costsnap_proofs")!;
    expect(count.headers.get("prefer")).toBe("count=exact");
    expect(count.headers.get("range")).toBe("0-0");
    expect(count.url.searchParams.get("signer")).toBe(`eq.${WALLET}`);
  });

  it("starts with nothing linked and nothing checked when the wallet has no rows", async () => {
    const { accountOf } = await account();
    database({});
    expect(await accountOf(WALLET)).toMatchObject({
      identity: { status: "none", testMode: false, updatedAt: null },
      telegram: { linked: false, username: null, autoSend: true },
      proofCount: 0,
      features: { storage: true, telegram: false, identity: false },
    });
  });

  it("reports the database features off, not wrong data, when the database cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { accountOf } = await account();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "made-up-token");
    database({ down: true });
    expect(await accountOf(WALLET)).toMatchObject({
      telegram: { linked: false },
      proofCount: 0,
      features: { storage: false, telegram: false, identity: false },
    });
    expect(warn).toHaveBeenCalledWith("Account: the database could not be read (project.supabase.example: HTTP 503)");
  });

  it("keeps a Seeker lookup for 10 minutes, but not a failed one", async () => {
    const { seekerOf } = await account();
    getSeekerGenesisTokens.mockRejectedValueOnce(new Error("rpc down"));
    expect(await seekerOf(WALLET)).toBeNull();
    getSeekerGenesisTokens.mockResolvedValue([{ memberNumber: 42n, mint: "M", tokenAccount: "T" }]);
    expect(await seekerOf(WALLET)).toEqual({ member: 42 });
    expect(await seekerOf(WALLET)).toEqual({ member: 42 });
    expect(getSeekerGenesisTokens).toHaveBeenCalledTimes(2);
    const [, owner, options] = getSeekerGenesisTokens.mock.calls[0]!;
    expect(owner).toBe(WALLET);
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  });
});

describe("identity statuses", () => {
  it("map the service's statuses, and count an unknown environment as test mode", async () => {
    const { identityFromRow } = await account();
    const at = "2026-12-12T09:00:00Z";
    const status = (s: string, environment: string | null = "live") => identityFromRow({ status: s, environment, updated_at: at });
    expect(status("Approved").status).toBe("approved");
    expect(status("Declined").status).toBe("declined");
    expect(status("In Review").status).toBe("in_review");
    for (const s of ["Not Started", "In Progress", "Awaiting User", "Resubmitted"]) expect(status(s).status).toBe("pending");
    for (const s of ["Abandoned", "Expired", "Kyc Expired", "Something New"]) expect(status(s).status).toBe("none");
    expect(status("Approved").testMode).toBe(false);
    expect(status("Approved", null).testMode).toBe(true);
    expect(status("Approved", "sandbox").testMode).toBe(true);
    vi.stubEnv("DIDIT_TEST_MODE", "1");
    expect(status("Approved").testMode).toBe(true);
  });
});
