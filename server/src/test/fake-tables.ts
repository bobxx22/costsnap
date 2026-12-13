/**
 * For tests: a small in-memory stand-in for the Supabase project, answering the calls this server makes the way
 * PostgREST and storage do: tables with eq / is / in / gte / lt filters, order, limit, counts, inserts, upserts,
 * updates and deletes (with or without the rows back); the Telegram code function; and storage objects (read, write,
 * sign, list, delete). Use it as the handler of fakeSupabase. Every row and file is made up by the test.
 */

import { json, storageMissing, type FakeAnswer, type FakeCall } from "./fake-supabase";

export type Row = Record<string, unknown>;

/** Primary keys, for upserts and duplicate inserts. */
const KEYS: Record<string, string> = {
  costsnap_proofs: "signature",
  costsnap_receipt_files: "sha256",
  costsnap_telegram_links: "wallet",
  costsnap_telegram_codes: "code",
  costsnap_identity: "wallet",
  costsnap_prepared: "text_sha256",
  costsnap_sign_in_nonces: "nonce",
};

interface StoredObject {
  bytes: Uint8Array;
  type: string;
  createdAt: string;
}

export class FakeTables {
  readonly tables: Record<string, Row[]> = {};
  /** Storage objects by "<bucket>/<path>". */
  readonly objects = new Map<string, StoredObject>();
  private nextId = 1;
  /** Tables that fail, answering `downStatus` (503 by default: reads are tried twice), as a project that is down. */
  readonly down = new Set<string>();
  downStatus = 503;

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }

  put(table: string, ...rows: object[]): this {
    this.rows(table).push(...rows.map((r) => ({ ...(r as Row) })));
    return this;
  }

  putObject(bucket: string, path: string, bytes: Uint8Array, type: string, createdAt = new Date().toISOString()): this {
    this.objects.set(`${bucket}/${path}`, { bytes, type, createdAt });
    return this;
  }

  /** The handler for fakeSupabase. */
  handle = (call: FakeCall): FakeAnswer => {
    if (call.path.startsWith("/rest/v1/rpc/")) return this.rpc(call.path.slice("/rest/v1/rpc/".length), call.json as Row);
    if (call.path.startsWith("/rest/v1/")) return this.table(decodeURIComponent(call.path.slice("/rest/v1/".length)), call);
    if (call.path.startsWith("/storage/v1/")) return this.storage(call);
    return undefined;
  };

  private table(name: string, call: FakeCall): FakeAnswer {
    if (this.down.has(name)) return new Response("down", { status: this.downStatus });
    const params = call.url.searchParams;
    const prefer = call.headers.get("prefer") ?? "";
    const wantRows = prefer.includes("return=representation");
    const rows = this.rows(name);
    const matching = rows.filter((row) => matches(row, params));
    switch (call.method) {
      case "GET": {
        let result = [...matching];
        const order = params.get("order");
        if (order) {
          const [col, dir] = order.split(".") as [string, string | undefined];
          result.sort((a, b) => compare(a[col], b[col]) * (dir === "desc" ? -1 : 1));
        }
        const limit = params.get("limit");
        if (limit) result = result.slice(0, Number(limit));
        const range = call.headers.get("range");
        if (range) {
          const [from, to] = range.split("-").map(Number) as [number, number];
          result = result.slice(from, to + 1);
        }
        const headers: Record<string, string> = prefer.includes("count=exact")
          ? { "content-range": matching.length ? `0-${Math.max(0, result.length - 1)}/${matching.length}` : `*/0` }
          : {};
        return json(result.map((r) => ({ ...r })), 200, headers);
      }
      case "POST": {
        const body = (Array.isArray(call.json) ? call.json : [call.json]) as Row[];
        const key = params.get("on_conflict") ?? KEYS[name];
        const written: Row[] = [];
        for (const incoming of body) {
          const existing = key ? rows.find((r) => r[key] === incoming[key]) : undefined;
          if (existing) {
            if (prefer.includes("resolution=merge-duplicates")) {
              Object.assign(existing, incoming);
              written.push(existing);
            } else if (!prefer.includes("resolution=ignore-duplicates")) {
              return json({ code: "23505", message: "duplicate key" }, 409);
            }
            continue;
          }
          const row = { id: this.nextId++, at: new Date().toISOString(), ...incoming };
          rows.push(row);
          written.push(row);
        }
        return wantRows ? json(written.map((r) => ({ ...r })), 201) : new Response(null, { status: 201 });
      }
      case "PATCH": {
        for (const row of matching) Object.assign(row, call.json as Row);
        return wantRows ? json(matching.map((r) => ({ ...r }))) : new Response(null, { status: 204 });
      }
      case "DELETE": {
        this.tables[name] = rows.filter((r) => !matching.includes(r));
        return wantRows ? json(matching.map((r) => ({ ...r }))) : new Response(null, { status: 204 });
      }
    }
    return undefined;
  }

  private rpc(fn: string, args: Row): FakeAnswer {
    if (fn === "costsnap_take_telegram_code") {
      const code = this.rows("costsnap_telegram_codes").find(
        (c) => c.code === args.p_code && !c.used_at && Date.parse(String(c.expires_at)) > Date.now(),
      );
      if (!code) return json(null);
      code.used_at = new Date().toISOString();
      return json(code.wallet);
    }
    return undefined;
  }

  private storage(call: FakeCall): FakeAnswer {
    const rest = call.path.slice("/storage/v1/".length);
    const decode = (p: string) => p.split("/").map(decodeURIComponent).join("/");
    let m: RegExpExecArray | null;
    if (call.method === "GET" && (m = /^object\/authenticated\/(.+)$/.exec(rest))) {
      const object = this.objects.get(decode(m[1]!));
      return object ? new Response(new Uint8Array(object.bytes), { status: 200, headers: { "content-type": object.type } }) : storageMissing();
    }
    if (call.method === "POST" && (m = /^object\/sign\/(.+)$/.exec(rest))) {
      const key = decode(m[1]!);
      return this.objects.has(key) ? json({ signedURL: `/object/sign/${m[1]}?token=made-up-token` }) : storageMissing();
    }
    if (call.method === "POST" && (m = /^object\/upload\/sign\/(.+)$/.exec(rest))) {
      return json({ url: `/object/upload/sign/${m[1]}?token=made-up-upload-token`, token: "made-up-upload-token" });
    }
    if (call.method === "POST" && (m = /^object\/list\/([^/]+)$/.exec(rest))) {
      const bucket = decodeURIComponent(m[1]!);
      const prefix = String((call.json as Row).prefix ?? "");
      const names = new Map<string, StoredObject | null>();
      for (const [key, object] of this.objects) {
        if (!key.startsWith(`${bucket}/`)) continue;
        const path = key.slice(bucket.length + 1);
        if (prefix && !path.startsWith(`${prefix}/`)) continue;
        const inner = prefix ? path.slice(prefix.length + 1) : path;
        const [first, ...more] = inner.split("/");
        names.set(first!, more.length > 0 ? null : object);
      }
      return json(
        [...names].map(([name, object]) =>
          object
            ? { name, id: name, created_at: object.createdAt, metadata: { size: object.bytes.length, mimetype: object.type } }
            : { name, id: null, created_at: null, metadata: null },
        ),
      );
    }
    if (call.method === "POST" && (m = /^object\/([^/]+)\/(.+)$/.exec(rest))) {
      const key = `${decodeURIComponent(m[1]!)}/${decode(m[2]!)}`;
      this.objects.set(key, { bytes: call.bytes ?? new Uint8Array(0), type: call.headers.get("content-type") ?? "", createdAt: new Date().toISOString() });
      return json({ Key: key });
    }
    if (call.method === "DELETE" && (m = /^object\/([^/]+)$/.exec(rest))) {
      const bucket = decodeURIComponent(m[1]!);
      const removed: Row[] = [];
      for (const path of ((call.json as Row).prefixes as string[]) ?? []) {
        if (this.objects.delete(`${bucket}/${path}`)) removed.push({ name: path });
      }
      return json(removed);
    }
    return undefined;
  }
}

function matches(row: Row, params: URLSearchParams): boolean {
  for (const [col, filter] of params) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(col)) continue;
    const value = row[col];
    const [op, ...restParts] = filter.split(".");
    const arg = restParts.join(".");
    switch (op) {
      case "eq":
        if (value === null || value === undefined || !same(value, arg)) return false;
        break;
      case "is":
        if (arg === "null" ? value !== null && value !== undefined : String(value) !== arg) return false;
        break;
      case "in": {
        const list = arg.replace(/^\(|\)$/g, "").split(",");
        if (!list.some((item) => same(value, item))) return false;
        break;
      }
      case "gte":
        if (!(compare(value, arg) >= 0)) return false;
        break;
      case "lt":
        if (!(compare(value, arg) < 0)) return false;
        break;
      default:
        throw new Error(`fake tables: filter ${filter} is not supported`);
    }
  }
  return true;
}

/** Equal as PostgREST compares: times as times, everything else as text. */
function same(value: unknown, arg: string): boolean {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && /^\d{4}-\d{2}-\d{2}T/.test(arg)) {
    return Date.parse(value) === Date.parse(arg);
  }
  return String(value) === arg;
}

function compare(a: unknown, b: unknown): number {
  const ta = typeof a === "string" ? Date.parse(a) : NaN;
  const tb = typeof b === "string" ? Date.parse(b) : NaN;
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && /^\d{4}-/.test(String(a))) return ta - tb;
  if (typeof a === "number" || typeof b === "number") return Number(a) - Number(b);
  return String(a ?? "").localeCompare(String(b ?? ""));
}
