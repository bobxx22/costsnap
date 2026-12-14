/**
 * Supabase through plain fetch: the tables and functions (PostgREST) and the private storage buckets.
 *
 * The service key goes in `apikey`; a legacy service_role key (a JWT, "eyJ...") also goes in Authorization, a new
 * "sb_secret_" key never does. Errors carry only the host, the status and the service's own error code (such as
 * "23505" for a duplicate key): never a URL, a key or a token, so they are safe to log.
 */

import { env } from "./env";
import { HttpError } from "./http";

export interface SupabaseConfig {
  /** Project URL without a trailing slash. */
  url: string;
  key: string;
}

/** The project from SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or null when either is missing. */
export function supabaseConfig(): SupabaseConfig | null {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  return url && key ? { url: url.replace(/\/+$/, ""), key } : null;
}

/** The headers every call carries. */
export function supabaseHeaders(key: string): Record<string, string> {
  return key.startsWith("eyJ") ? { apikey: key, authorization: `Bearer ${key}` } : { apikey: key };
}

/**
 * A failed call. `status` is the HTTP status, or the one storage puts in its body (it answers a missing object with
 * HTTP 400 and statusCode "404"); 0 for a timeout or a network error. `code` is the service's error code, if any.
 */
export class SupabaseError extends HttpError {
  constructor(
    status: number,
    host: string,
    readonly code: string | null,
    message: string,
  ) {
    super(status, host, message);
    this.name = "SupabaseError";
  }
}

/** A write refused because the row is already there (a duplicate key). */
export function isConflict(err: unknown): boolean {
  return err instanceof SupabaseError && (err.status === 409 || err.code === "23505");
}

/** A stored object larger than the caller allows; nothing more of it was read. */
export class ObjectTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`the object is larger than ${maxBytes} bytes`);
    this.name = "ObjectTooLargeError";
  }
}

/* ---------- One call ---------- */

const REST_TIMEOUT_MS = 4_000;
const STORAGE_TIMEOUT_MS = 8_000;
const TRANSFER_TIMEOUT_MS = 25_000;

interface CallOptions {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  /** A plain value is sent as JSON; bytes as they are, without a copy of our own. */
  json?: unknown;
  bytes?: Uint8Array<ArrayBuffer>;
  timeoutMs: number;
  /** Tries again after a network error, 429 or 5xx: only for calls that change nothing. */
  retries?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(cfg: SupabaseConfig, path: string, opts: CallOptions): Promise<Response> {
  const host = new URL(cfg.url).host;
  const retries = opts.retries ?? 0;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${cfg.url}${path}`, {
        method: opts.method,
        headers: {
          ...supabaseHeaders(cfg.key),
          ...(opts.json !== undefined ? { "content-type": "application/json" } : {}),
          ...opts.headers,
        },
        body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.bytes,
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      if (attempt < retries) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      const reason = (err as Error).name === "TimeoutError" ? "timed out" : "network error";
      throw new SupabaseError(0, host, null, `${host}: ${reason}`);
    }
    if (res.ok) return res;
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await res.body?.cancel().catch(() => {});
      await sleep(250 * (attempt + 1));
      continue;
    }
    throw await errorOf(res, host);
  }
}

/** The error for a refused call: its status and the service's code, never the body's text. */
async function errorOf(res: Response, host: string): Promise<SupabaseError> {
  let status = res.status;
  let code: string | null = null;
  try {
    const body = (await res.json()) as { code?: unknown; statusCode?: unknown };
    if (typeof body?.code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(body.code)) code = body.code;
    const inner = Number(body?.statusCode);
    if (status === 400 && Number.isInteger(inner) && inner >= 400 && inner < 600) status = inner;
  } catch {
    // Not JSON: the status alone.
  }
  return new SupabaseError(status, host, code, `${host}: HTTP ${status}${code ? ` (${code})` : ""}`);
}

/* ---------- Tables (PostgREST) ---------- */

export type RestOp = "select" | "insert" | "upsert" | "update" | "delete";

export interface RestOptions {
  /** PostgREST query parameters: filters such as { wallet: "eq.<address>" }, and select, order, limit. */
  query?: Record<string, string | number>;
  /** Rows to insert or upsert, or the changes of an update. */
  body?: unknown;
  /** Upsert: the unique column a row is matched on (the primary key when absent). */
  onConflict?: string;
  /** Insert or upsert: leave rows that are already there as they are. */
  ignoreDuplicates?: boolean;
  /** Return the rows written. */
  returning?: boolean;
  /** Select: also count the matching rows. */
  count?: boolean;
  /** Select: only rows [from, to]; [0, 0] with `count` asks for little more than the count. */
  range?: [number, number];
}

export interface RestResult<T> {
  rows: T[];
  /** The exact count when asked for, else null. */
  count: number | null;
}

const METHOD: Record<RestOp, CallOptions["method"]> = {
  select: "GET",
  insert: "POST",
  upsert: "POST",
  update: "PATCH",
  delete: "DELETE",
};

/**
 * One request to a table. Reads are tried twice, writes once (a write that timed out may still have happened);
 * each try ends after 4 seconds. Throws SupabaseError.
 */
export async function rest<T = Record<string, unknown>>(
  cfg: SupabaseConfig,
  op: RestOp,
  table: string,
  opts: RestOptions = {},
): Promise<RestResult<T>> {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(opts.query ?? {})) query.set(name, String(value));
  if (op === "upsert" && opts.onConflict) query.set("on_conflict", opts.onConflict);
  const prefer: string[] = [];
  if (op !== "select") prefer.push(opts.returning ? "return=representation" : "return=minimal");
  if (op === "upsert") prefer.push(opts.ignoreDuplicates ? "resolution=ignore-duplicates" : "resolution=merge-duplicates");
  if (op === "insert" && opts.ignoreDuplicates) prefer.push("resolution=ignore-duplicates");
  if (op === "select" && opts.count) prefer.push("count=exact");
  const headers: Record<string, string> = { accept: "application/json" };
  if (prefer.length > 0) headers.prefer = prefer.join(",");
  if (op === "select" && opts.range) headers.range = `${opts.range[0]}-${opts.range[1]}`;

  const qs = query.toString();
  const res = await call(cfg, `/rest/v1/${encodeURIComponent(table)}${qs ? `?${qs}` : ""}`, {
    method: METHOD[op],
    headers,
    json: op === "insert" || op === "upsert" || op === "update" ? opts.body : undefined,
    timeoutMs: REST_TIMEOUT_MS,
    retries: op === "select" ? 1 : 0,
  });
  const count = op === "select" && opts.count ? countOf(res.headers.get("content-range")) : null;
  if (op !== "select" && !opts.returning) {
    await res.body?.cancel().catch(() => {});
    return { rows: [], count };
  }
  const text = await res.text();
  const rows = text ? (JSON.parse(text) as unknown) : [];
  return { rows: Array.isArray(rows) ? (rows as T[]) : [], count };
}

/** The total in a Content-Range header such as "0-0/12" or "*\/0". */
function countOf(range: string | null): number | null {
  const total = range?.split("/")[1];
  const n = total !== undefined && total !== "*" ? Number(total) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** Calls a database function. Never tried twice: a function may write. */
export async function rpc<T = unknown>(cfg: SupabaseConfig, fn: string, args: Record<string, unknown>): Promise<T> {
  const res = await call(cfg, `/rest/v1/rpc/${encodeURIComponent(fn)}`, {
    method: "POST",
    headers: { accept: "application/json" },
    json: args,
    timeoutMs: REST_TIMEOUT_MS,
  });
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

/* ---------- Storage ---------- */

/** A bucket and an object path for a storage URL, each part escaped and the slashes kept. */
function objectPath(bucket: string, path: string): string {
  return `${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** A link the service answered with, made absolute; refuses anything that is not a path on the project. */
function absolute(cfg: SupabaseConfig, relative: unknown): string {
  if (typeof relative !== "string" || !relative.startsWith("/") || relative.startsWith("//")) {
    const host = new URL(cfg.url).host;
    throw new SupabaseError(502, host, null, `${host}: unexpected answer`);
  }
  return `${cfg.url}/storage/v1${relative}`;
}

/**
 * A link the phone can PUT one object to, valid two hours (the bytes go straight to storage, with their
 * Content-Type). With `upsert` the link may replace an object that is already there; without it, it cannot, whatever
 * headers the phone sends.
 */
export async function signUpload(
  cfg: SupabaseConfig,
  bucket: string,
  path: string,
  opts: { upsert?: boolean } = {},
): Promise<{ url: string; token: string }> {
  const res = await call(cfg, `/storage/v1/object/upload/sign/${objectPath(bucket, path)}`, {
    method: "POST",
    headers: opts.upsert ? { "x-upsert": "true" } : {},
    timeoutMs: STORAGE_TIMEOUT_MS,
  });
  const body = (await res.json()) as { url?: unknown; token?: unknown };
  return { url: absolute(cfg, body.url), token: typeof body.token === "string" ? body.token : "" };
}

/**
 * The bytes of a stored object, or null when there is none. Reading stops with ObjectTooLargeError once the object
 * passes `maxBytes`, so a huge object never fills the memory. The chunks are joined once and that buffer is returned
 * as it is (a Buffer, which is a Uint8Array): files up to 25 MiB are never copied again.
 */
export async function download(
  cfg: SupabaseConfig,
  bucket: string,
  path: string,
  opts: { maxBytes?: number } = {},
): Promise<Uint8Array<ArrayBuffer> | null> {
  let res: Response;
  try {
    res = await call(cfg, `/storage/v1/object/authenticated/${objectPath(bucket, path)}`, {
      method: "GET",
      timeoutMs: TRANSFER_TIMEOUT_MS,
      retries: 1,
    });
  } catch (err) {
    if (err instanceof SupabaseError && err.status === 404) return null;
    throw err;
  }
  const max = opts.maxBytes ?? Infinity;
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new ObjectTooLargeError(max);
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new ObjectTooLargeError(max);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

/**
 * Stores bytes from the server itself; the bytes go to fetch as they are. Without `upsert` an object already at the
 * path is never replaced: storage refuses with a conflict (isConflict).
 */
export async function uploadBytes(
  cfg: SupabaseConfig,
  bucket: string,
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
  opts: { upsert?: boolean } = {},
): Promise<void> {
  const res = await call(cfg, `/storage/v1/object/${objectPath(bucket, path)}`, {
    method: "POST",
    headers: { "content-type": contentType, ...(opts.upsert ? { "x-upsert": "true" } : {}) },
    bytes,
    timeoutMs: TRANSFER_TIMEOUT_MS,
  });
  await res.body?.cancel().catch(() => {});
}

/** A link anyone holding it can read one object through, for `expiresInSec` seconds. */
export async function signedUrl(cfg: SupabaseConfig, bucket: string, path: string, expiresInSec: number): Promise<string> {
  const res = await call(cfg, `/storage/v1/object/sign/${objectPath(bucket, path)}`, {
    method: "POST",
    json: { expiresIn: Math.max(1, Math.floor(expiresInSec)) },
    timeoutMs: STORAGE_TIMEOUT_MS,
  });
  const body = (await res.json()) as { signedURL?: unknown };
  return absolute(cfg, body.signedURL);
}

/** Deletes objects; returns the paths storage reports as deleted. */
export async function removeObjects(cfg: SupabaseConfig, bucket: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const res = await call(cfg, `/storage/v1/object/${encodeURIComponent(bucket)}`, {
    method: "DELETE",
    json: { prefixes: paths },
    timeoutMs: STORAGE_TIMEOUT_MS,
  });
  const body = (await res.json().catch(() => [])) as Array<{ name?: unknown }>;
  return Array.isArray(body) ? body.map((o) => o?.name).filter((n): n is string => typeof n === "string") : [];
}

export interface StoredObject {
  name: string;
  /** ISO 8601, or null for a folder. */
  createdAt: string | null;
  size: number | null;
  mimetype: string | null;
}

/** Objects under `prefix` (a folder, without a trailing slash), oldest first. */
export async function listObjects(
  cfg: SupabaseConfig,
  bucket: string,
  prefix: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<StoredObject[]> {
  const res = await call(cfg, `/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
    method: "POST",
    json: {
      prefix,
      limit: opts.limit ?? 100,
      offset: opts.offset ?? 0,
      sortBy: { column: "created_at", order: "asc" },
    },
    timeoutMs: STORAGE_TIMEOUT_MS,
    retries: 1,
  });
  const body = (await res.json()) as Array<{ name?: unknown; created_at?: unknown; metadata?: { size?: unknown; mimetype?: unknown } | null }>;
  if (!Array.isArray(body)) return [];
  return body
    .filter((o) => typeof o?.name === "string")
    .map((o) => ({
      name: o.name as string,
      createdAt: typeof o.created_at === "string" ? o.created_at : null,
      size: typeof o.metadata?.size === "number" ? o.metadata.size : null,
      mimetype: typeof o.metadata?.mimetype === "string" ? o.metadata.mimetype : null,
    }));
}
