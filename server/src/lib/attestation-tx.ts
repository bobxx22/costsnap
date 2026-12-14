/**
 * Writing the attestation on Solana and reading it back.
 *
 * The wallet signs the attestation text off-chain (Mobile Wallet Adapter signMessages: free, offered by
 * every wallet). The server sends one transaction, paid by its sponsor key, with:
 *   0. SetComputeUnitLimit, 1. SetComputeUnitPrice,
 *   2. an Ed25519 precompile instruction that checks the wallet's signature over the memo bytes,
 *   3. the memo with the text.
 * The network refuses the transaction unless the wallet really signed exactly that text, so a proof on
 * chain is the wallet's own statement. The wallet's address is a read-only account of instruction 2, so
 * the proof also shows in the wallet's history.
 */

import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  verifySignature,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { ATTESTATION_HEADER, parseAttestationText, type ParsedAttestation } from "./attestation";

export const MEMO_V4 = address("Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH");
export const MEMO_V2 = address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const ED25519_PROGRAM = address("Ed25519SigVerify111111111111111111111111111");
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

type Rpc = ReturnType<typeof createSolanaRpc>;

const utf8 = new TextEncoder();

/** The sponsor key from SOLANA_SPONSOR_SECRET: base58 of the 64-byte secret, or a solana-keygen JSON array. */
export async function sponsorFromSecret(secret: string): Promise<KeyPairSigner> {
  const trimmed = secret.trim();
  const bytes = trimmed.startsWith("[")
    ? Uint8Array.from(JSON.parse(trimmed) as number[])
    : new Uint8Array(getBase58Encoder().encode(trimmed));
  if (bytes.length !== 64) throw new Error("SOLANA_SPONSOR_SECRET must be a 64-byte secret key");
  return createKeyPairSignerFromBytes(bytes);
}

/**
 * Fee payers of real CostSnap proofs: the current sponsor (the public half of SOLANA_SPONSOR_SECRET) plus any
 * earlier ones listed in SPONSOR_ADDRESSES. A transaction in CostSnap's format paid by anyone else was not written
 * by CostSnap, so its rate and value are not CostSnap's.
 */
export function sponsorAddresses(secret: string | undefined, extra: string | undefined): string[] {
  const list = (extra ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  if (secret) {
    try {
      const trimmed = secret.trim();
      const bytes = trimmed.startsWith("[")
        ? Uint8Array.from(JSON.parse(trimmed) as number[])
        : new Uint8Array(getBase58Encoder().encode(trimmed));
      if (bytes.length === 64) list.push(getAddressDecoder().decode(bytes.slice(32)));
    } catch {
      // An unreadable secret names no sponsor.
    }
  }
  return [...new Set(list)];
}

/** Whether `signature` is the wallet's ed25519 signature of `message`. */
export async function verifyWalletSignature(wallet: string, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  if (signature.length !== 64) return false;
  try {
    const key = await getPublicKeyFromAddress(address(wallet));
    return await verifySignature(key, signature as Parameters<typeof verifySignature>[1], message);
  } catch {
    return false;
  }
}

/**
 * Ed25519 precompile instruction with the public key and signature in its own data and the message taken
 * from the instruction at `messageIndex` (offset 0, `messageLength` bytes).
 */
export function ed25519Instruction(args: {
  signer: string;
  signature: Uint8Array;
  ownIndex: number;
  messageIndex: number;
  messageLength: number;
}): Instruction {
  const data = new Uint8Array(16 + 32 + 64);
  const view = new DataView(data.buffer);
  data[0] = 1; // one signature
  data[1] = 0; // padding
  view.setUint16(2, 48, true); // signature offset
  view.setUint16(4, args.ownIndex, true); // signature instruction index
  view.setUint16(6, 16, true); // public key offset
  view.setUint16(8, args.ownIndex, true); // public key instruction index
  view.setUint16(10, 0, true); // message offset
  view.setUint16(12, args.messageLength, true); // message size
  view.setUint16(14, args.messageIndex, true); // message instruction index
  data.set(getAddressEncoder().encode(address(args.signer)), 16);
  data.set(args.signature, 48);
  return {
    programAddress: ED25519_PROGRAM,
    accounts: [{ address: address(args.signer), role: AccountRole.READONLY }],
    data,
  };
}

function memoInstruction(program: Address, text: string): Instruction {
  return { programAddress: program, accounts: [], data: utf8.encode(text) };
}

export interface WriteOptions {
  rpc: Rpc;
  sponsor: KeyPairSigner;
  text: string;
  signer: string;
  signature: Uint8Array;
  memoProgram?: Address;
  /** Priority fee, micro-lamports per compute unit. */
  microLamportsPerCu?: bigint;
  /** How long to wait for confirmation after the send. */
  timeoutMs?: number;
  /** Absolute time (ms) to stop waiting by, for a caller with a time limit of its own; wins over timeoutMs. */
  deadline?: number;
  /**
   * Runs once the transaction passed simulation, right before it is first sent, with its signature: when it throws,
   * nothing is sent and writeAttestation throws that error.
   */
  onSend?: (signature: string) => Promise<void>;
}

/** A sent proof that was not confirmed yet when the server stopped waiting; it may still land until the height. */
export interface PendingProof {
  signature: string;
  lastValidBlockHeight: bigint;
}

/**
 * Why a proof was not written: refused by Solana; the sponsor cannot pay ("unfunded"); the blockhash ran out
 * ("expired": the transaction can no longer land); or the server stopped waiting while it still could land
 * ("unconfirmed", with the transaction in `pending`).
 */
export class AttestationSendError extends Error {
  constructor(
    message: string,
    readonly kind: "refused" | "unfunded" | "expired" | "unconfirmed" | "network",
    readonly pending?: PendingProof,
  ) {
    super(message);
    this.name = "AttestationSendError";
  }
}

/** Simulation errors that mean the fee payer has too little SOL (or no account at all), as JSON names. */
const UNFUNDED = /"(AccountNotFound|InsufficientFundsForFee|InsufficientFundsForRent)"/;

/** No single RPC call may hold a proof request up for longer than this. */
const RPC_TIMEOUT_MS = 8_000;

let unfundedAt = -Infinity;

/** Remembers that the sponsor could not pay a fee just now. */
export function noteUnfunded(now: number = Date.now()): void {
  unfundedAt = now;
}

/** Whether the sponsor could not pay a fee within the last minute: meanwhile proofs are refused at once. */
export function unfundedRecently(now: number = Date.now()): boolean {
  return now - unfundedAt < 60_000;
}

export async function buildAttestationTransaction(opts: Omit<WriteOptions, "rpc" | "timeoutMs" | "deadline" | "onSend"> & {
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
}) {
  const memoProgram = opts.memoProgram ?? MEMO_V4;
  const messageBytes = utf8.encode(opts.text);
  const units = memoProgram === MEMO_V2 ? 400_000 : 20_000;
  const instructions = [
    getSetComputeUnitLimitInstruction({ units }),
    getSetComputeUnitPriceInstruction({ microLamports: opts.microLamportsPerCu ?? 10_000n }),
    ed25519Instruction({ signer: opts.signer, signature: opts.signature, ownIndex: 2, messageIndex: 3, messageLength: messageBytes.length }),
    memoInstruction(memoProgram, opts.text),
  ];
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(opts.sponsor, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        opts.latestBlockhash as Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0],
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return signTransactionMessageWithSigners(message);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends the attestation and waits until it is confirmed. Returns the transaction signature. Once the transaction
 * is out, nothing but a final answer from Solana ends the wait early: a failed read is retried, and when time is
 * up the transaction is handed back as "unconfirmed" so a retry can wait for it instead of sending another.
 */
export async function writeAttestation(opts: WriteOptions): Promise<string> {
  const timeout = (until = Infinity) => ({ abortSignal: AbortSignal.timeout(Math.max(1, Math.min(RPC_TIMEOUT_MS, until - Date.now()))) });
  const { value: latestBlockhash } = await opts.rpc.getLatestBlockhash({ commitment: "confirmed" }).send(timeout());
  const tx = await buildAttestationTransaction({ ...opts, latestBlockhash });
  const wire = getBase64EncodedWireTransaction(tx);
  const signature = getSignatureFromTransaction(tx);

  const simulation = await opts.rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" })
    .send(timeout());
  if (simulation.value.err) {
    const reason = JSON.stringify(simulation.value.err, bigintSafe);
    throw new AttestationSendError(`refused in simulation: ${reason}`, UNFUNDED.test(reason) ? "unfunded" : "refused");
  }

  const deadline = opts.deadline ?? Date.now() + (opts.timeoutMs ?? 48_000);
  const pending: PendingProof = { signature, lastValidBlockHeight: latestBlockhash.lastValidBlockHeight };
  if (opts.onSend) await opts.onSend(signature);
  const send = () =>
    opts.rpc
      .sendTransaction(wire, { encoding: "base64", skipPreflight: true, maxRetries: 0n })
      .send(timeout())
      .catch(() => undefined);
  await send();
  let lastSend = Date.now();
  while (Date.now() < deadline) {
    await sleep(Math.min(1_200, Math.max(0, deadline - Date.now())));
    try {
      if (Date.now() - lastSend > 4_000) {
        await send();
        lastSend = Date.now();
      }
      const { value } = await opts.rpc.getSignatureStatuses([signature as Signature]).send(timeout(deadline));
      const status = value[0];
      if (status?.err) throw new AttestationSendError(`failed on chain: ${JSON.stringify(status.err, bigintSafe)}`, "refused");
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return signature;
      const height = await opts.rpc.getBlockHeight({ commitment: "confirmed" }).send(timeout(deadline));
      if (height > latestBlockhash.lastValidBlockHeight) {
        throw new AttestationSendError("the blockhash expired before the proof landed", "expired");
      }
    } catch (err) {
      if (err instanceof AttestationSendError) throw err;
      // A failed or slow read: the transaction is out and may still land, so keep waiting.
    }
  }
  throw new AttestationSendError("not confirmed in time", "unconfirmed", pending);
}

/**
 * What became of a proof sent earlier: its signature once confirmed, null once it can no longer land (failed, or
 * its blockhash ran out), or AttestationSendError "unconfirmed" while it still may.
 */
export async function settlePendingProof(rpc: Rpc, pending: PendingProof): Promise<string | null> {
  // History too: a transaction that landed minutes ago is no longer in the recent status cache.
  const { value } = await rpc
    .getSignatureStatuses([pending.signature as Signature], { searchTransactionHistory: true })
    .send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
  const status = value[0];
  if (status?.err) return null;
  if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return pending.signature;
  const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
  if (height > pending.lastValidBlockHeight) return null;
  throw new AttestationSendError("the earlier proof may still land", "unconfirmed", pending);
}

function bigintSafe(_key: string, value: unknown) {
  return typeof value === "bigint" ? Number(value) : value;
}

export interface ProofCandidate {
  signature: string;
  /** Block time, unix seconds; null when the node does not know it yet. */
  blockTimeSec: number | null;
  /** The memo text, exactly as written. */
  text: string;
}

/**
 * The text of a transaction's single memo, from the "[byte length] text" form getSignaturesForAddress gives; null
 * for no memo, several memos or anything else.
 */
export function memoText(memo: string | null | undefined): string | null {
  if (!memo) return null;
  const m = /^\[(\d+)\] ([\s\S]*)$/.exec(memo);
  if (!m) return null;
  return utf8.encode(m[2]!).length === Number(m[1]) ? m[2]! : null;
}

/**
 * Successful transactions since `sinceSec` (unix seconds) that mention the sponsor and carry one memo in CostSnap's
 * format, newest first. Read from chain, so every server instance sees the same ones; pages of `pageSize` are read
 * back to `sinceSec`, at most `maxPages` of them, so other transactions that mention the sponsor cannot push the
 * day's proofs out of sight. Anyone can mention the sponsor and copy the format, so these are candidates:
 * paidBySponsor tells which ones the sponsor paid for.
 */
export async function sponsorProofCandidates(
  rpc: Rpc,
  sponsor: Address,
  sinceSec: number,
  opts: { pageSize?: number; maxPages?: number } = {},
): Promise<ProofCandidate[]> {
  const limit = Math.max(1, Math.min(1000, Math.floor(opts.pageSize ?? 1000)));
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? 3));
  const candidates: ProofCandidate[] = [];
  let before: Signature | undefined;
  for (let page = 0; page < maxPages; page++) {
    const list = await rpc
      .getSignaturesForAddress(sponsor, { limit, commitment: "confirmed", ...(before ? { before } : {}) })
      .send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
    let reachedStart = false;
    for (const s of list) {
      const blockTimeSec = s.blockTime === null ? null : Number(s.blockTime);
      if (blockTimeSec !== null && blockTimeSec < sinceSec) {
        reachedStart = true;
        continue;
      }
      if (s.err !== null) continue;
      const text = memoText(s.memo);
      if (text !== null && text.startsWith(`${ATTESTATION_HEADER}\n`)) candidates.push({ signature: s.signature, blockTimeSec, text });
    }
    if (reachedStart || list.length < limit) break;
    before = list[list.length - 1]!.signature;
  }
  return candidates;
}

/** Fee payers of transactions already looked up: a confirmed transaction never changes. */
const feePayers = new Map<string, string | null>();

/** Whether this instance already knows who paid for the transaction (reading it again costs nothing). */
export function feePayerKnown(signature: string): boolean {
  return feePayers.has(signature);
}

/** Whether `sponsor` paid for the transaction (its fee payer) and it succeeded. */
export async function paidBySponsor(rpc: Rpc, signature: string, sponsor: Address): Promise<boolean> {
  if (!feePayers.has(signature)) {
    const tx = (await rpc
      .getTransaction(signature as Signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" })
      .send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) })) as unknown as { meta: { err: unknown } | null; transaction: { message: { accountKeys: string[] } } } | null;
    // Not found yet is not remembered: the node may only be behind.
    if (!tx) return false;
    if (feePayers.size >= 5000) feePayers.delete(feePayers.keys().next().value!);
    feePayers.set(signature, tx.meta?.err ? null : (tx.transaction.message.accountKeys[0] ?? null));
  }
  return feePayers.get(signature) === sponsor;
}

export interface ReadAttestation {
  signature: string;
  /** null while the transaction is not found. */
  found: boolean;
  /** Transaction error, if it failed (then it proves nothing). */
  failed: boolean;
  slot: number | null;
  blockTime: string | null;
  feePayer: string | null;
  text: string | null;
  parsed: ParsedAttestation | null;
  /** Public key in the Ed25519 instruction, and whether its signature verifies over the memo bytes here too. */
  ed25519Signer: string | null;
  signatureValid: boolean;
  /** The Ed25519 instruction points at the memo's bytes, and the text's signer line names the same wallet. */
  consistent: boolean;
}

interface RawInstruction {
  programIdIndex: number;
  accounts: number[];
  data: string;
}

/** Reads a proof back from chain and checks it on its own: memo text, Ed25519 signer and signature. */
export async function readAttestation(rpc: Rpc, signature: string): Promise<ReadAttestation> {
  const empty: ReadAttestation = {
    signature,
    found: false,
    failed: false,
    slot: null,
    blockTime: null,
    feePayer: null,
    text: null,
    parsed: null,
    ed25519Signer: null,
    signatureValid: false,
    consistent: false,
  };
  const tx = (await rpc
    .getTransaction(signature as Signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" })
    .send()) as unknown as {
    slot: bigint;
    blockTime: bigint | null;
    meta: { err: unknown } | null;
    transaction: { message: { accountKeys: string[]; instructions: RawInstruction[] } };
  } | null;
  if (!tx) return empty;
  const keys = tx.transaction.message.accountKeys;
  const ixs = tx.transaction.message.instructions;
  const program = (ix: RawInstruction) => keys[ix.programIdIndex] ?? "";
  const dataOf = (ix: RawInstruction) => new Uint8Array(getBase58Encoder().encode(ix.data));
  const memoIndex = ixs.findIndex((ix) => program(ix) === MEMO_V4 || program(ix) === MEMO_V2);
  const edIndex = ixs.findIndex((ix) => program(ix) === ED25519_PROGRAM);
  const result: ReadAttestation = {
    ...empty,
    found: true,
    failed: Boolean(tx.meta?.err),
    slot: Number(tx.slot),
    blockTime: tx.blockTime !== null ? new Date(Number(tx.blockTime) * 1000).toISOString() : null,
    feePayer: keys[0] ?? null,
  };
  if (memoIndex < 0) return result;
  const memoBytes = dataOf(ixs[memoIndex]!);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(memoBytes);
  result.text = text;
  result.parsed = parseAttestationText(text);
  if (edIndex < 0) return result;
  const ed = dataOf(ixs[edIndex]!);
  if (ed.length < 16 + 32 + 64 || ed[0] !== 1) return result;
  const view = new DataView(ed.buffer, ed.byteOffset, ed.byteLength);
  const sigOffset = view.getUint16(2, true);
  const keyOffset = view.getUint16(6, true);
  const msgOffset = view.getUint16(10, true);
  const msgSize = view.getUint16(12, true);
  const msgIndex = view.getUint16(14, true);
  const pubkey = ed.slice(keyOffset, keyOffset + 32);
  const sig = ed.slice(sigOffset, sigOffset + 64);
  const signer = getAddressDecoder().decode(pubkey);
  result.ed25519Signer = signer;
  const signedBytes = msgIndex === memoIndex ? memoBytes.slice(msgOffset, msgOffset + msgSize) : null;
  if (signedBytes) result.signatureValid = await verifyWalletSignature(signer, signedBytes, sig);
  result.consistent =
    signedBytes !== null &&
    msgOffset === 0 &&
    msgSize === memoBytes.length &&
    result.parsed !== null &&
    result.parsed.signer === signer;
  return result;
}

export { COMPUTE_BUDGET_PROGRAM };
