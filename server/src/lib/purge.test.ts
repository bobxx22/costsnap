import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { proofRowOf, signatureOf } from "@/test/proofs";
import { EXPORTS_BUCKET } from "./export";
import { cronAuthorized, runPurge, STAGING_TTL_MS, UNUSED_FILE_TTL_MS } from "./purge";
import { ensureReceipt, RECEIPTS_BUCKET, stagingLink, stagingPath } from "./receipt-store";
import { SAMPLE } from "./sample";
import { supabaseConfig } from "./supabase";

// Wallets, hashes, proofs and files are made up.
const ALICE = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const BOB = "Bx7Wd9F4h2Kq8zLmN3pR5tV6yA1cE2gH4jK6mP8qS9u";
const hashOf = (name: string) => createHash("sha256").update(name).digest("hex");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const now = Date.now();
const ago = (ms: number) => new Date(now - ms).toISOString();
const yearsAgo = (years: number) => {
  const at = new Date(now);
  at.setUTCFullYear(at.getUTCFullYear() - years);
  return at.toISOString();
};

function project() {
  const db = new FakeTables();
  const { calls } = fakeSupabase(db.handle);
  return { db, calls, cfg: supabaseConfig()! };
}

/** A stored file (row and object) checked `storedAgo` ago, and holder rows for the given wallets. */
function file(db: FakeTables, hash: string, storedAt: string, holders: Array<[string, string]> = []) {
  db.put("costsnap_receipt_files", { sha256: hash, bytes: BYTES.length, content_type: "image/jpeg", first_wallet: holders[0]?.[0] ?? ALICE, stored_at: storedAt });
  db.putObject(RECEIPTS_BUCKET, hash, BYTES, "image/jpeg");
  for (const [wallet, verifiedAt] of holders) db.put("costsnap_receipt_holders", { sha256: hash, wallet, verified_at: verifiedAt });
}

const objectNames = (db: FakeTables, bucket: string) =>
  [...db.objects.keys()].filter((k) => k.startsWith(`${bucket}/`)).map((k) => k.slice(bucket.length + 1)).sort();
const deletedPaths = (calls: FakeCall[], bucket: string) =>
  calls.filter((c) => c.method === "DELETE" && c.path === `/storage/v1/object/${bucket}`).flatMap((c) => (c.json as { prefixes: string[] }).prefixes);

describe("the clean-up's secret", () => {
  it("lets only the exact bearer token through, and nothing without a secret", () => {
    expect(cronAuthorized("Bearer made-up-cron-secret", "made-up-cron-secret")).toBe(true);
    expect(cronAuthorized("Bearer made-up-cron-secreT", "made-up-cron-secret")).toBe(false);
    expect(cronAuthorized("made-up-cron-secret", "made-up-cron-secret")).toBe(false);
    expect(cronAuthorized("Bearer made-up-cron-secret ", "made-up-cron-secret")).toBe(false);
    expect(cronAuthorized(null, "made-up-cron-secret")).toBe(false);
    expect(cronAuthorized("Bearer ", undefined)).toBe(false);
    expect(cronAuthorized("Bearer undefined", undefined)).toBe(false);
  });
});

describe("the daily clean-up", () => {
  it("deletes uploads three hours after their link: the staging objects and rows only (S7)", async () => {
    const { db, calls, cfg } = project();
    const old = stagingPath(ALICE, hashOf("old upload"));
    const fresh = stagingPath(BOB, hashOf("fresh upload"));
    db.put("costsnap_staging", { path: old, wallet: ALICE, sha256: hashOf("old upload"), created_at: ago(STAGING_TTL_MS + HOUR) });
    db.put("costsnap_staging", { path: fresh, wallet: BOB, sha256: hashOf("fresh upload"), created_at: ago(HOUR) });
    db.putObject(RECEIPTS_BUCKET, old, BYTES, "image/jpeg").putObject(RECEIPTS_BUCKET, fresh, BYTES, "image/jpeg");
    // A checked file under its final path, recent: not the staging step's business.
    file(db, hashOf("kept"), ago(HOUR), [[ALICE, ago(HOUR)]]);

    const report = await runPurge(cfg, now);
    expect(report).toMatchObject({ ok: true, failed: [], skipped: [] });
    expect(report.counts.staging).toBe(1);
    expect(db.rows("costsnap_staging").map((r) => r.path)).toEqual([fresh]);
    expect(objectNames(db, RECEIPTS_BUCKET)).toEqual([fresh, hashOf("kept")].sort());
    expect(deletedPaths(calls, RECEIPTS_BUCKET)).toEqual([old]);
  });

  it("deletes files never tied to a proof after 7 days, and keeps every file a proof names (S5)", async () => {
    const { db, calls, cfg } = project();
    const old = ago(UNUSED_FILE_TTL_MS + DAY);
    const recent = ago(2 * DAY);
    const H = {
      unused: hashOf("unused"),
      proven: hashOf("proven"),
      logged: hashOf("logged"),
      recent: hashOf("recent"),
      shared: hashOf("shared"),
      nobody: hashOf("nobody"),
    };
    file(db, H.unused, old, [[ALICE, old]]);
    file(db, H.proven, old, [[ALICE, old], [BOB, old]]);
    db.put("costsnap_proofs", proofRowOf(signatureOf(1), { signer: ALICE, receiptHash: H.proven }));
    // A proof whose filing failed still counts through its attest event.
    file(db, H.logged, old, [[ALICE, old]]);
    db.put("costsnap_audit", { id: 1, kind: "attest", wallet: ALICE, receipt_sha256: H.logged, at: old, data: {} });
    file(db, H.recent, recent, [[ALICE, recent]]);
    // An old holder goes, but the file stays while a newer holder has its 7 days.
    file(db, H.shared, old, [[ALICE, old], [BOB, recent]]);
    // A stored file nobody holds any more.
    file(db, H.nobody, old);

    const report = await runPurge(cfg, now);
    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({ unusedHolders: 2, unusedFiles: 2 });
    expect(db.rows("costsnap_receipt_files").map((r) => r.sha256).sort()).toEqual([H.proven, H.logged, H.recent, H.shared].sort());
    expect(objectNames(db, RECEIPTS_BUCKET)).toEqual([H.proven, H.logged, H.recent, H.shared].sort());
    expect(db.rows("costsnap_receipt_holders").map((r) => `${r.sha256 === H.shared ? "shared" : r.sha256 === H.proven ? "proven" : r.sha256 === H.logged ? "logged" : "recent"}:${r.wallet === ALICE ? "alice" : "bob"}`).sort()).toEqual(
      ["logged:alice", "proven:alice", "proven:bob", "recent:alice", "shared:bob"].sort(),
    );
    // Only final paths of files nobody needs were deleted.
    expect(deletedPaths(calls, RECEIPTS_BUCKET).sort()).toEqual([H.unused, H.nobody].sort());
  });

  it("does not miss a file a proof names when one lookup would answer more rows than it may", async () => {
    const { db, cfg } = project();
    const old = ago(UNUSED_FILE_TTL_MS + DAY);
    const busy = hashOf("busy");
    const quiet = hashOf("quiet");
    file(db, busy, old);
    file(db, quiet, old);
    for (let i = 0; i < 250; i++) db.put("costsnap_audit", { id: 100 + i, kind: "attest", wallet: ALICE, receipt_sha256: busy, at: old, data: {} });
    db.put("costsnap_audit", { id: 999, kind: "attest", wallet: BOB, receipt_sha256: quiet, at: old, data: {} });
    expect((await runPurge(cfg, now)).counts.unusedFiles).toBe(0);
    expect(db.rows("costsnap_receipt_files")).toHaveLength(2);
  });

  it("deletes proofs and holders after five years, then their files, but keeps a file a newer proof needs (S5)", async () => {
    const { db, cfg } = project();
    const gone = hashOf("five years ago");
    const needed = hashOf("still needed");
    file(db, gone, yearsAgo(6), [[ALICE, yearsAgo(6)]]);
    db.put("costsnap_proofs", proofRowOf(signatureOf(1), { signer: ALICE, receiptHash: gone, writtenAt: yearsAgo(6) }));
    file(db, needed, yearsAgo(6), [[ALICE, yearsAgo(6)]]);
    db.put("costsnap_proofs", proofRowOf(signatureOf(2), { signer: ALICE, receiptHash: needed, writtenAt: yearsAgo(6) }));
    db.put("costsnap_proofs", proofRowOf(signatureOf(3), { signer: ALICE, receiptHash: needed, writtenAt: yearsAgo(1) }));
    db.put("costsnap_proofs", proofRowOf(signatureOf(4), { signer: BOB, receiptHash: hashOf("young"), writtenAt: yearsAgo(4) }));

    const report = await runPurge(cfg, now);
    expect(report.counts).toMatchObject({ oldProofs: 2, oldHolders: 1, unusedFiles: 1 });
    expect(db.rows("costsnap_proofs").map((r) => r.signature).sort()).toEqual([signatureOf(3), signatureOf(4)].sort());
    expect(db.rows("costsnap_receipt_holders")).toEqual([expect.objectContaining({ sha256: needed, wallet: ALICE })]);
    expect(db.rows("costsnap_receipt_files").map((r) => r.sha256)).toEqual([needed]);
    expect(objectNames(db, RECEIPTS_BUCKET)).toEqual([needed]);
  });

  it("runs the database's own purges and deletes exports older than an hour", async () => {
    const { db, calls, cfg } = project();
    db.put("costsnap_limit_events", { kind: "match", at: ago(31 * DAY) }, { kind: "match", at: ago(DAY) });
    db.put("costsnap_telegram_codes", { code: "old", wallet: ALICE, created_at: ago(2 * DAY), expires_at: ago(2 * DAY) });
    db.putObject(EXPORTS_BUCKET, `${ALICE}/old.zip`, BYTES, "application/zip", ago(2 * HOUR));
    db.putObject(EXPORTS_BUCKET, `${ALICE}/new.zip`, BYTES, "application/zip", ago(10 * 60_000));
    const report = await runPurge(cfg, now);
    expect(report.counts).toMatchObject({ events: 1, part2: 1, exports: 1 });
    expect(calls.filter((c) => c.path.startsWith("/rest/v1/rpc/")).map((c) => c.path)).toEqual([
      "/rest/v1/rpc/costsnap_purge_old_events",
      "/rest/v1/rpc/costsnap_purge_part2",
    ]);
    expect(objectNames(db, EXPORTS_BUCKET)).toEqual([`${ALICE}/new.zip`]);
  });

  it("goes on with the other steps when one fails, and starts none past its deadline", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db, cfg } = project();
    db.down.add("costsnap_staging");
    db.downStatus = 400;
    file(db, hashOf("unused"), ago(UNUSED_FILE_TTL_MS + DAY));
    const report = await runPurge(cfg, now);
    expect(report).toMatchObject({ ok: false, failed: ["staging"], skipped: [] });
    expect(report.counts.unusedFiles).toBe(1);
    expect(warn).toHaveBeenCalledWith("Purge: staging failed (project.supabase.example: HTTP 400)");

    const late = await runPurge(cfg, now, { deadline: Date.now() - 1 });
    expect(late).toMatchObject({
      ok: false,
      failed: [],
      skipped: ["events", "part2", "staging", "retention", "unused", "unchecked", "exports"],
      counts: {},
    });
  });

  it("deletes whatever was PUT through a link after its upload was checked, three hours after the latest link (E1)", async () => {
    const { db, cfg } = project();
    const good = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("a checked receipt")]);
    const hash = createHash("sha256").update(good).digest("hex");
    const path = stagingPath(ALICE, hash);
    await stagingLink(cfg, hash, ALICE);
    db.putObject(RECEIPTS_BUCKET, path, good, "image/jpeg");
    expect(await ensureReceipt(cfg, hash, ALICE)).toMatchObject({ stored: true, via: "verified" });
    // The link works two hours and may be used again: 25 MiB of anything lands on the staging path.
    db.putObject(RECEIPTS_BUCKET, path, new Uint8Array(1024).fill(0x41), "image/jpeg");
    // Within three hours of the link it stays (the link may still be in use)...
    expect((await runPurge(cfg, Date.now() + 2 * HOUR)).counts.staging).toBe(0);
    expect(db.objects.has(`${RECEIPTS_BUCKET}/${path}`)).toBe(true);
    // ...then the object and its row go.
    const report = await runPurge(cfg, Date.now() + STAGING_TTL_MS + 60_000);
    expect(report).toMatchObject({ failed: [], counts: { staging: 1 } });
    expect(db.objects.has(`${RECEIPTS_BUCKET}/${path}`)).toBe(false);
    expect(db.rows("costsnap_staging")).toEqual([]);
    // The checked file itself is the unused step's business (7 days), not the staging step's.
    expect(db.objects.has(`${RECEIPTS_BUCKET}/${hash}`)).toBe(true);
  });

  it("keeps the file of a proof that was sent but never filed: attest_sent, or attest_failed while unconfirmed (E3)", async () => {
    const { db, cfg } = project();
    const old = ago(UNUSED_FILE_TTL_MS + DAY);
    const H = { sent: hashOf("sent"), unconfirmed: hashOf("unconfirmed"), refused: hashOf("refused") };
    for (const hash of Object.values(H)) file(db, hash, old, [[ALICE, old]]);
    db.put(
      "costsnap_audit",
      { id: 1, kind: "attest_sent", wallet: ALICE, receipt_sha256: H.sent, proof_signature: signatureOf(1), at: old, data: {} },
      { id: 2, kind: "attest_failed", wallet: ALICE, receipt_sha256: H.unconfirmed, at: old, data: { reason: "unconfirmed" } },
      // A proof Solana refused never landed: it names nothing.
      { id: 3, kind: "attest_failed", wallet: ALICE, receipt_sha256: H.refused, at: old, data: { reason: "refused" } },
    );
    const report = await runPurge(cfg, now);
    expect(report.counts).toMatchObject({ unusedHolders: 1, unusedFiles: 1 });
    expect(objectNames(db, RECEIPTS_BUCKET)).toEqual([H.sent, H.unconfirmed].sort());
    expect(db.rows("costsnap_receipt_holders").map((r) => r.sha256).sort()).toEqual([H.sent, H.unconfirmed].sort());
  });

  it("deletes objects under a final path that no file row names, three hours after they were written (E6)", async () => {
    const { db, cfg } = project();
    const H = { legacy: hashOf("legacy upload"), filed: hashOf("filed"), fresh: hashOf("fresh") };
    // Written through a link from before staging paths, and never checked.
    db.putObject(RECEIPTS_BUCKET, H.legacy, BYTES, "image/jpeg", ago(5 * HOUR));
    // A checked file, with its row.
    db.put("costsnap_receipt_files", { sha256: H.filed, bytes: BYTES.length, content_type: "image/jpeg", first_wallet: ALICE, stored_at: ago(HOUR) });
    db.put("costsnap_receipt_holders", { sha256: H.filed, wallet: ALICE, verified_at: ago(HOUR) });
    db.putObject(RECEIPTS_BUCKET, H.filed, BYTES, "image/jpeg", ago(5 * HOUR));
    // A check stores the object before its row: a young object is left alone.
    db.putObject(RECEIPTS_BUCKET, H.fresh, BYTES, "image/jpeg", ago(HOUR));
    // Neither staging uploads nor anything not named by a SHA-256 is this step's.
    db.putObject(RECEIPTS_BUCKET, stagingPath(BOB, H.legacy), BYTES, "image/jpeg", ago(5 * HOUR));
    db.putObject(RECEIPTS_BUCKET, "notes.txt", BYTES, "text/plain", ago(5 * HOUR));
    db.putObject(RECEIPTS_BUCKET, SAMPLE.receiptHash, BYTES, "image/png", ago(5 * HOUR));

    const report = await runPurge(cfg, now);
    expect(report).toMatchObject({ ok: true, counts: { unchecked: 1 } });
    expect(objectNames(db, RECEIPTS_BUCKET)).toEqual([H.filed, H.fresh, "notes.txt", SAMPLE.receiptHash, stagingPath(BOB, H.legacy)].sort());
    // Run again: nothing more goes.
    expect((await runPurge(cfg, now)).counts.unchecked).toBe(0);
  });

  it("runs the steps that delete receipt files before exports, and stops the exports step at the deadline (E5)", async () => {
    const db = new FakeTables();
    const unused = hashOf("unused");
    file(db, unused, ago(UNUSED_FILE_TTL_MS + DAY));
    // Many fresh export folders, each listing slow: more than the run has time for.
    const base58 = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    for (let i = 0; i < 40; i++) db.putObject(EXPORTS_BUCKET, `Exp${"1".repeat(39)}${base58[i]}/x.zip`, BYTES, "application/zip");
    const lists: string[] = [];
    fakeSupabase(async (call) => {
      if (call.path === `/storage/v1/object/list/${EXPORTS_BUCKET}`) {
        lists.push(String((call.json as { prefix: string }).prefix));
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      return db.handle(call);
    });
    const report = await runPurge(supabaseConfig()!, now, { deadline: Date.now() + 200 });
    // The file steps ran first and did their work...
    expect(report.counts).toMatchObject({ unusedFiles: 1 });
    expect(report.skipped).not.toContain("unused");
    expect(db.objects.has(`${RECEIPTS_BUCKET}/${unused}`)).toBe(false);
    // ...and the exports step never ran past the deadline through every folder (see export.test.ts for the stop).
    expect(report.failed).toEqual([]);
    expect(lists.length).toBeLessThan(41);
  });
});
