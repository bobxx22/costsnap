import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_SUPABASE_KEY, fakeSupabase, json, storageMissing } from "@/test/fake-supabase";
import {
  ObjectTooLargeError,
  SupabaseError,
  download,
  isConflict,
  listObjects,
  removeObjects,
  rest,
  rpc,
  signUpload,
  signedUrl,
  supabaseConfig,
  supabaseHeaders,
  uploadBytes,
  type SupabaseConfig,
} from "./supabase";

// The project, keys and rows below are made up for the tests.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function project(): SupabaseConfig {
  return supabaseConfig()!;
}

describe("configuration and headers", () => {
  it("is off unless both the URL and the key are set, and drops a trailing slash", () => {
    vi.stubEnv("SUPABASE_URL", "https://project.supabase.example/");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(supabaseConfig()).toBeNull();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x");
    expect(supabaseConfig()).toEqual({ url: "https://project.supabase.example", key: "sb_secret_x" });
    vi.stubEnv("SUPABASE_URL", "");
    expect(supabaseConfig()).toBeNull();
  });

  it("sends a new secret key in apikey only, a legacy JWT key as a bearer token too", () => {
    expect(supabaseHeaders("sb_secret_abc")).toEqual({ apikey: "sb_secret_abc" });
    expect(supabaseHeaders("eyJmade.up.jwt")).toEqual({ apikey: "eyJmade.up.jwt", authorization: "Bearer eyJmade.up.jwt" });
  });
});

describe("tables", () => {
  it("selects with filters, a count and a range", async () => {
    const { calls } = fakeSupabase(() => json([{ signature: "a" }], 206, { "content-range": "0-0/17" }));
    const res = await rest(project(), "select", "costsnap_proofs", {
      query: { select: "signature", signer: "eq.W1", order: "written_at.desc", limit: 5 },
      count: true,
      range: [0, 0],
    });
    expect(res).toEqual({ rows: [{ signature: "a" }], count: 17 });
    const call = calls[0]!;
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/rest/v1/costsnap_proofs");
    expect(Object.fromEntries(call.url.searchParams)).toEqual({ select: "signature", signer: "eq.W1", order: "written_at.desc", limit: "5" });
    expect(call.headers.get("apikey")).toBe(FAKE_SUPABASE_KEY);
    expect(call.headers.get("authorization")).toBeNull();
    expect(call.headers.get("prefer")).toBe("count=exact");
    expect(call.headers.get("range")).toBe("0-0");
  });

  it("reads a count of zero", async () => {
    fakeSupabase(() => json([], 200, { "content-range": "*/0" }));
    expect((await rest(project(), "select", "t", { count: true, range: [0, 0] })).count).toBe(0);
  });

  it("inserts, upserts, updates and deletes with the right method and preferences", async () => {
    const { calls } = fakeSupabase((call) => (call.method === "PATCH" ? json([{ id: 1 }]) : new Response(null, { status: 201 })));
    const cfg = project();
    await rest(cfg, "insert", "costsnap_audit", { body: { kind: "read" } });
    await rest(cfg, "insert", "costsnap_receipt_files", { body: { sha256: "x" }, ignoreDuplicates: true });
    await rest(cfg, "upsert", "costsnap_proofs", { body: { signature: "s" }, onConflict: "signature" });
    await rest(cfg, "upsert", "costsnap_prepared", { body: [{ a: 1 }], onConflict: "text_sha256", ignoreDuplicates: true });
    const updated = await rest(cfg, "update", "costsnap_telegram_links", { query: { wallet: "eq.W" }, body: { auto_send: false }, returning: true });
    await rest(cfg, "delete", "costsnap_telegram_links", { query: { wallet: "eq.W" } });

    expect(calls.map((c) => [c.method, c.path, c.url.search, c.headers.get("prefer")])).toEqual([
      ["POST", "/rest/v1/costsnap_audit", "", "return=minimal"],
      ["POST", "/rest/v1/costsnap_receipt_files", "", "return=minimal,resolution=ignore-duplicates"],
      ["POST", "/rest/v1/costsnap_proofs", "?on_conflict=signature", "return=minimal,resolution=merge-duplicates"],
      ["POST", "/rest/v1/costsnap_prepared", "?on_conflict=text_sha256", "return=minimal,resolution=ignore-duplicates"],
      ["PATCH", "/rest/v1/costsnap_telegram_links", "?wallet=eq.W", "return=representation"],
      ["DELETE", "/rest/v1/costsnap_telegram_links", "?wallet=eq.W", "return=minimal"],
    ]);
    expect(calls[0]!.json).toEqual({ kind: "read" });
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    expect(updated.rows).toEqual([{ id: 1 }]);
  });

  it("tries a read twice but a write only once", async () => {
    let n = 0;
    const { calls } = fakeSupabase(() => (n++ === 0 ? new Response("busy", { status: 503 }) : json([{ ok: 1 }])));
    expect((await rest(project(), "select", "t")).rows).toEqual([{ ok: 1 }]);
    expect(calls).toHaveLength(2);

    const writes = fakeSupabase(() => new Response("busy", { status: 503 }));
    await expect(rest(project(), "insert", "t", { body: {} })).rejects.toBeInstanceOf(SupabaseError);
    expect(writes.calls).toHaveLength(1);
  });

  it("types errors with the status and the service's code, and never names the key or the query", async () => {
    fakeSupabase(() => json({ code: "23505", message: "duplicate key value violates unique constraint", details: "Key (nonce)=(abc)" }, 409));
    const err = await rest(project(), "insert", "costsnap_sign_in_nonces", { body: { nonce: "abc" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SupabaseError);
    expect(err).toMatchObject({ status: 409, code: "23505", host: "project.supabase.example" });
    expect(isConflict(err)).toBe(true);
    expect((err as Error).message).toBe("project.supabase.example: HTTP 409 (23505)");
    expect((err as Error).message).not.toContain(FAKE_SUPABASE_KEY);
    expect((err as Error).message).not.toContain("abc");
    expect(isConflict(new SupabaseError(500, "h", null, "h: HTTP 500"))).toBe(false);
  });

  it("reports a timeout or a lost connection as status 0", async () => {
    vi.stubEnv("SUPABASE_URL", "https://project.supabase.example");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      }),
    );
    await expect(rest(project(), "insert", "t", { body: {} })).rejects.toMatchObject({ status: 0, message: "project.supabase.example: timed out" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(rest(project(), "select", "t")).rejects.toMatchObject({ status: 0, message: "project.supabase.example: network error" });
  });

  it("calls a database function", async () => {
    const { calls } = fakeSupabase((call) => (call.path.endsWith("/missing") ? new Response("null") : json("Wallet111")));
    expect(await rpc(project(), "costsnap_take_telegram_code", { p_code: "c" })).toBe("Wallet111");
    expect(await rpc(project(), "missing", {})).toBeNull();
    expect(calls[0]).toMatchObject({ method: "POST", path: "/rest/v1/rpc/costsnap_take_telegram_code", json: { p_code: "c" } });
  });
});

describe("storage", () => {
  const HASH = "ab".repeat(32);

  it("makes an absolute upload link, replacing an object only when asked", async () => {
    const { calls } = fakeSupabase(() => json({ url: `/object/upload/sign/costsnap-receipts/${HASH}?token=t0k`, token: "t0k" }));
    const link = await signUpload(project(), "costsnap-receipts", HASH);
    expect(link).toEqual({ url: `https://project.supabase.example/storage/v1/object/upload/sign/costsnap-receipts/${HASH}?token=t0k`, token: "t0k" });
    expect(calls[0]).toMatchObject({ method: "POST", path: `/storage/v1/object/upload/sign/costsnap-receipts/${HASH}` });
    expect(calls[0]!.headers.get("x-upsert")).toBeNull();
    await signUpload(project(), "costsnap-receipts", HASH, { upsert: true });
    expect(calls[1]!.headers.get("x-upsert")).toBe("true");
  });

  it("refuses an upload link that does not point into the project", async () => {
    fakeSupabase(() => json({ url: "https://elsewhere.example/upload", token: "t" }));
    await expect(signUpload(project(), "b", "p")).rejects.toMatchObject({ status: 502 });
  });

  it("downloads an object, or null when there is none (storage answers 400 with statusCode 404)", async () => {
    const { calls } = fakeSupabase((call) => (call.path.endsWith("/present") ? new Response(new Uint8Array([1, 2, 3])) : storageMissing()));
    expect([...(await download(project(), "costsnap-receipts", "present"))!]).toEqual([1, 2, 3]);
    expect(await download(project(), "costsnap-receipts", "absent")).toBeNull();
    expect(calls[0]).toMatchObject({ method: "GET", path: "/storage/v1/object/authenticated/costsnap-receipts/present" });
    // A plain 404 counts as missing too.
    fakeSupabase(() => new Response("not found", { status: 404 }));
    expect(await download(project(), "b", "x")).toBeNull();
  });

  it("stops reading an object larger than allowed, whether or not its size was declared", async () => {
    fakeSupabase(() => new Response(new Uint8Array(10), { headers: { "content-length": "10" } }));
    await expect(download(project(), "b", "p", { maxBytes: 9 })).rejects.toBeInstanceOf(ObjectTooLargeError);
    fakeSupabase(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < 4; i++) controller.enqueue(new Uint8Array(4));
              controller.close();
            },
          }),
        ),
    );
    await expect(download(project(), "b", "p", { maxBytes: 9 })).rejects.toBeInstanceOf(ObjectTooLargeError);
  });

  it("joins a download's chunks once and returns that buffer, without another copy (S6)", async () => {
    fakeSupabase(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < 3; i++) controller.enqueue(new Uint8Array([i, i, i]));
              controller.close();
            },
          }),
        ),
    );
    const bytes = await download(project(), "b", "p");
    // Buffer.concat's own buffer: a copy into a plain Uint8Array would not be a Buffer.
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect([...bytes!]).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2]);
  });

  it("hands upload bytes to fetch as they are, and reports a taken path as a conflict (S6)", async () => {
    let body: unknown;
    // The fake project's settings, with a fetch of its own that keeps the body as fetch got it.
    fakeSupabase(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        body = init?.body;
        return json({ statusCode: "409", error: "Duplicate", message: "The resource already exists", code: "KeyAlreadyExists" }, 400);
      }),
    );
    const bytes = new Uint8Array([7, 7, 7]);
    const err = await uploadBytes(project(), "costsnap-receipts", HASH, bytes, "image/jpeg").catch((e: unknown) => e);
    expect(body).toBe(bytes);
    expect(err).toMatchObject({ status: 409, code: "KeyAlreadyExists" });
    expect(isConflict(err)).toBe(true);
  });

  it("uploads bytes from the server with their type", async () => {
    const { calls } = fakeSupabase(() => json({ Key: "costsnap-exports/W/x.zip" }));
    await uploadBytes(project(), "costsnap-exports", "W/x.zip", new Uint8Array([9, 9]), "application/zip", { upsert: true });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/storage/v1/object/costsnap-exports/W/x.zip" });
    expect(calls[0]!.headers.get("content-type")).toBe("application/zip");
    expect(calls[0]!.headers.get("x-upsert")).toBe("true");
    expect(calls[0]!.bytes).toEqual(new Uint8Array([9, 9]));
  });

  it("makes an absolute link to read one object for a while", async () => {
    const { calls } = fakeSupabase(() => json({ signedURL: `/object/sign/costsnap-receipts/${HASH}?token=abc` }));
    const url = await signedUrl(project(), "costsnap-receipts", HASH, 300);
    expect(url).toBe(`https://project.supabase.example/storage/v1/object/sign/costsnap-receipts/${HASH}?token=abc`);
    expect(calls[0]).toMatchObject({ method: "POST", path: `/storage/v1/object/sign/costsnap-receipts/${HASH}`, json: { expiresIn: 300 } });
  });

  it("deletes and lists objects", async () => {
    const { calls } = fakeSupabase((call) =>
      call.method === "DELETE"
        ? json([{ name: HASH }])
        : json([
            { name: "a.zip", created_at: "2026-12-13T10:00:00Z", metadata: { size: 12, mimetype: "application/zip" } },
            { name: "folder", created_at: null, metadata: null },
          ]),
    );
    expect(await removeObjects(project(), "costsnap-receipts", [HASH])).toEqual([HASH]);
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "/storage/v1/object/costsnap-receipts", json: { prefixes: [HASH] } });
    expect(await removeObjects(project(), "costsnap-receipts", [])).toEqual([]);
    expect(calls).toHaveLength(1);

    expect(await listObjects(project(), "costsnap-exports", "W", { limit: 10 })).toEqual([
      { name: "a.zip", createdAt: "2026-12-13T10:00:00Z", size: 12, mimetype: "application/zip" },
      { name: "folder", createdAt: null, size: null, mimetype: null },
    ]);
    expect(calls[1]).toMatchObject({
      method: "POST",
      path: "/storage/v1/object/list/costsnap-exports",
      json: { prefix: "W", limit: 10, offset: 0, sortBy: { column: "created_at", order: "asc" } },
    });
  });

  it("names only the host and the status when storage refuses", async () => {
    fakeSupabase(() => json({ statusCode: "415", error: "invalid_mime_type", message: "mime type image/gif is not supported", code: "InvalidMimeType" }, 400));
    const err = await uploadBytes(project(), "b", "secret-path", new Uint8Array([1]), "image/gif").catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 415, code: "InvalidMimeType" });
    expect((err as Error).message).toBe("project.supabase.example: HTTP 415 (InvalidMimeType)");
  });
});
