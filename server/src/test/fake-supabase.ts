/**
 * For tests: a Supabase project that exists only as a fetch mock. Each test answers the calls it expects; every call
 * is recorded with its method, URL, headers and body. The URL and key are made up.
 */

import { vi } from "vitest";

export const FAKE_SUPABASE_URL = "https://project.supabase.example";
export const FAKE_SUPABASE_KEY = "sb_secret_made_up_for_tests";

/** The real fetch, for calls to fake servers on this machine (see fake-telegram.ts). */
const realFetch = globalThis.fetch;

export interface FakeCall {
  method: string;
  url: URL;
  /** Path after the host, e.g. "/rest/v1/costsnap_audit". */
  path: string;
  headers: Headers;
  /** The body parsed as JSON when it was JSON, else null. */
  json: unknown;
  /** The raw body bytes, when there was a body. */
  bytes: Uint8Array | null;
}

/** What a handler returns: a Response, a value sent as JSON with status 200, or undefined for "not expected". */
export type FakeAnswer = Response | object | string | number | boolean | null | undefined;

export function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
}

/** How storage answers for an object that is not there: HTTP 400 with statusCode "404" in the body. */
export function storageMissing(): Response {
  return json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400);
}

/**
 * Points the code at the fake project and answers each call with `handler`. A call the handler does not expect
 * (undefined) fails the request with HTTP 599, so a test sees it instead of hanging. Calls to 127.0.0.1 (a fake
 * server a test started) go through unchanged and are not recorded.
 */
export function fakeSupabase(handler: (call: FakeCall) => FakeAnswer | Promise<FakeAnswer>) {
  vi.stubEnv("SUPABASE_URL", FAKE_SUPABASE_URL);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", FAKE_SUPABASE_KEY);
  const calls: FakeCall[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    const raw = init?.body === undefined || init.body === null ? null : await new Response(init.body).arrayBuffer();
    const bytes = raw ? new Uint8Array(raw) : null;
    let parsed: unknown = null;
    if (bytes) {
      try {
        parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
      } catch {
        parsed = null;
      }
    }
    const call: FakeCall = {
      method: init?.method ?? "GET",
      url,
      path: url.pathname,
      headers: new Headers(init?.headers),
      json: parsed,
      bytes,
    };
    calls.push(call);
    const answer = await handler(call);
    if (answer instanceof Response) return answer;
    if (answer === undefined) return new Response(`unexpected ${call.method} ${call.path}`, { status: 599 });
    return json(answer);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}
