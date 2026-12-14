import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLater } from "@/lib/later";
import { SAMPLE } from "@/lib/sample";
import { createSession } from "@/lib/session";
import { fakeSupabase, json, type FakeCall } from "@/test/fake-supabase";
import { POST } from "./route";

// Made-up wallets, secret, proofs and files.
const WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const SECRET = "made-up-sponsor-secret";
const HASH = "ab".repeat(32);
const PROOF = "5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
const SAMPLE_PROOF = "3kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
const UNFILED_PROOF = "4kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";
/** OTHER's own proof naming WALLET's file by its public SHA-256, though OTHER never uploaded it. */
const NAMING_PROOF = "6kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU";

function post(session: string | null, payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/proof/file", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-costsnap-device": "file-device",
        ...(session ? { authorization: `Bearer ${session}` } : {}),
        ...headers,
      },
      body: JSON.stringify(payload),
    }),
  );
}

/**
 * Proofs: PROOF by WALLET, whose own upload of the file was checked (WALLET holds it); SAMPLE_PROOF by WALLET naming
 * the sample file; NAMING_PROOF by OTHER naming the same file, which OTHER does not hold.
 */
function project(opts: { fileHeld?: boolean } = {}) {
  return fakeSupabase((call: FakeCall) => {
    if (call.path === "/rest/v1/costsnap_proofs") {
      const sig = call.url.searchParams.get("signature")!.slice(3);
      if (sig === PROOF) return json([{ signature: PROOF, signer: WALLET, receipt_sha256: HASH }]);
      if (sig === SAMPLE_PROOF) return json([{ signature: SAMPLE_PROOF, signer: WALLET, receipt_sha256: SAMPLE.receiptHash }]);
      if (sig === NAMING_PROOF) return json([{ signature: NAMING_PROOF, signer: OTHER, receipt_sha256: HASH }]);
      return json([]);
    }
    if (call.path === "/rest/v1/costsnap_receipt_files") {
      return json(opts.fileHeld === false ? [] : [{ sha256: HASH, bytes: 10, content_type: "application/pdf", first_wallet: WALLET, stored_at: "2026-12-13T10:00:00Z" }]);
    }
    if (call.path === "/rest/v1/costsnap_receipt_holders") {
      const holder = call.url.searchParams.get("wallet") === `eq.${WALLET}` && call.url.searchParams.get("sha256") === `eq.${HASH}`;
      return json(opts.fileHeld === false || !holder ? [] : [{ sha256: HASH, wallet: WALLET, verified_at: "2026-12-13T10:00:00Z" }]);
    }
    if (call.path === `/storage/v1/object/sign/costsnap-receipts/${HASH}`) return json({ signedURL: `/object/sign/costsnap-receipts/${HASH}?token=made-up` });
    if (call.path === "/rest/v1/costsnap_audit") return new Response(null, { status: 201 });
    return undefined;
  });
}

beforeEach(() => {
  vi.stubEnv("SOLANA_SPONSOR_SECRET", SECRET);
  vi.stubEnv("PUBLIC_BASE_URL", "https://proofs.example");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/proof/file", () => {
  it("gives the wallet a 5-minute link to its own proof's receipt file, and logs it", async () => {
    const { calls } = project();
    const before = Date.now();
    const res = await post(createSession(WALLET, SECRET).session, { proof: PROOF });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; url: string; contentType: string; expiresAt: string };
    expect(body).toMatchObject({
      ok: true,
      url: `https://project.supabase.example/storage/v1/object/sign/costsnap-receipts/${HASH}?token=made-up`,
      contentType: "application/pdf",
    });
    const ttl = Date.parse(body.expiresAt) - before;
    expect(ttl).toBeGreaterThanOrEqual(299_000);
    expect(ttl).toBeLessThanOrEqual(301_000);
    expect(calls.find((c) => c.path.startsWith("/storage/v1/object/sign/"))!.json).toEqual({ expiresIn: 300 });
    await settleLater();
    expect(calls.find((c) => c.path === "/rest/v1/costsnap_audit")!.json).toMatchObject({
      kind: "proof_file",
      wallet: WALLET,
      proof_signature: PROOF,
      receipt_sha256: HASH,
      data: { contentType: "application/pdf" },
    });
  });

  it("refuses a proof of another wallet exactly like an unknown one, and makes no link", async () => {
    const { calls } = project();
    const other = await post(createSession(OTHER, SECRET).session, { proof: PROOF });
    const unknown = await post(createSession(WALLET, SECRET).session, { proof: UNFILED_PROOF });
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await other.json()).toEqual(await unknown.json());
    expect(calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
    await settleLater();
    expect(calls.some((c) => c.path === "/rest/v1/costsnap_audit")).toBe(false);
  });

  it("gives a wallet nothing for its own proof that names a file it never uploaded (S1)", async () => {
    const { calls } = project();
    const res = await post(createSession(OTHER, SECRET).session, { proof: NAMING_PROOF });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(await (await post(createSession(WALLET, SECRET).session, { proof: UNFILED_PROOF })).json());
    expect(calls.some((c) => c.path.startsWith("/storage/"))).toBe(false);
  });

  it("answers 404 when the file is not held, or without storage", async () => {
    project({ fileHeld: false });
    const { session } = createSession(WALLET, SECRET);
    expect((await post(session, { proof: PROOF })).status).toBe(404);
    vi.stubEnv("SUPABASE_URL", "");
    expect((await post(session, { proof: PROOF })).status).toBe(404);
  });

  it("links the bundled sample file for a sample proof", async () => {
    project();
    const res = await post(createSession(WALLET, SECRET).session, { proof: SAMPLE_PROOF });
    expect(await res.json()).toMatchObject({ ok: true, url: "https://proofs.example/sample-receipt.png", contentType: "image/png" });
  });

  it("answers 401 without a valid session, and 400 for something that is not a signature", async () => {
    project();
    const res = await post(null, { proof: PROOF });
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("session_expired");
    expect((await post(createSession(WALLET, SECRET).session, { proof: "../../etc" })).status).toBe(400);
  });

  it("answers 503 when storage cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeSupabase(() => new Response("down", { status: 503 }));
    expect((await post(createSession(WALLET, SECRET).session, { proof: PROOF })).status).toBe(503);
  });
});
