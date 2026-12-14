import { File, FileMode, Paths, UploadType } from 'expo-file-system'
import { NETWORK_ERROR } from '../api/client'
import type { AttestResponse, UploadRequest, UploadResponse } from '../api/types'
import type { UiError } from '../design/contract'

/**
 * Receipt escrow, the phone's half: before the wallet signs a proof, CostSnap must hold the exact receipt file the
 * proof names (its SHA-256 is in the signed text), so the picture behind a proof cannot be swapped afterwards.
 * The server hands out a link, the phone PUTs the bytes straight to storage, and the server reads them back and checks
 * the hash before it answers "stored".
 */

/** The types the server keeps, read from a file's own first bytes (server/src/lib/receipt-store.ts does the same). */
export type ReceiptContentType =
  'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'image/heif' | 'application/pdf' | 'text/plain'

/** The bucket's own limit. */
export const MAX_RECEIPT_BYTES = 25 * 1024 * 1024
/** A receipt typed by hand is kept as the exact text the app hashed, which starts with this line. */
export const MANUAL_RECEIPT_PREFIX = 'costsnap manual receipt v1\n'
const MAX_MANUAL_RECEIPT_BYTES = 8 * 1024
/** Enough of a file to tell its type: a PDF may start its header anywhere in the first KiB. */
const SNIFF_BYTES = 1024

const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'])
const HEIF_BRANDS = new Set(['mif1', 'msf1'])

const latin1 = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))

/** The type a receipt file's first bytes show, whatever its name or the picker said; null when it is not kept. */
export function sniffReceipt(head: Uint8Array): ReceiptContentType | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (head.length >= 8 && png.every((v, i) => head[i] === v)) return 'image/png'
  if (head.length >= 12 && latin1(head, 0, 4) === 'RIFF' && latin1(head, 8, 12) === 'WEBP') return 'image/webp'
  const heif = heifType(head)
  if (heif) return heif
  // Before the PDF check: a typed receipt may mention "%PDF-" in its own text.
  if (latin1(head, 0, MANUAL_RECEIPT_PREFIX.length) === MANUAL_RECEIPT_PREFIX) return 'text/plain'
  if (latin1(head, 0, SNIFF_BYTES).includes('%PDF-')) return 'application/pdf'
  return null
}

/** HEIC or HEIF from the leading `ftyp` box: its major brand, or else one of its compatible brands. */
function heifType(head: Uint8Array): 'image/heic' | 'image/heif' | null {
  if (head.length < 12 || latin1(head, 4, 8) !== 'ftyp') return null
  const boxSize = Math.min(new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0), head.length, 256)
  const brands = [latin1(head, 8, 12)]
  for (let at = 16; at + 4 <= boxSize; at += 4) brands.push(latin1(head, at, at + 4))
  for (const brand of brands) {
    if (HEIC_BRANDS.has(brand)) return 'image/heic'
    if (HEIF_BRANDS.has(brand)) return 'image/heif'
  }
  return null
}

/* ---------- What the phone tells the person ---------- */

export const RECEIPT_TYPE_ERROR: UiError = {
  kind: 'unknown',
  message:
    'CostSnap keeps the receipt with the proof only as a JPEG, PNG, WebP, HEIC or PDF file. Take a photo of the receipt instead.',
  retryable: false,
}

export const RECEIPT_TOO_LARGE_ERROR: UiError = {
  kind: 'unknown',
  message: 'This receipt file is over 25 MB, too large to keep with the proof. Take a photo of the receipt instead.',
  retryable: false,
}

export const UPLOAD_FAILED_ERROR: UiError = {
  kind: 'network',
  message: 'The receipt could not be saved to CostSnap. Check the connection and try again.',
  retryable: true,
}

/** Storage answered, and kept refusing the file (a link it does not take, or no right to write): not the connection. */
export const UPLOAD_REFUSED_ERROR: UiError = {
  kind: 'unknown',
  message: 'CostSnap storage did not accept the receipt file. Try again in a few minutes.',
  retryable: true,
}

/** Storage statuses that say no to the upload itself; the connection works when one comes back. */
const REFUSED = new Set([400, 401, 403])

/* ---------- The upload ---------- */

/** The answer storage gave to a PUT. */
export interface PutAnswer {
  status: number
  body: string
}

export interface UploadDeps {
  /** POST /api/receipt/upload. */
  upload: (req: UploadRequest) => Promise<UploadResponse>
  /** PUTs the receipt file to an upload link; throws when storage cannot be reached at all. */
  put: (url: string) => Promise<PutAnswer>
}

/**
 * ok: the server holds the file. `confirmed` is true only when this run saw the server ask for the file and then
 * check it in, which proves storage is on; a "stored" at the first ask may also mean the server keeps no files at all.
 */
export type UploadOutcome = { ok: true; confirmed: boolean } | { ok: false; error: UiError }

/** Storage's own status in the body of its error answers, e.g. {"statusCode":"409","error":"Duplicate"}. */
function storageStatus(answer: PutAnswer): number {
  try {
    const code = Number((JSON.parse(answer.body) as { statusCode?: unknown } | null)?.statusCode)
    if (Number.isInteger(code) && code >= 400 && code < 600) return code
  } catch {
    // not JSON: the HTTP status says it
  }
  return answer.status
}

/**
 * Asks the server whether it holds the file a prepared text names; when it hands out a link, PUTs the file there and
 * asks again. At most `rounds` PUTs, and each one is followed by an ask, so a file that arrived with the last PUT is
 * still seen. An object already there (409) is the server's to check, so it is asked again.
 */
export async function ensureUploaded(text: UploadRequest, deps: UploadDeps, rounds = 3): Promise<UploadOutcome> {
  let puts = 0
  // The status storage gave the last PUT.
  let last = 0
  for (;;) {
    const res = await deps.upload(text)
    if (!res.ok) return { ok: false, error: res.error }
    if (res.stored) return { ok: true, confirmed: puts > 0 }
    if (puts >= rounds) break
    puts++
    let answer: PutAnswer
    try {
      answer = await deps.put(res.uploadUrl)
    } catch (err) {
      console.warn('receipt upload', err instanceof Error ? err.message : 'failed')
      return { ok: false, error: NETWORK_ERROR }
    }
    last = answer.status >= 200 && answer.status < 300 ? answer.status : storageStatus(answer)
    if (last === 413) return { ok: false, error: RECEIPT_TOO_LARGE_ERROR }
    if (last === 415) return { ok: false, error: RECEIPT_TYPE_ERROR }
  }
  if (REFUSED.has(last)) {
    console.warn('receipt upload refused', last)
    return { ok: false, error: UPLOAD_REFUSED_ERROR }
  }
  return { ok: false, error: UPLOAD_FAILED_ERROR }
}

/**
 * Sends the signed proof. When the server answers that it has not got the receipt file (code receipt_missing), the
 * file is uploaded again and the proof sent once more.
 */
export async function attestWithReceipt(
  attest: () => Promise<AttestResponse>,
  reupload: () => Promise<UploadOutcome>,
): Promise<AttestResponse> {
  const first = await attest()
  if (first.ok || first.code !== 'receipt_missing') return first
  const uploaded = await reupload()
  if (!uploaded.ok) return { ok: false, error: uploaded.error }
  return attest()
}

/* ---------- The file on the phone ---------- */

/** A receipt file on the phone, ready to PUT: its type read from its bytes and its size checked. */
export interface ReceiptBody {
  uri: string
  type: ReceiptContentType
}

/** Reads the first bytes of the kept file for its type; the error to show when it cannot be kept. */
export async function receiptBody(uri: string): Promise<ReceiptBody | UiError> {
  const file = new File(uri)
  if ((file.size ?? 0) > MAX_RECEIPT_BYTES) return RECEIPT_TOO_LARGE_ERROR
  const handle = file.open(FileMode.ReadOnly)
  let head: Uint8Array
  try {
    head = await handle.readBytes(SNIFF_BYTES)
  } finally {
    handle.close()
  }
  const type = sniffReceipt(head)
  if (!type) return RECEIPT_TYPE_ERROR
  return { uri: file.uri, type }
}

/**
 * A receipt typed by hand is kept as the exact text its hash was made from, in a file in the cache (named by the
 * hash, so a later upload of the same text reuses it).
 */
export async function manualReceiptBody(text: string, hash: string): Promise<ReceiptBody | UiError> {
  const bytes = new TextEncoder().encode(text)
  if (!text.startsWith(MANUAL_RECEIPT_PREFIX) || bytes.length > MAX_MANUAL_RECEIPT_BYTES) return RECEIPT_TYPE_ERROR
  const file = new File(Paths.cache, `manual-receipt-${hash.slice(0, 16)}.txt`)
  if (!file.exists) file.create()
  await file.write(bytes)
  return { uri: file.uri, type: 'text/plain' }
}

/** PUTs the file to a storage upload link, straight from disk (it is never read into memory whole). */
export async function putReceipt(url: string, body: ReceiptBody): Promise<PutAnswer> {
  const res = await new File(body.uri).upload(url, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    headers: { 'Content-Type': body.type, 'x-upsert': 'true' },
  })
  return { status: res.status, body: res.body }
}
