/**
 * Small HTTP helpers: JSON with a timeout and a couple of retries, and a cache with expiry.
 * Errors carry only the host, never the URL (keys travel in some URLs) or headers.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Key-value cache with expiry. CoinGecko data must not be kept longer than 24 hours. */
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export class MemoryCache implements Cache {
  private readonly map = new Map<string, { value: unknown; expires: number }>();

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly maxEntries = 2000,
  ) {}

  async get<T>(key: string): Promise<T | undefined> {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expires < this.clock()) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expires: this.clock() + Math.min(ttlMs, DAY) });
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly host: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
}

/** Fetch JSON, retrying network errors, 429 and 5xx a couple of times. */
export async function fetchJson<T>(fetchFn: FetchLike, url: string, opts: RequestOptions = {}): Promise<T> {
  const host = new URL(url).host;
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchFn(url, {
        method: opts.method ?? "GET",
        headers: {
          accept: "application/json",
          ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(Math.max(1, Math.floor(opts.timeoutMs ?? 10_000))),
      });
    } catch (err) {
      if (attempt < retries) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      const reason = (err as Error).name === "TimeoutError" ? "timed out" : "network error";
      throw new HttpError(0, host, `${host}: ${reason}`);
    }
    if (res.ok) return (await res.json()) as T;
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 3) * 1000 : 400 * (attempt + 1));
      continue;
    }
    throw new HttpError(res.status, host, `${host}: HTTP ${res.status}`);
  }
}

/** Loads in progress, per cache, so identical requests made at the same moment share one answer. */
const inFlight = new WeakMap<Cache, Map<string, Promise<unknown>>>();

/**
 * Run a load through the cache. Identical loads running at the same moment share one request; a value
 * that `keep` rejects is returned but not stored. Errors are never stored.
 */
export async function cached<T>(
  cache: Cache | undefined,
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
  keep: (value: T) => boolean = () => true,
): Promise<T> {
  if (!cache) return load();
  const hit = await cache.get<T>(key);
  if (hit !== undefined) return hit;
  let running = inFlight.get(cache);
  if (!running) inFlight.set(cache, (running = new Map()));
  const pending = running.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const jobs = running;
  const task = (async () => {
    try {
      const value = await load();
      if (keep(value)) await cache.set(key, value, ttlMs);
      return value;
    } finally {
      jobs.delete(key);
    }
  })();
  jobs.set(key, task);
  return task;
}

/** One cache per server instance. */
export const sharedCache = new MemoryCache();
