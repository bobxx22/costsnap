/**
 * Private view links of a proof: the proof page with `?k=<key>` also shows the receipt file CostSnap holds for that
 * proof, to whoever holds the link. The key is a MAC of the proof's transaction signature, with a key derived from
 * the sponsor secret and its own label: it needs no table, cannot be guessed from the public link, and a key for one
 * proof opens no other.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { env, publicBaseUrl } from "./env";
import { derivedKey } from "./session";

const VIEW_LABEL = "costsnap proof view v1";

/** A view key as it appears in a link: 22 base64url characters (132 bits). */
export const VIEW_KEY = /^[A-Za-z0-9_-]{22}$/;

export function viewKey(signature: string, secret: string): string {
  return createHmac("sha256", derivedKey(VIEW_LABEL, secret)).update(signature, "utf8").digest("base64url").slice(0, 22);
}

/** Whether `key` opens the proof's receipt file. Compared in constant time. */
export function viewKeyMatches(signature: string, key: string | null | undefined, secret: string): boolean {
  if (typeof key !== "string" || !VIEW_KEY.test(key)) return false;
  const expected = Buffer.from(viewKey(signature, secret));
  const given = Buffer.from(key);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The proof page with its view key; the plain page when the server has no secret to make one. */
export function viewLink(signature: string): string {
  const page = `${publicBaseUrl()}/p/${signature}`;
  const secret = env("SOLANA_SPONSOR_SECRET");
  return secret ? `${page}?k=${viewKey(signature, secret)}` : page;
}
