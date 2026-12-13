/**
 * Pieces the account and receipt routes share: the JSON answers, and the checks every POST goes through before it
 * may cost anything (a page on another site, a body not declared as JSON, a body too large or not understood).
 */

import { NextResponse } from "next/server";
import type { z } from "zod";
import type { ApiErrorCode } from "./api";
import type { UiError } from "./contract";
import { declaresJson, fromAnotherSite, readBody } from "./request-guard";

/** Answers about a wallet's own data are never cached. */
export const NO_STORE = { "cache-control": "no-store" };

export const BAD_REQUEST: UiError = {
  kind: "unknown",
  message: "The request was not understood. Go back and try again.",
  retryable: false,
};

export type Failure = { ok: false; error: UiError; code?: ApiErrorCode };

/** The data of a response type's success, e.g. OkData<MeResponse> is { account: Account }. */
export type OkData<R> = R extends { ok: true } ? Omit<R, "ok"> : never;

export function failure(error: UiError, status: number, code?: ApiErrorCode): NextResponse<Failure> {
  return NextResponse.json<Failure>({ ok: false, error, ...(code ? { code } : {}) }, { status, headers: NO_STORE });
}

export function success<T extends object>(data: T): NextResponse<{ ok: true } & T> {
  return NextResponse.json<{ ok: true } & T>({ ok: true, ...data }, { headers: NO_STORE });
}

/** The answer for a request from another site's page or not declared as JSON, or null when it may go on. */
export function refuseForeign(req: Request, foreign: UiError): NextResponse<Failure> | null {
  if (fromAnotherSite(req)) return failure(foreign, 403);
  if (!declaresJson(req)) return failure(BAD_REQUEST, 415);
  return null;
}

/**
 * The body checked against `schema`, or the answer to send: 413 past `maxBytes`, 400 when it is not JSON or does not
 * fit. An empty body counts as `{}` (signed-in requests without parameters may send none).
 */
export async function parseBody<S extends z.ZodType>(
  req: Request,
  maxBytes: number,
  schema: S,
): Promise<{ ok: true; body: z.infer<S> } | { ok: false; response: NextResponse<Failure> }> {
  const text = await readBody(req, maxBytes).catch(() => undefined);
  if (text === null) return { ok: false, response: failure(BAD_REQUEST, 413) };
  try {
    if (text === undefined) throw new Error("unreadable body");
    const raw: unknown = text.trim() === "" ? {} : JSON.parse(text);
    return { ok: true, body: schema.parse(raw) };
  } catch {
    return { ok: false, response: failure(BAD_REQUEST, 400) };
  }
}
