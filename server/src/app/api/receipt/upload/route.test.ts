import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attestationText, isoSeconds, sealText, type AttestationFields } from "@/lib/attestation";
import { settleLater } from "@/lib/later";
import { SAMPLE } from "@/lib/sample";
import { fakeSupabase, json, storageMissing, type FakeCall } from "@/test/fake-supabase";
import { POST } from "./route";

// Made-up proof fields, wallet and files.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SECRET = "made-up-sponsor-secret";
const PHOTO = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("a receipt photo")]));
const PHOTO_HASH = createHash("sha256").update(PHOTO).digest("hex");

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

/** Storage holding `objects` by name and the receipt_files rows in `rows`. */
function storage(objects: Record<string, Uint8Array>, rows = new Set<string>(), opts: { down?: boolean } = {}) {
  return fakeSupabase((call: FakeCall) => {
    if (opts.down) return new Response("down", { status: 503 });
    if (call.path === "/rest/v1/costsnap_receipt_files") {
      if (call.method === "GET") {
        const hash = call.url.searchParams.get("sha256")!.slice(3);
        return json(rows.has(hash) ? [{ sha256: hash, bytes: 1, content_type: "image/jpeg", first_wallet: WALLET, stored_at: "2026-12-13T10:00:00Z" }] : []);
      }
      rows.add((call.json as { sha256: string }).sha256);
      return new Response(null, { status: 201 });
    }
    if (call.path === "/rest/v1/costsnap_audit") return new Response(null, { status: 201 });
    const name = call.path.split("/").pop()!;
    if (call.path.startsWith("/storage/v1/object/authenticated/")) return objects[name] ? new Response(new Uint8Array(objects[name])) : storageMissing();
    if (call.path.startsWith("/storage/v1/object/upload/sign/")) return json({ url: `/object/upload/sign/costsnap-receipts/${name}?token=made-up`, token: "made-up" });
    if (call.method === "DELETE") {
      const paths = (call.json as { prefixes: string[] }).prefixes;
      for (const p of paths) delete objects[p];
      return json(paths.map((p) => ({ name: p })));
    }
    return undefined;
  });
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

describe("POST /api/receipt/upload", () => {
  it("hands out a link to upload the file to, then checks and holds what was uploaded", async () => {
    const objects: Record<string, Uint8Array> = {};
    const { calls } = storage(objects);
    const body = sealed();

    const first = await post(body);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual({
      ok: true,
      stored: false,
      uploadUrl: `https://project.supabase.example/storage/v1/object/upload/sign/costsnap-receipts/${PHOTO_HASH}?token=made-up`,
    });
    // The link can never replace a stored file.
    expect(calls.find((c) => c.path.includes("/upload/sign/"))!.headers.get("x-upsert")).toBeNull();

    // The phone PUTs the file to the link; the next call reads it back and holds it.
    objects[PHOTO_HASH] = PHOTO;
    const second = await post(body);
    expect(await second.json()).toEqual({ ok: true, stored: true });
    await settleLater();
    const row = calls.find((c) => c.method === "POST" && c.path === "/rest/v1/costsnap_receipt_files")!;
    expect(row.json).toEqual({ sha256: PHOTO_HASH, bytes: PHOTO.length, content_type: "image/jpeg", first_wallet: WALLET });
    const logged = calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json);
    expect(logged).toEqual([
      expect.objectContaining({
        kind: "upload",
        wallet: WALLET,
        receipt_sha256: PHOTO_HASH,
        data: { stored: true, bytes: PHOTO.length, contentType: "image/jpeg" },
      }),
    ]);

    // Held: answered from the row.
    const before = calls.length;
    expect(await (await post(body)).json()).toEqual({ ok: true, stored: true });
    expect(calls.length - before).toBe(1);
  });

  it("deletes a file that is not the receipt the text names, logs it, and hands out a new link", async () => {
    const objects: Record<string, Uint8Array> = { [PHOTO_HASH]: new Uint8Array(Buffer.from("something else")) };
    const { calls } = storage(objects);
    const res = await post(sealed());
    expect(await res.json()).toMatchObject({ ok: true, stored: false, uploadUrl: expect.stringContaining(PHOTO_HASH) });
    expect(objects[PHOTO_HASH]).toBeUndefined();
    await settleLater();
    const logged = calls.filter((c) => c.path === "/rest/v1/costsnap_audit").map((c) => c.json);
    expect(logged).toEqual([expect.objectContaining({ kind: "upload", data: { stored: false, rejected: "wrong_hash", removed: true } })]);
  });

  it("needs no upload for the bundled sample file, nor without storage", async () => {
    const { calls } = storage({});
    expect(await (await post(sealed({ receiptHash: SAMPLE.receiptHash }))).json()).toEqual({ ok: true, stored: true });
    expect(calls).toHaveLength(0);
    vi.stubEnv("SUPABASE_URL", "");
    expect(await (await post(sealed())).json()).toEqual({ ok: true, stored: true });
    expect(calls).toHaveLength(0);
  });

  it("answers 503 when storage cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    storage({}, new Set(), { down: true });
    const res = await post(sealed());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: { kind: "network", message: "Receipt storage cannot be reached right now. Try again in a minute.", retryable: true },
    });
  });

  it("refuses a text this server did not seal, or prepared too long ago, before touching storage", async () => {
    const { calls } = storage({});
    const forged = await post(sealed({}, "x".repeat(43)));
    expect(forged.status).toBe(400);
    expect((await forged.json()).error.message).toMatch(/not prepared here/);
    const old = await post(sealed({ issuedAt: isoSeconds(Date.now() - 31 * 60_000) }));
    expect(old.status).toBe(400);
    expect((await old.json()).error.message).toMatch(/too long ago/);
    expect(calls).toHaveLength(0);
  });

  it("refuses other sites, other content types, big bodies and bodies it does not understand", async () => {
    const { calls } = storage({});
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

  it("allows 60 uploads per phone an hour, so nobody can fill the bucket", async () => {
    storage({}, new Set([PHOTO_HASH]));
    const body = sealed();
    for (let i = 0; i < 60; i++) expect((await post(body)).status).toBe(200);
    const refused = await post(body);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatchObject({ kind: "limit", message: expect.stringMatching(/receipt uploads from this phone/) });
    // The sample is never counted.
    expect((await post(sealed({ receiptHash: SAMPLE.receiptHash }))).status).toBe(200);
  });
});
