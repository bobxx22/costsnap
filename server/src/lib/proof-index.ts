/**
 * The index of proofs written through this server (costsnap_proofs), for history, export and delivery. The chain
 * holds the text itself; each row adds the receipt fields and the valuation /api/match prepared for that exact
 * text (costsnap_prepared, found by the text's SHA-256), so a proof can be listed with its merchant and numbers.
 */

import { createHash } from "node:crypto";
import type { MatchOption } from "./api";
import { parseAttestationText, roundFiat, type ParsedAttestation } from "./attestation";
import type { Proof, ReceiptFields, TokenRef, Valuation } from "./contract";
import { paymentExplorerUrl, publicBaseUrl } from "./env";
import { heldFilesOf } from "./receipt-store";
import { SAMPLE } from "./sample";
import { rest, type SupabaseConfig } from "./supabase";
import { tokenRef, TOKENS } from "./tokens";

/** Proofs listed at most. */
export const MAX_PROOFS = 200;
/** Proofs in one export at most. */
export const MAX_EXPORT_PROOFS = 500;

export const textSha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/* ---------- Texts prepared by /api/match ---------- */

/** Keeps the fields and valuation behind each option, by the SHA-256 of its text. Throws SupabaseError. */
export async function savePrepared(cfg: SupabaseConfig, wallet: string, options: MatchOption[]): Promise<void> {
  if (options.length === 0) return;
  const rows = options.map((o) => ({
    text_sha256: textSha256(o.attestation.message),
    wallet,
    receipt_sha256: parseAttestationText(o.attestation.message)?.receiptHash ?? null,
    fields: o.valuation.receipt,
    valuation: o.valuation,
  }));
  await rest(cfg, "upsert", "costsnap_prepared", { body: rows, onConflict: "text_sha256", ignoreDuplicates: true });
}

/* ---------- Written proofs ---------- */

export interface RecordProofInput {
  /** The transaction that wrote the proof. */
  signature: string;
  /** The text on chain, exactly as signed. */
  text: string;
  parsed: ParsedAttestation;
  network: "devnet" | "mainnet";
}

/**
 * Files a written proof. Running it again for the same signature changes nothing that is already filed (a row keeps
 * its first write time and delivery state), and adds the fields and valuation if the first run could not find them.
 * Throws SupabaseError.
 */
export async function recordProof(cfg: SupabaseConfig, input: RecordProofInput): Promise<void> {
  const { rows } = await rest<{ fields: unknown; valuation: unknown }>(cfg, "select", "costsnap_prepared", {
    query: { select: "fields,valuation", text_sha256: `eq.${textSha256(input.text)}`, limit: 1 },
  });
  const prepared = rows[0];
  const row: Record<string, unknown> = {
    signature: input.signature,
    kind: "receipt",
    signer: input.parsed.signer,
    receipt_sha256: input.parsed.receiptHash,
    payment_signature: input.parsed.payment,
    sample: input.parsed.sample !== null,
    network: input.network,
    text: input.text,
  };
  // Left out when unknown, so a later run never wipes what an earlier one filed.
  if (prepared?.fields) row.fields = prepared.fields;
  if (prepared?.valuation) row.valuation = prepared.valuation;
  await rest(cfg, "upsert", "costsnap_proofs", { body: row, onConflict: "signature" });
}

export interface ProofRow {
  signature: string;
  signer: string;
  receipt_sha256: string | null;
  payment_signature: string | null;
  sample: boolean;
  network: string;
  text: string;
  fields: unknown;
  valuation: unknown;
  written_at: string;
  telegram_sent_at: string | null;
}

const PROOF_COLUMNS = "signature,signer,receipt_sha256,payment_signature,sample,network,text,fields,valuation,written_at,telegram_sent_at";

/** One filed proof by its transaction signature, or null. Throws SupabaseError. */
export async function proofRow(cfg: SupabaseConfig, signature: string): Promise<ProofRow | null> {
  const { rows } = await rest<ProofRow>(cfg, "select", "costsnap_proofs", {
    query: { select: PROOF_COLUMNS, signature: `eq.${signature}`, limit: 1 },
  });
  return rows[0] ?? null;
}

/** The filed proofs of these wallets as stored, newest first, at most `limit` (and never more than an export holds). */
export async function proofRowsOf(cfg: SupabaseConfig, wallets: string[], limit: number): Promise<ProofRow[]> {
  if (wallets.length === 0) return [];
  const { rows } = await rest<ProofRow>(cfg, "select", "costsnap_proofs", {
    query: {
      select: PROOF_COLUMNS,
      signer: wallets.length === 1 ? `eq.${wallets[0]}` : `in.(${wallets.join(",")})`,
      order: "written_at.desc",
      limit: Math.max(1, Math.min(limit, MAX_EXPORT_PROOFS)),
    },
  });
  return rows;
}

/** How many proofs of the wallet are filed. Throws SupabaseError. */
export async function proofCountOf(cfg: SupabaseConfig, wallet: string): Promise<number> {
  const { count } = await rest(cfg, "select", "costsnap_proofs", {
    query: { select: "signature", signer: `eq.${wallet}` },
    count: true,
    range: [0, 0],
  });
  return count ?? 0;
}

/**
 * The wallet's filed proofs in the contract's shape, newest first, at most MAX_PROOFS, with `signer` and
 * `fileStored` (whether the wallet holds the receipt file the proof names: an upload of it for the wallet was checked
 * and the wallet's signature confirmed it). Throws SupabaseError.
 */
export async function proofsOf(cfg: SupabaseConfig, wallet: string, limit: number = MAX_PROOFS): Promise<Proof[]> {
  const rows = await proofRowsOf(cfg, [wallet], Math.min(limit, MAX_PROOFS));
  const held = await heldFilesOf(
    cfg,
    wallet,
    rows.map((r) => r.receipt_sha256 ?? "").filter((h) => h !== SAMPLE.receiptHash),
  );
  const heldHashes = new Set(held.keys());
  const proofs: Proof[] = [];
  for (const row of rows) {
    const proof = proofFromRow(row, heldHashes);
    if (proof) proofs.push(proof);
  }
  return proofs;
}

/**
 * A filed proof in the contract's shape; null when its text is not a CostSnap proof (it always is). `held`: the files
 * the proof's signer holds, by SHA-256 (never the sample's, which is public and not kept).
 */
export function proofFromRow(row: ProofRow, held: Set<string>): Proof | null {
  const parsed = parseAttestationText(row.text);
  if (!parsed) return null;
  const receiptHash = row.receipt_sha256 ?? parsed.receiptHash;
  return {
    id: row.signature,
    signature: row.signature,
    network: row.network === "devnet" ? "devnet" : "mainnet",
    verifyUrl: `${publicBaseUrl()}/p/${row.signature}`,
    createdAt: new Date(row.written_at).toISOString(),
    receiptHash,
    valuation: storedValuation(row.valuation) ?? valuationFromText(parsed, storedFields(row.fields)),
    signer: row.signer,
    // Only a file CostSnap keeps for the signer; the bundled sample file is public, not kept, as the app says too.
    fileStored: held.has(receiptHash),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The valuation /api/match prepared, when it has the contract's shape. */
function storedValuation(value: unknown): Valuation | null {
  if (!isObject(value) || !isObject(value.receipt) || !isObject(value.payment) || !isObject(value.rate)) return null;
  if (typeof value.valueInReceiptCurrency !== "number" || typeof value.gapToReceipt !== "number") return null;
  if (!isObject(value.ifBookedAt)) return null;
  return value as unknown as Valuation;
}

function storedFields(value: unknown): Partial<ReceiptFields> | null {
  return isObject(value) ? (value as Partial<ReceiptFields>) : null;
}

/**
 * A valuation rebuilt from the proof's text alone, for a proof whose prepared data is gone. The text has every
 * number; it has no merchant (unless the prepared fields had one), no recipient and no cruder rates, so those stay
 * empty rather than guessed.
 */
export function valuationFromText(parsed: ParsedAttestation, fields: Partial<ReceiptFields> | null = null): Valuation {
  const known = TOKENS.find((t) => t.symbol === parsed.paid.symbol);
  const token: TokenRef = known ? tokenRef(known) : { symbol: parsed.paid.symbol, mint: null, logoUrl: null };
  const currency = parsed.receiptTotal.currency;
  return {
    receipt: {
      date: parsed.receiptTime.date,
      time: parsed.receiptTime.time,
      timeZone: parsed.receiptTime.timeZone,
      amount: parsed.receiptTotal.amount,
      currency,
      merchant: typeof fields?.merchant === "string" ? fields.merchant : null,
      unsure: [],
    },
    payment: {
      signature: parsed.payment,
      time: parsed.paid.time,
      token,
      amount: parsed.paid.amount,
      to: "",
      explorerUrl: paymentExplorerUrl(parsed.payment),
    },
    rate: {
      token,
      usd: parsed.rate.usd,
      fiat: parsed.rate.fiat,
      currency: parsed.rate.currency,
      at: parsed.rate.at,
      granularity: parsed.rate.granularity,
      source: parsed.rate.source,
      fx: parsed.fx ? { usdToFiat: parsed.fx.usdToFiat, at: parsed.fx.at, source: parsed.fx.source } : null,
    },
    valueInReceiptCurrency: parsed.value.amount,
    gapToReceipt: roundFiat(parsed.receiptTotal.amount - parsed.value.amount, currency),
    ifBookedAt: { dayAverage: null, today: null },
  };
}
