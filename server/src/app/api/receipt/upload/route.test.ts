import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText, isoSeconds, sealText, type AttestationFields } from "@/lib/attestation";
import { settleLater } from "@/lib/later";
import { clientHashes, clientKey } from "@/lib/limits";
import { stagingPath } from "@/lib/receipt-store";
import { SAMPLE } from "@/lib/sample";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { FakeTables } from "@/test/fake-tables";
import { POST } from "./route";

// Made-up proof fields, wallets and files.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const ALICE = "Bx7Wd9F4h2Kq8zLmN3pR5tV6yA1cE2gH4jK6mP8qS9u";
const SECRET = "made-up-sponsor-secret";
const PHOTO = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("a receipt photo")]));
const PHOTO_HASH = createHash("sha256").update(PHOTO).digest("hex");
const BUCKET = "costsnap-receipts";

const fields: AttestationFields = {
  signer: WALLET,
  receiptHash: PHOTO_HASH,
  receipt: { amount: 1840, currency: "UAH", date: "2026-12-10", time: "21:14", timeZone: "Europe/Kyiv" },
  payment: {
    signature: "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU",
    payer: WALLET,
    amount: 44.37,
    symbol: "USDC",
    time: "2026-12-10T19:17:42Z",
  },
  rate: { fiat: 41.49, currency: "UAH", usd: 0.9998, granularity: "5m", at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  fx: { usdToFiat: 41.4983, at: "2026-12-10T19:15:00Z", source: "CoinGecko" },
  value: 1840.91,
  sample: false,
  issuedAt: "",
};

function sealed(over: Partial<AttestationFields> = {}, token?: string) {
  const message = attestationText({ ...fields, issuedAt: isoSeconds(Date.now()), ...over });
  return { message, token: token ?? sealText(message, SECRET) };
}

let device = 0;
function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/receipt/upload", {
      method: "POST",
      headers: { "content-type": "application/json", "x-costsnap-device": `device-${device}`, ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

let db: FakeTables;
let calls: FakeCall[];

beforeEach(() => {
  device++;
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  db = new FakeTables();
  calls = fakeSupabase(db.handle).calls;
});

afterEach(async () => {
  await settleLater();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const staged = (wallet = WALLET) => stagingPath(wallet, PHOTO_HASH);
const linkFor = (wallet = WALLET) => `https://project.supabase.example/storage/v1/object/upload/sign/${BUCKET}/${staged(wallet)}?token=made-up-upload-token`;
const audits = () => db.rows("costsnap_audit");

describe("POST /api/receipt/upload", () => {
  it("hands out a link to the wallet's staging path, then checks the upload and holds the file", async () => {
    const body = sealed();
    const first = await post(body);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual({ ok: true, stored: false, uploadUrl: linkFor() });
    // The link is counted in the database (per phone and network, never per wallet) and recorded for the clean-up.
    expect(db.rows("costsnap_limit_events")).toEqual([
      expect.objectContaining({ kind: "upload", device_hash: expect.stringMatching(/^[0-9a-f]{32}$/), wallet_hash: null }),
    ]);
    expect(db.rows("costsnap_staging")).toEqual([expect.objectContaining({ path: staged(), wallet: WALLET, sha256: PHOTO_HASH })]);

    // The phone PUTs the file to the link; the next call reads it back, stores it and holds it.
    db.putObject(BUCKET, staged(), PHOTO, "image/jpeg");
    const second = await post(body);
    expect(await second.json()).toEqual({ ok: true, stored: true });
    expect(db.objects.get(`${BUCKET}/${PHOTO_HASH}`)!.bytes).toEqual(PHOTO);
    // The staging object goes; its row stays, so the clean-up deletes anything PUT through the link later (E1).
    expect(db.objects.has(`${BUCKET}/${staged()}`)).toBe(false);
    expect(db.rows("costsnap_staging")).toEqual([expect.objectContaining({ path: staged() })]);
    expect(db.rows("costsnap_receipt_files")).toEqual([expect.objectContaining({ sha256: PHOTO_HASH, bytes: PHOTO.length, content_type: "image/jpeg", first_wallet: WALLET })]);
    // Held for the wallet the text names, unconfirmed until that wallet signs (E4).
    expect(db.rows("costsnap_receipt_holders")).toEqual([expect.objectContaining({ sha256: PHOTO_HASH, wallet: WALLET, confirmed: false })]);
    await settleLater();
    expect(audits()).toEqual([
      expect.objectContaining({
        kind: "upload",
        wallet: WALLET,
        receipt_sha256: PHOTO_HASH,
        data: { stored: true, bytes: PHOTO.length, contentType: "image/jpeg", walletProven: false },
      }),
    ]);
    // The check was counted before the upload was read.
    expect(db.rows("costsnap_limit_events")).toHaveLength(2);

    // Held: answered from the rows, nothing read and nothing counted.
    const before = calls.length;
    expect(await (await post(body)).json()).toEqual({ ok: true, stored: true });
    expect(calls.slice(before).map((c) => c.path).sort()).toEqual(["/rest/v1/costsnap_receipt_files", "/rest/v1/costsnap_receipt_holders"]);
    expect(db.rows("costsnap_limit_events")).toHaveLength(2);
  });

  it("answers a wallet that names another wallet's file with a link of its own, never with stored (S1)", async () => {
    db.put("costsnap_receipt_files", { sha256: PHOTO_HASH, bytes: PHOTO.length, content_type: "image/jpeg", first_wallet: ALICE, stored_at: "2026-12-01T10:00:00Z" })
      .put("costsnap_receipt_holders", { sha256: PHOTO_HASH, wallet: ALICE, verified_at: "2026-12-01T10:00:00Z" })
      .putObject(BUCKET, PHOTO_HASH, PHOTO, "image/jpeg");
    expect(await (await post(sealed())).json()).toEqual({ ok: true, stored: false, uploadUrl: linkFor() });
    // Nothing was read or written for the other wallet's file.
    expect(calls.some((c) => c.path.includes(`/authenticated/${BUCKET}/${PHOTO_HASH}`))).toBe(false);
    expect(db.rows("costsnap_receipt_holders")).toHaveLength(1);
  });

  it("deletes only the staging upload when it is not the receipt the text names, logs it, and hands out a new link", async () => {
    db.putObject(BUCKET, staged(), new Uint8Array(Buffer.from("something else")), "image/jpeg");
    const res = await post(sealed());
    expect(await res.json()).toEqual({ ok: true, stored: false, uploadUrl: linkFor() });
    expect(db.objects.has(`${BUCKET}/${staged()}`)).toBe(false);
    const deleted = calls.filter((c) => c.method === "DELETE" && c.path === `/storage/v1/object/${BUCKET}`).flatMap((c) => (c.json as { prefixes: string[] }).prefixes);
    expect(deleted).toEqual([staged()]);
    await settleLater();
    expect(audits()).toEqual([expect.objectContaining({ kind: "upload", data: { stored: false, rejected: "wrong_hash", removed: true, walletProven: false } })]);
  });

  it("needs no upload for the bundled sample file, nor without storage", async () => {
    expect(await (await post(sealed({ receiptHash: SAMPLE.receiptHash }))).json()).toEqual({ ok: true, stored: true });
    expect(calls).toHaveLength(0);
    vi.stubEnv("SUPABASE_URL", "");
    expect(await (await post(sealed())).json()).toEqual({ ok: true, stored: true });
    expect(calls).toHaveLength(0);
  });

  it("answers 503 when storage cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeSupabase(() => new Response("down", { status: 503 }));
    const res = await post(sealed());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: { kind: "network", message: "Receipt storage cannot be reached right now. Try again in a minute.", retryable: true },
    });
  });

  it("refuses a text this server did not seal, or prepared too long ago, before touching storage", async () => {
    const forged = await post(sealed({}, "x".repeat(43)));
    expect(forged.status).toBe(400);
    expect((await forged.json()).error.message).toMatch(/not prepared here/);
    const old = await post(sealed({ issuedAt: isoSeconds(Date.now() - 31 * 60_000) }));
    expect(old.status).toBe(400);
    expect((await old.json()).error.message).toMatch(/too long ago/);
    expect(calls).toHaveLength(0);
  });

  it("refuses other sites, other content types, big bodies and bodies it does not understand", async () => {
    const body = sealed();
    expect((await post(body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(JSON.stringify({ ...body, padding: "x".repeat(5_000) }))).status).toBe(413);
    expect((await post("{not json")).status).toBe(400);
    expect((await post({ message: body.message })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("is unavailable without the server's secret", async () => {
    vi.stubEnv("SOLANA_SPONSOR_SECRET", "");
    expect((await post(sealed())).status).toBe(503);
  });

  it("answers 60 calls per phone an hour", async () => {
    db.put("costsnap_receipt_files", { sha256: PHOTO_HASH, bytes: 1, content_type: "image/jpeg", first_wallet: WALLET, stored_at: "2026-12-13T10:00:00Z" })
      .put("costsnap_receipt_holders", { sha256: PHOTO_HASH, wallet: WALLET, verified_at: "2026-12-13T10:00:00Z" });
    const body = sealed();
    for (let i = 0; i < 60; i++) expect((await post(body)).status).toBe(200);
    const refused = await post(body);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatchObject({ kind: "limit", message: expect.stringMatching(/receipt uploads from this phone/) });
    // The sample is never counted.
    expect((await post(sealed({ receiptHash: SAMPLE.receiptHash }))).status).toBe(200);
  });

  it("never counts uploads per wallet: links others take for a wallet do not refuse its own (E4)", async () => {
    // Someone with a text prepared for WALLET asks for links from 70 phones and networks.
    const body = sealed();
    for (let i = 0; i < 70; i++) {
      expect((await post(body, { "x-costsnap-device": `eve-${i}`, "x-forwarded-for": `192.0.2.${i + 1}` })).status).toBe(200);
    }
    // The wallet's own phone still gets its link.
    const own = await post(body, { "x-costsnap-device": "own-phone", "x-forwarded-for": "198.51.100.1" });
    expect(await own.json()).toEqual({ ok: true, stored: false, uploadUrl: linkFor() });
    expect(db.rows("costsnap_limit_events").every((e) => e.wallet_hash === null)).toBe(true);
  });

  it("counts each check and link in the database before reading anything, per network across instances (E2)", async () => {
    const headers = { "x-costsnap-device": "e2-phone", "x-forwarded-for": "203.0.113.50" };
    // Other instances have taken this network's 120 an hour already.
    const { network } = clientHashes(clientKey(new Headers(headers)));
    const at = new Date().toISOString();
    for (let i = 0; i < 120; i++) db.put("costsnap_limit_events", { kind: "upload", device_hash: `other-${i}`, network_hash: network, wallet_hash: null, at });
    db.putObject(BUCKET, staged(), new Uint8Array(1024).fill(0x41), "image/jpeg");
    const refused = await post(sealed(), headers);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatchObject({ kind: "limit", message: expect.stringMatching(/receipt uploads from your network/) });
    // The upload was not read.
    expect(calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
    expect(db.objects.has(`${BUCKET}/${staged()}`)).toBe(true);
  });

  it("reads one upload in one request at a time: another call meanwhile reads nothing and gets a link (E2)", async () => {
    db.putObject(BUCKET, staged(), PHOTO, "image/jpeg");
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    calls = fakeSupabase(async (call) => {
      if (call.method === "GET" && call.path === `/storage/v1/object/authenticated/${BUCKET}/${staged()}`) {
        reads++;
        const answer = db.handle(call);
        await stalled;
        return answer;
      }
      return db.handle(call);
    }).calls;
    const body = sealed();
    const first = post(body, { "x-costsnap-device": "phone-a" });
    await vi.waitFor(() => expect(reads).toBe(1));
    const second = await post(body, { "x-costsnap-device": "phone-b" });
    expect(await second.json()).toEqual({ ok: true, stored: false, uploadUrl: linkFor() });
    release();
    expect(await (await first).json()).toEqual({ ok: true, stored: true });
    expect(reads).toBe(1);
    // The final copy was written once and never read back.
    expect(calls.filter((c) => c.method === "GET" && c.path === `/storage/v1/object/authenticated/${BUCKET}/${PHOTO_HASH}`)).toEqual([]);
    // Later calls are answered from the rows.
    expect(await (await post(body, { "x-costsnap-device": "phone-c" })).json()).toEqual({ ok: true, stored: true });
    expect(reads).toBe(1);
  });
});
