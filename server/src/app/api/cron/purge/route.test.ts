import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RECEIPTS_BUCKET } from "@/lib/receipt-store";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { GET } from "./route";

// The secret, wallet and file are made up.
const SECRET = "made-up-cron-secret-for-tests";
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const HASH = createHash("sha256").update("a file nobody signed").digest("hex");

function run(authorization?: string) {
  return GET(new Request("http://localhost/api/cron/purge", { headers: authorization === undefined ? {} : { authorization } }));
}

let db: FakeTables;
let calls: FakeCall[];

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  db = new FakeTables();
  calls = fakeSupabase(db.handle).calls;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/cron/purge", () => {
  it("runs only with Authorization: Bearer <CRON_SECRET>, and never without a secret set", async () => {
    for (const header of [undefined, "", `Bearer ${SECRET}x`, SECRET, `bearer ${SECRET}`, "Bearer "]) {
      const res = await run(header);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    vi.stubEnv("CRON_SECRET", "");
    expect((await run("Bearer ")).status).toBe(401);
    expect((await run("Bearer undefined")).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("deletes what is due and answers and logs counts only", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    db.put("costsnap_receipt_files", { sha256: HASH, bytes: 4, content_type: "image/jpeg", first_wallet: WALLET, stored_at: old })
      .put("costsnap_receipt_holders", { sha256: HASH, wallet: WALLET, verified_at: old })
      .putObject(RECEIPTS_BUCKET, HASH, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg");
    const res = await run(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { ok: boolean; counts: Record<string, number> };
    expect(body).toMatchObject({ ok: true, failed: [], skipped: [] });
    expect(body.counts).toEqual({ events: 0, part2: 0, staging: 0, oldProofs: 0, oldHolders: 0, unusedHolders: 1, unusedFiles: 1, unchecked: 0, exports: 0 });
    expect(db.rows("costsnap_receipt_files")).toEqual([]);
    expect(db.objects.size).toBe(0);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      expect.stringMatching(/^Purge: events 0, part2 0, staging 0, oldProofs 0, oldHolders 0, unusedHolders 1, unusedFiles 1, unchecked 0, exports 0 in \d+\.\d s$/),
    ]);
    for (const line of lines) expect(line).not.toMatch(new RegExp(`${HASH}|${WALLET}`));
  });

  it("answers 500 when a step failed, after running the others", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.down.add("costsnap_staging");
    db.downStatus = 400;
    const res = await run(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, failed: ["staging"], counts: { events: 0, unusedFiles: 0 } });
  });

  it("has nothing to delete without storage", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("SUPABASE_URL", "");
    const res = await run(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, counts: {}, failed: [], skipped: [] });
    expect(calls).toHaveLength(0);
  });
});
