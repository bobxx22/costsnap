import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { OTHER_WALLET, WALLET, proofRowOf, signatureOf } from "@/test/proofs";
import {
  buildExport,
  csvCell,
  csvText,
  CSV_COLUMNS,
  EXPORTS_AT_ONCE,
  EXPORTS_BUCKET,
  exportFileName,
  exportLogged,
  MAX_EXPORT_FILE_BYTES,
  receiptPath,
  removeExpiredExports,
  removeOldExports,
  slug,
  startExport,
  storeExport,
  sweepExports,
  takeExport,
} from "./export";
import { SAMPLE } from "./sample";
import { supabaseConfig } from "./supabase";

// Wallets, proofs, merchants and files are made up.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 5]);
const PDF = new Uint8Array(Buffer.from("%PDF-1.7 made up receipt"));
const H1 = "1a".repeat(32);
const H2 = "2b".repeat(32);
const H3 = "3c".repeat(32);

/** UTF-8 text with its byte order mark kept. */
const utf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

beforeEach(() => {
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
  vi.stubEnv("SOLANA_SPONSOR_SECRET", "made-up-sponsor-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the CSV", () => {
  it("starts a cell a spreadsheet would run with ' and keeps plain negative numbers as numbers", () => {
    expect(csvCell("=HYPERLINK(\"https://example.invalid\")")).toBe("\"'=HYPERLINK(\"\"https://example.invalid\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell("-0.16")).toBe("-0.16");
    expect(csvCell("-12")).toBe("-12");
    expect(csvCell("Café, Lisboa")).toBe("\"Café, Lisboa\"");
    expect(csvCell("line\nbreak")).toBe("\"line\nbreak\"");
    expect(csvCell("plain")).toBe("plain");
  });

  it("is UTF-8 with a byte order mark, a header and CRLF lines", () => {
    const text = csvText([["a", "=b"]]);
    expect(text.startsWith("﻿proof,verify_url,written_at_utc,")).toBe(true);
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text.split("\r\n")).toHaveLength(3);
    expect(text).toContain("\r\na,'=b\r\n");
    expect(CSV_COLUMNS).toHaveLength(22);
  });
});

describe("names", () => {
  it("slug the merchant to plain ASCII", () => {
    expect(slug("Café Lisboa & Co.")).toBe("cafe-lisboa-co");
    expect(slug("../../etc/passwd")).toBe("etc-passwd");
    expect(slug("Київ")).toBe("receipt");
    expect(slug(null)).toBe("receipt");
    expect(slug("x".repeat(80))).toHaveLength(40);
  });

  it("name a receipt by its date, merchant and hash, with its type's extension", () => {
    expect(receiptPath("2026-12-12", "Café Lisboa", H1, "image/jpeg")).toBe("receipts/2026-12-12_cafe-lisboa_1a1a1a1a.jpg");
    expect(receiptPath("not a date", null, H2, "application/pdf")).toBe("receipts/undated_receipt_2b2b2b2b.pdf");
    expect(receiptPath("2026-12-12", "x", H3, "text/plain")).toMatch(/\.txt$/);
    expect(exportFileName(WALLET, new Date("2026-12-14T08:00:00Z"))).toBe("costsnap-proofs-7xKX-2026-12-14.zip");
  });
});

describe("the archive", () => {
  function project() {
    const db = new FakeTables()
      .put(
        "costsnap_proofs",
        proofRowOf(signatureOf(1), { receiptHash: H1, merchant: "=cmd|' /C calc'!A0", writtenAt: "2026-12-12T10:06:00+00:00" }),
        proofRowOf(signatureOf(2), { receiptHash: H2, merchant: "Café Lisboa", writtenAt: "2026-12-13T10:06:00+00:00" }),
        proofRowOf(signatureOf(3), { receiptHash: H3, merchant: null, writtenAt: "2026-12-11T10:06:00+00:00" }),
        proofRowOf(signatureOf(4), { sample: true, writtenAt: "2026-12-10T10:06:00+00:00" }),
        proofRowOf(signatureOf(5), { signer: OTHER_WALLET, receiptHash: H1 }),
      )
      .put(
        "costsnap_receipt_files",
        { sha256: H1, bytes: JPEG.length, content_type: "image/jpeg", first_wallet: WALLET, stored_at: "2026-12-12T10:04:00Z" },
        { sha256: H2, bytes: PDF.length, content_type: "application/pdf", first_wallet: WALLET, stored_at: "2026-12-13T10:04:00Z" },
      )
      .put(
        "costsnap_receipt_holders",
        { sha256: H1, wallet: WALLET, verified_at: "2026-12-12T10:04:00Z", confirmed: true },
        { sha256: H2, wallet: WALLET, verified_at: "2026-12-13T10:04:00Z", confirmed: true },
      )
      .putObject("costsnap-receipts", H1, JPEG, "image/jpeg")
      .putObject("costsnap-receipts", H2, PDF, "application/pdf");
    fakeSupabase(db.handle);
    return db;
  }

  it("holds the wallet's proofs newest first, their files, the table, the JSON and a README", async () => {
    project();
    const built = await buildExport(supabaseConfig()!, WALLET, new Date("2026-12-14T08:00:00Z"));
    expect(built).toMatchObject({ count: 4, files: 2, leftOut: 0, truncated: false });
    const files = unzipSync(built.zip);
    expect(Object.keys(files).sort()).toEqual([
      "README.txt",
      "proofs.csv",
      "proofs.json",
      "receipts/2026-12-12_cafe-lisboa_2b2b2b2b.pdf",
      "receipts/2026-12-12_cmd-c-calc-a0_1a1a1a1a.jpg",
    ]);
    expect(files["receipts/2026-12-12_cmd-c-calc-a0_1a1a1a1a.jpg"]).toEqual(JPEG);
    expect(files["receipts/2026-12-12_cafe-lisboa_2b2b2b2b.pdf"]).toEqual(PDF);

    // UTF-8 with its byte order mark (which a decoder hides by default).
    expect([...files["proofs.csv"]!.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = utf8(files["proofs.csv"]!);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe(CSV_COLUMNS.join(","));
    expect(lines.slice(1).map((l) => l.split(",")[0])).toEqual([signatureOf(2), signatureOf(1), signatureOf(3), signatureOf(4)]);
    expect(lines[1]).toBe(
      [
        signatureOf(2),
        `https://proofs.example/p/${signatureOf(2)}`,
        "2026-12-13T10:06:00Z",
        "no",
        "Café Lisboa",
        "2026-12-12",
        "10:00",
        "Europe/Lisbon",
        "12.40",
        "EUR",
        "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
        "USDC",
        "13.3",
        "2026-12-12T10:02:07Z",
        "0.92",
        "0.9999",
        "5m",
        "2026-12-12T10:00:00Z",
        "12.24",
        "0.16",
        H2,
        "receipts/2026-12-12_cafe-lisboa_2b2b2b2b.pdf",
      ].join(","),
    );
    // The merchant that looks like a formula is text, the sample is marked and a proof without a held file has no file.
    expect(lines[2]).toContain(",'=cmd|' /C calc'!A0,");
    expect(lines[3]!.endsWith(`,${H3},`)).toBe(true);
    expect(lines[4]).toContain(",yes,");
    expect(lines[4]!.endsWith(`,${SAMPLE.receiptHash},`)).toBe(true);

    const proofs = JSON.parse(strFromU8(files["proofs.json"]!)) as Array<Record<string, unknown>>;
    expect(proofs).toHaveLength(4);
    expect(proofs[0]).toMatchObject({
      id: signatureOf(2),
      signer: WALLET,
      fileStored: true,
      file: "receipts/2026-12-12_cafe-lisboa_2b2b2b2b.pdf",
      text: expect.stringMatching(/^CostSnap proof v1\n/),
      valuation: { receipt: { merchant: "Café Lisboa" } },
    });
    expect(proofs[2]).toMatchObject({ fileStored: false, file: null });

    const readme = strFromU8(files["README.txt"]!);
    expect(readme).toContain("One archive takes at most 60 MiB of receipt files");
    expect(readme).toContain(`Wallet: ${WALLET}`);
    expect(readme).toContain("Proofs: 4");
    expect(readme).toContain("Drop the proof's receipt file on that page");
    expect(readme).toContain("https://proofs.example/sample-receipt.png");
  });

  it("leaves files out past 60 MiB and says so", async () => {
    expect(MAX_EXPORT_FILE_BYTES).toBe(60 * 1024 * 1024);
    const db = project();
    db.rows("costsnap_receipt_files")[0]!.bytes = MAX_EXPORT_FILE_BYTES + 1;
    const built = await buildExport(supabaseConfig()!, WALLET);
    expect(built).toMatchObject({ count: 4, files: 1, leftOut: 1 });
    const files = unzipSync(built.zip);
    expect(Object.keys(files).filter((f) => f.startsWith("receipts/"))).toEqual(["receipts/2026-12-12_cafe-lisboa_2b2b2b2b.pdf"]);
    expect(strFromU8(files["README.txt"]!)).toMatch(/1 receipt file is not in this archive, to keep it within 60 MiB of files/);
  });

  it("carries only files the wallet uploaded itself, never one its proof merely names (S1)", async () => {
    project();
    // OTHER_WALLET's proof names H1, which WALLET holds: OTHER_WALLET's archive lists it without the file.
    const built = await buildExport(supabaseConfig()!, OTHER_WALLET);
    expect(built).toMatchObject({ count: 1, files: 0, leftOut: 0 });
    const files = unzipSync(built.zip);
    expect(Object.keys(files).some((f) => f.startsWith("receipts/"))).toBe(false);
    expect(Buffer.from(built.zip).includes(Buffer.from(JPEG))).toBe(false);
    expect(JSON.parse(strFromU8(files["proofs.json"]!))[0]).toMatchObject({ fileStored: false, file: null });
  });

  it("leaves out a file uploaded for the wallet that the wallet has not confirmed with its signature (E4)", async () => {
    const db = project();
    db.rows("costsnap_receipt_holders").find((r) => r.sha256 === H2)!.confirmed = false;
    const built = await buildExport(supabaseConfig()!, WALLET);
    expect(built).toMatchObject({ count: 4, files: 1, leftOut: 0 });
    expect(Buffer.from(built.zip).includes(Buffer.from(PDF))).toBe(false);
    const json = JSON.parse(strFromU8(unzipSync(built.zip)["proofs.json"]!)) as Array<{ receiptHash: string; fileStored: boolean }>;
    expect(json.find((p) => p.receiptHash === H2)).toMatchObject({ fileStored: false });
    // The sample's file is public, not kept: never marked as held (R4).
    expect(json.find((p) => p.receiptHash === SAMPLE.receiptHash)).toMatchObject({ fileStored: false });
  });

  it("builds an archive for a wallet without proofs", async () => {
    project();
    const built = await buildExport(supabaseConfig()!, "So11111111111111111111111111111111111111112");
    expect(built).toMatchObject({ count: 0, files: 0 });
    const files = unzipSync(built.zip);
    expect(utf8(files["proofs.csv"]!)).toBe(`﻿${CSV_COLUMNS.join(",")}\r\n`);
    expect(strFromU8(files["proofs.json"]!).trim()).toBe("[]");
  });
});

describe("10 exports a day", () => {
  it("counts the wallet's export log rows of the last 24 hours, and its own exports while they are not logged yet", async () => {
    const db = new FakeTables();
    const { calls } = fakeSupabase(db.handle);
    const cfg = supabaseConfig()!;
    const now = Date.now();
    for (let i = 0; i < 8; i++) db.put("costsnap_audit", { kind: "export", wallet: WALLET, at: new Date(now - i * 3_600_000).toISOString() });
    db.put("costsnap_audit", { kind: "export", wallet: WALLET, at: new Date(now - 25 * 3_600_000).toISOString() });
    db.put("costsnap_audit", { kind: "export", wallet: OTHER_WALLET, at: new Date(now).toISOString() });
    db.put("costsnap_audit", { kind: "attest", wallet: WALLET, at: new Date(now).toISOString() });
    expect(await takeExport(cfg, WALLET, now)).toBe(true);
    // The first export's log row is written: 9 rows.
    db.put("costsnap_audit", { kind: "export", wallet: WALLET, at: new Date(now).toISOString() });
    exportLogged(WALLET);
    expect(await takeExport(cfg, WALLET, now)).toBe(true);
    // The second one's is not written yet, but this instance counted it.
    expect(await takeExport(cfg, WALLET, now)).toBe(false);
    const count = calls.find((c) => c.method === "GET")!;
    expect(count.headers.get("prefer")).toBe("count=exact");
    expect(Object.fromEntries(count.url.searchParams)).toMatchObject({ kind: "eq.export", wallet: `eq.${WALLET}`, at: `gte.${new Date(now - 86_400_000).toISOString()}` });
  });

  it("lets only one of two exports at once take the last place", async () => {
    const db = new FakeTables();
    fakeSupabase(db.handle);
    const wallet = "Two1111111111111111111111111111111111111111";
    const now = Date.now();
    for (let i = 0; i < 9; i++) db.put("costsnap_audit", { kind: "export", wallet, at: new Date(now - i * 60_000).toISOString() });
    const results = await Promise.all([takeExport(supabaseConfig()!, wallet, now), takeExport(supabaseConfig()!, wallet, now)]);
    expect(results.sort()).toEqual([false, true]);
  });

  it("counts in memory when the log cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = new FakeTables();
    db.down.add("costsnap_audit");
    // Refused at once (a 503 would be tried twice, slowly).
    db.downStatus = 400;
    fakeSupabase(db.handle);
    const wallet = "So11111111111111111111111111111111111111112";
    const now = Date.now();
    for (let i = 0; i < 10; i++) expect(await takeExport(supabaseConfig()!, wallet, now)).toBe(true);
    expect(await takeExport(supabaseConfig()!, wallet, now)).toBe(false);
    expect(await takeExport(supabaseConfig()!, wallet, now + 86_400_001)).toBe(true);
  });
});

describe("one export at a time", () => {
  it("lets a wallet build one export at a time, and an instance two", () => {
    const releaseA = startExport("WalletA111111111111111111111111111111111111")!;
    expect(releaseA).toBeTypeOf("function");
    expect(startExport("WalletA111111111111111111111111111111111111")).toBeNull();
    const releaseB = startExport("WalletB111111111111111111111111111111111111")!;
    expect(EXPORTS_AT_ONCE).toBe(2);
    expect(startExport("WalletC111111111111111111111111111111111111")).toBeNull();
    releaseA();
    // A second release changes nothing.
    releaseA();
    const releaseC = startExport("WalletC111111111111111111111111111111111111")!;
    expect(releaseC).toBeTypeOf("function");
    expect(startExport("WalletD111111111111111111111111111111111111")).toBeNull();
    releaseB();
    releaseC();
    expect(startExport("WalletA111111111111111111111111111111111111")).toBeTypeOf("function");
  });
});

describe("stored exports", () => {
  it("are stored under the wallet with a link valid an hour that downloads under the file name", async () => {
    const db = new FakeTables();
    const { calls } = fakeSupabase(db.handle);
    const at = new Date("2026-12-14T08:00:00.123Z");
    const stored = await storeExport(supabaseConfig()!, WALLET, new Uint8Array([0x50, 0x4b, 5, 6]), at);
    expect(stored.path).toMatch(new RegExp(`^${WALLET}/20261214T080000Z-[0-9a-f]{12}\\.zip$`));
    expect(db.objects.get(`${EXPORTS_BUCKET}/${stored.path}`)).toMatchObject({ type: "application/zip" });
    expect(stored.url).toBe(
      `https://project.supabase.example/storage/v1/object/sign/${EXPORTS_BUCKET}/${stored.path}?token=made-up-token&download=costsnap-proofs-7xKX-2026-12-14.zip`,
    );
    expect(stored.expiresAt).toBe("2026-12-14T09:00:00.123Z");
    expect(calls.find((c) => c.path.startsWith("/storage/v1/object/sign/"))!.json).toEqual({ expiresIn: 3600 });
  });

  it("older than an hour are deleted: the wallet's own each time, everyone's at most every 10 minutes", async () => {
    const db = new FakeTables();
    fakeSupabase(db.handle);
    const now = Date.now();
    const old = new Date(now - 61 * 60_000).toISOString();
    const fresh = new Date(now - 5 * 60_000).toISOString();
    db.putObject(EXPORTS_BUCKET, `${WALLET}/a.zip`, new Uint8Array([1]), "application/zip", old)
      .putObject(EXPORTS_BUCKET, `${WALLET}/b.zip`, new Uint8Array([1]), "application/zip", fresh)
      .putObject(EXPORTS_BUCKET, `${OTHER_WALLET}/c.zip`, new Uint8Array([1]), "application/zip", old)
      .putObject(EXPORTS_BUCKET, `${OTHER_WALLET}/d.zip`, new Uint8Array([1]), "application/zip", fresh);
    expect(await removeOldExports(supabaseConfig()!, WALLET, now)).toBe(1);
    expect([...db.objects.keys()].sort()).toEqual([`${EXPORTS_BUCKET}/${OTHER_WALLET}/c.zip`, `${EXPORTS_BUCKET}/${OTHER_WALLET}/d.zip`, `${EXPORTS_BUCKET}/${WALLET}/b.zip`].sort());
    expect(await sweepExports(supabaseConfig()!, now)).toBe(1);
    expect([...db.objects.keys()].sort()).toEqual([`${EXPORTS_BUCKET}/${OTHER_WALLET}/d.zip`, `${EXPORTS_BUCKET}/${WALLET}/b.zip`].sort());
    db.putObject(EXPORTS_BUCKET, `${OTHER_WALLET}/e.zip`, new Uint8Array([1]), "application/zip", old);
    expect(await sweepExports(supabaseConfig()!, now + 60_000)).toBe(0);
    expect(await sweepExports(supabaseConfig()!, now + 11 * 60_000)).toBe(1);
  });

  it("older than an hour are deleted in every wallet's folder by the daily clean-up", async () => {
    const db = new FakeTables();
    fakeSupabase(db.handle);
    const now = Date.now();
    const old = new Date(now - 61 * 60_000).toISOString();
    const wallets = Array.from({ length: 150 }, (_, i) => `Exp${String(i).padStart(3, "0").replace(/0/g, "z")}${"1".repeat(37)}`);
    for (const wallet of wallets) db.putObject(EXPORTS_BUCKET, `${wallet}/old.zip`, new Uint8Array([1]), "application/zip", old);
    db.putObject(EXPORTS_BUCKET, `${WALLET}/fresh.zip`, new Uint8Array([1]), "application/zip", new Date(now).toISOString());
    expect(await removeExpiredExports(supabaseConfig()!, now)).toBe(150);
    expect([...db.objects.keys()]).toEqual([`${EXPORTS_BUCKET}/${WALLET}/fresh.zip`]);
  });

  it("starts no folder once the clean-up's deadline has passed, so the rest waits for the next run (E5)", async () => {
    const db = new FakeTables();
    const now = Date.now();
    const old = new Date(now - 61 * 60_000).toISOString();
    const base58 = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const wallets = Array.from({ length: 10 }, (_, i) => `Exp${"1".repeat(39)}${base58[i]}`);
    for (const wallet of wallets) db.putObject(EXPORTS_BUCKET, `${wallet}/old.zip`, new Uint8Array([1]), "application/zip", old);
    // Each storage call takes a made-up 50 ms of the run's time.
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    fakeSupabase((call) => {
      clock += 50;
      return db.handle(call);
    });
    // The list of folders, then a list and a delete per folder: past the deadline after two folders.
    expect(await removeExpiredExports(supabaseConfig()!, now, { deadline: 1_000_000 + 240 })).toBe(2);
    expect([...db.objects.keys()].filter((k) => k.endsWith("/old.zip"))).toHaveLength(8);
  });
});
