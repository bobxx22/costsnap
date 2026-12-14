import { describe, expect, it, vi } from 'vitest'
import { NETWORK_ERROR } from '../api/client'
import type { AttestResponse, UploadResponse } from '../api/types'
import {
  attestWithReceipt,
  ensureUploaded,
  RECEIPT_TOO_LARGE_ERROR,
  RECEIPT_TYPE_ERROR,
  sniffReceipt,
  UPLOAD_FAILED_ERROR,
  UPLOAD_REFUSED_ERROR,
  type PutAnswer,
  type UploadOutcome,
} from './upload'

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test' } }))

const text = { message: 'CostSnap proof v1\n...', token: 'seal' }
const LINK = 'https://x.supabase.co/storage/v1/object/upload/sign/costsnap-receipts/abc?token=t'
const stored: UploadResponse = { ok: true, stored: true }
const link: UploadResponse = { ok: true, stored: false, uploadUrl: LINK }

/** The server's answers in order, and storage's answers to each PUT in order. */
function deps(answers: UploadResponse[], puts: (PutAnswer | Error)[] = []) {
  const upload = vi.fn(async () => answers.shift() ?? stored)
  const put = vi.fn(async (_url: string) => {
    const next = puts.shift() ?? { status: 200, body: '{"Key":"costsnap-receipts/abc"}' }
    if (next instanceof Error) throw next
    return next
  })
  return { upload, put }
}

describe('ensureUploaded', () => {
  it('needs no upload when the server already holds the file (or the sample)', async () => {
    const d = deps([stored])
    expect(await ensureUploaded(text, d)).toEqual({ ok: true, confirmed: false })
    expect(d.upload).toHaveBeenCalledWith(text)
    expect(d.put).not.toHaveBeenCalled()
  })

  it('puts the file to the link, then asks again until the server says stored', async () => {
    const d = deps([link, stored])
    expect(await ensureUploaded(text, d)).toEqual({ ok: true, confirmed: true })
    expect(d.put).toHaveBeenCalledWith(LINK)
    expect(d.upload).toHaveBeenCalledTimes(2)
  })

  it('leaves an object already in storage to the server to check', async () => {
    const duplicate = {
      status: 400,
      body: '{"statusCode":"409","error":"Duplicate","message":"The resource already exists"}',
    }
    const d = deps([link, stored], [duplicate])
    expect(await ensureUploaded(text, d)).toEqual({ ok: true, confirmed: true })
  })

  it('uploads again when the server threw a bad copy away and handed out a new link', async () => {
    const d = deps([link, { ...link, uploadUrl: `${LINK}2` }, stored])
    expect(await ensureUploaded(text, d)).toEqual({ ok: true, confirmed: true })
    expect(d.put.mock.calls.map(([url]) => url)).toEqual([LINK, `${LINK}2`])
  })

  it('stops with a clear error for a file storage refuses for its size or type', async () => {
    const tooLarge = { status: 400, body: '{"statusCode":"413","error":"Payload too large"}' }
    expect(await ensureUploaded(text, deps([link], [tooLarge]))).toEqual({ ok: false, error: RECEIPT_TOO_LARGE_ERROR })
    const wrongType = { status: 415, body: 'unsupported' }
    expect(await ensureUploaded(text, deps([link], [wrongType]))).toEqual({ ok: false, error: RECEIPT_TYPE_ERROR })
  })

  it('says so when storage cannot be reached, and gives up after a few rounds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await ensureUploaded(text, deps([link], [new Error('timeout')]))).toEqual({
      ok: false,
      error: NETWORK_ERROR,
    })
    warn.mockRestore()
    const d = deps([link, link, link, link])
    expect(await ensureUploaded(text, d)).toEqual({ ok: false, error: UPLOAD_FAILED_ERROR })
    expect(d.put).toHaveBeenCalledTimes(3)
    // The last PUT is asked about too.
    expect(d.upload).toHaveBeenCalledTimes(4)
  })

  it('asks once more after the last PUT, so a file that arrived with it is seen', async () => {
    const outage = { status: 503, body: 'Service Unavailable' }
    const d = deps([link, link, link, stored], [outage, outage, { status: 200, body: '{}' }])
    expect(await ensureUploaded(text, d)).toEqual({ ok: true, confirmed: true })
    expect(d.put).toHaveBeenCalledTimes(3)
    expect(d.upload).toHaveBeenCalledTimes(4)
  })

  it('does not blame the connection when storage keeps refusing the file', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const refusals: PutAnswer[] = [
      { status: 400, body: '{"statusCode":"403","error":"Unauthorized","message":"row-level security"}' },
      { status: 400, body: '{"statusCode":"400","error":"InvalidJWT","message":"invalid token"}' },
      { status: 401, body: 'Unauthorized' },
    ]
    for (const refusal of refusals) {
      const d = deps([link, link, link, link], [refusal, refusal, refusal])
      const outcome = await ensureUploaded(text, d)
      expect(outcome).toEqual({ ok: false, error: UPLOAD_REFUSED_ERROR })
      expect(d.upload).toHaveBeenCalledTimes(4)
    }
    expect(UPLOAD_REFUSED_ERROR.kind).not.toBe('network')
    expect(UPLOAD_REFUSED_ERROR.message).not.toMatch(/connection/i)
    // Refused, then a passing outage at the end: that may well be the connection.
    const d = deps([link, link, link, link], [refusals[0]!, refusals[0]!, { status: 502, body: 'Bad Gateway' }])
    expect(await ensureUploaded(text, d)).toEqual({ ok: false, error: UPLOAD_FAILED_ERROR })
    warn.mockRestore()
  })

  it("passes the server's own errors through", async () => {
    const error = { kind: 'unknown' as const, message: 'This proof was prepared too long ago.', retryable: false }
    expect(await ensureUploaded(text, deps([{ ok: false, error }]))).toEqual({ ok: false, error })
  })
})

describe('attestWithReceipt', () => {
  const written: AttestResponse = {
    ok: true,
    signature: 'sig',
    network: 'mainnet',
    verifyUrl: 'https://costsnap.test/p/sig',
    createdAt: '2026-12-14T00:00:00Z',
  }
  const missing: AttestResponse = {
    ok: false,
    code: 'receipt_missing',
    error: { kind: 'unknown', message: 'The receipt file has not reached CostSnap yet. Try again.', retryable: true },
  }
  const uploaded: UploadOutcome = { ok: true, confirmed: true }

  it('sends once when the server holds the file', async () => {
    const attest = vi.fn(async () => written)
    const reupload = vi.fn(async () => uploaded)
    expect(await attestWithReceipt(attest, reupload)).toBe(written)
    expect(reupload).not.toHaveBeenCalled()
  })

  it('uploads again on receipt_missing and retries once', async () => {
    const attest = vi.fn<() => Promise<AttestResponse>>().mockResolvedValueOnce(missing).mockResolvedValueOnce(written)
    const reupload = vi.fn(async () => uploaded)
    expect(await attestWithReceipt(attest, reupload)).toBe(written)
    expect(reupload).toHaveBeenCalledTimes(1)
    expect(attest).toHaveBeenCalledTimes(2)
  })

  it('retries only once, and not at all when the upload fails', async () => {
    const attest = vi.fn(async () => missing)
    expect(await attestWithReceipt(attest, async () => uploaded)).toBe(missing)
    expect(attest).toHaveBeenCalledTimes(2)

    const failed = vi.fn(async () => missing)
    const outcome: UploadOutcome = { ok: false, error: NETWORK_ERROR }
    expect(await attestWithReceipt(failed, async () => outcome)).toEqual({ ok: false, error: NETWORK_ERROR })
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('does not upload for any other error', async () => {
    const limit: AttestResponse = { ok: false, error: { kind: 'limit', message: 'x', retryable: false } }
    const reupload = vi.fn(async () => uploaded)
    expect(await attestWithReceipt(async () => limit, reupload)).toBe(limit)
    expect(reupload).not.toHaveBeenCalled()
  })
})

describe('sniffReceipt', () => {
  const bytes = (...parts: (string | number[])[]) =>
    new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? Array.from(p, (c) => c.charCodeAt(0)) : p)))
  const ftyp = (brand: string, ...compatible: string[]) =>
    bytes([0, 0, 0, 16 + 4 * compatible.length], 'ftyp', brand, [0, 0, 0, 0], ...compatible)

  it('reads the type from the first bytes, as the server does', () => {
    expect(sniffReceipt(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffReceipt(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffReceipt(bytes('RIFF', [1, 2, 3, 4], 'WEBPVP8 '))).toBe('image/webp')
    // The major brand first, then the compatible ones, in the server's order.
    expect(sniffReceipt(ftyp('heic'))).toBe('image/heic')
    expect(sniffReceipt(ftyp('mif1', 'heic'))).toBe('image/heif')
    expect(sniffReceipt(ftyp('avis', 'msf1', 'hevc'))).toBe('image/heif')
    expect(sniffReceipt(ftyp('isom', 'heix'))).toBe('image/heic')
    expect(sniffReceipt(bytes('%PDF-1.7\n'))).toBe('application/pdf')
    expect(sniffReceipt(bytes([0xef, 0xbb, 0xbf], '%PDF-1.4'))).toBe('application/pdf')
    expect(sniffReceipt(bytes('costsnap manual receipt v1\n["2026-12-10",null,"Europe/Kyiv",1,"UAH","%PDF-"]'))).toBe(
      'text/plain',
    )
  })

  it('refuses what the server does not keep', () => {
    expect(sniffReceipt(bytes('GIF89a'))).toBeNull()
    expect(sniffReceipt(ftyp('avif'))).toBeNull()
    expect(sniffReceipt(bytes('hello'))).toBeNull()
    expect(sniffReceipt(new Uint8Array())).toBeNull()
  })
})
