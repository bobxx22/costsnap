import { Directory, File, Paths } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import { getCalendars, getLocales } from 'expo-localization'
import { createHash } from 'react-native-quick-crypto'
import type { ReceiptFields } from '../design/contract'

/**
 * A receipt file kept on the phone. The proof carries only `hash`. A downscaled copy goes to the server once for
 * reading and is not kept there; the file itself goes to CostSnap's private storage before a proof is signed (see
 * upload.ts), so the file a proof names cannot be swapped afterwards.
 */
export interface ReceiptFile {
  uri: string
  mime: string
  /** SHA-256 of the file's bytes, hex. Dropping the same file on the proof page gives the same hash. */
  hash: string
}

const MAX_SIDE = 1600
/** PDFs go as they are; base64 adds a third, and the server takes 4.5 MB per request. */
export const MAX_PDF_BYTES = 3_200_000

export class FileTooLargeError extends Error {}

/** SHA-256 of bytes, hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex') as string
}

function extensionOf(mime: string): string {
  if (mime === 'application/pdf') return 'pdf'
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  return 'jpg'
}

/** Folders of the app's cache where the camera, the document picker and photo resizing leave copies. */
const CACHE_FOLDERS = ['Camera', 'DocumentPicker', 'ImageManipulator']

function remove(entry: File | Directory, what: string) {
  try {
    entry.delete()
  } catch (err) {
    console.warn(what, err)
  }
}

const pathOf = (uri: string) => decodeURI(uri.replace(/^file:\/*/, '/'))

/**
 * Copies the photo or file into the app's documents (named by its hash) and hashes it. Only the receipt in hand is
 * kept: once its copy is made, the files of earlier receipts are deleted, since nothing in the app opens them again
 * (the proof keeps only the hash, and a photo is offered to the gallery right after its proof), and so are the
 * copies the camera, the picker and photo resizing left in the cache.
 */
export async function keepReceipt(sourceUri: string, mime: string): Promise<ReceiptFile> {
  const source = new File(sourceUri)
  const bytes = await source.bytes()
  const hash = sha256Hex(bytes)
  const dir = new Directory(Paths.document, 'receipts')
  if (!dir.exists) dir.create({ intermediates: true })
  const name = `${hash}.${extensionOf(mime)}`
  const kept = new File(dir, name)
  if (!kept.exists) await source.copy(kept)

  for (const entry of dir.list()) if (entry instanceof File && entry.name !== name) remove(entry, 'old receipt')
  if (pathOf(source.uri).startsWith(pathOf(Paths.cache.uri))) remove(source, 'cached receipt')
  for (const folder of CACHE_FOLDERS) {
    const cached = new Directory(Paths.cache, folder)
    if (cached.exists) for (const entry of cached.list()) remove(entry, 'cached copy')
  }
  return { uri: kept.uri, mime, hash }
}

/** What goes to the server for reading: a downscaled JPEG for photos, the PDF as it is. */
export async function uploadPayload(file: ReceiptFile): Promise<{ mime: string; data: string }> {
  if (file.mime === 'application/pdf') {
    const pdf = new File(file.uri)
    if ((pdf.size ?? 0) > MAX_PDF_BYTES) throw new FileTooLargeError('PDF too large')
    return { mime: file.mime, data: await pdf.base64() }
  }
  const context = ImageManipulator.manipulate(file.uri)
  const rendered = await context.renderAsync()
  const scale = Math.min(1, MAX_SIDE / Math.max(rendered.width, rendered.height))
  const image =
    scale < 1
      ? await ImageManipulator.manipulate(file.uri)
          .resize({ width: Math.round(rendered.width * scale), height: Math.round(rendered.height * scale) })
          .renderAsync()
      : rendered
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.75, base64: true })
  // The downscaled copy exists only for this upload.
  remove(new File(saved.uri), 'upload copy')
  if (!saved.base64) throw new Error('The photo could not be prepared')
  return { mime: 'image/jpeg', data: saved.base64 }
}

/** The phone's IANA time zone. */
export function phoneTimeZone(): string {
  return getCalendars()[0]?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
}

/**
 * The text that stands for a receipt typed by hand without a file: its hash goes into the proof, and the text itself
 * is what CostSnap keeps, exactly as hashed (UTF-8).
 */
export function manualReceiptText(fields: ReceiptFields): string {
  const canonical = JSON.stringify([
    fields.date,
    fields.time,
    fields.timeZone,
    fields.amount,
    fields.currency,
    fields.merchant,
  ])
  return `costsnap manual receipt v1\n${canonical}`
}

/**
 * Fields for typing a receipt by hand: today, the phone's zone and currency as a start, marked to check, since a
 * wrong day or currency would search the wrong payments.
 */
export function blankFields(now: Date = new Date()): ReceiptFields {
  const zone = phoneTimeZone()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
  return {
    date: parts,
    time: null,
    timeZone: zone,
    amount: 0,
    currency: getLocales()[0]?.currencyCode ?? 'USD',
    merchant: null,
    unsure: ['date', 'currency'],
  }
}
