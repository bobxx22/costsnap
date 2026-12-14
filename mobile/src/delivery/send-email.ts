import { Directory, File, Paths } from 'expo-file-system'
import * as MailComposer from 'expo-mail-composer'
import { Share } from 'react-native'
import type { ProofFileResponse } from '../api/types'
import type { Proof } from '../design/contract'
import { sha256Hex } from '../receipt/files'
import { emailRecipients } from '../settings/email'
import type { KeptProof } from '../storage/proofs'
import { proofEmailBody, proofEmailSubject } from './proof-email'

/** Names keepReceipt gives the receipt in hand: "<sha256>.<ext>" in the app's documents. */
const KEPT_EXTENSIONS = ['jpg', 'png', 'webp', 'pdf']

/** The receipt file still kept on this phone for a proof, if its name says it is the one the proof names. */
export function keptReceiptUri(receiptHash: string): string | null {
  const dir = new Directory(Paths.document, 'receipts')
  if (!/^[0-9a-f]{64}$/.test(receiptHash) || !dir.exists) return null
  for (const ext of KEPT_EXTENSIONS) {
    const file = new File(dir, `${receiptHash}.${ext}`)
    if (file.exists) return file.uri
  }
  return null
}

function extensionOf(contentType: string): string {
  if (contentType === 'application/pdf') return 'pdf'
  if (contentType === 'image/png') return 'png'
  if (contentType === 'image/webp') return 'webp'
  if (contentType === 'image/heic' || contentType === 'image/heif') return 'heic'
  if (contentType === 'text/plain') return 'txt'
  return 'jpg'
}

/**
 * Downloads the receipt file of a proof from the link the server gave, into the cache, where only the file of the
 * latest email is kept. Kept only when its SHA-256 is the proof's: a file that does not match is never attached.
 */
export async function downloadReceipt(link: Extract<ProofFileResponse, { ok: true }>, receiptHash: string) {
  const dir = new Directory(Paths.cache, 'receipt-files')
  if (dir.exists) {
    for (const entry of dir.list()) {
      try {
        entry.delete()
      } catch (err) {
        console.warn('old receipt copy', err)
      }
    }
  } else {
    dir.create({ intermediates: true })
  }
  const target = new File(dir, `receipt-${receiptHash.slice(0, 8)}.${extensionOf(link.contentType)}`)
  const file = await File.downloadFileAsync(link.url, target, { idempotent: true })
  if (sha256Hex(await file.bytes()) === receiptHash) return file.uri
  file.delete()
  return null
}

/**
 * The receipt file to attach to a proof's email: the one kept on this phone, else the one CostSnap holds (through
 * `link`, for a signed-in wallet's own proofs), else none. Either way only a file whose SHA-256 is the proof's.
 */
export async function receiptAttachment(
  proof: Proof,
  link: (() => Promise<ProofFileResponse>) | null,
): Promise<string | null> {
  try {
    const kept = keptReceiptUri(proof.receiptHash)
    if (kept && sha256Hex(await new File(kept).bytes()) === proof.receiptHash) return kept
  } catch (err) {
    console.warn('kept receipt', err)
  }
  if (!link) return null
  try {
    const res = await link()
    return res.ok ? await downloadReceipt(res, proof.receiptHash) : null
  } catch (err) {
    console.warn('receipt download', err)
    return null
  }
}

/**
 * Opens an email with the proof: to the saved address, with the receipt file attached when there is one. Without a
 * mail app, the share sheet gets the text instead.
 */
export async function emailProof(proof: KeptProof, to: string, attachment: string | null): Promise<'mail' | 'share'> {
  const subject = proofEmailSubject(proof)
  if (await MailComposer.isAvailableAsync().catch(() => false)) {
    await MailComposer.composeAsync({
      recipients: emailRecipients(to),
      subject,
      body: proofEmailBody(proof, attachment !== null),
      attachments: attachment ? [attachment] : [],
    })
    return 'mail'
  }
  await Share.share({ title: subject, message: proofEmailBody(proof, false) })
  return 'share'
}
