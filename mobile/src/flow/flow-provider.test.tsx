import { act, renderHook, waitFor } from '@testing-library/react-native'
import type { PropsWithChildren } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttestResponse, MatchOption, MatchResponse, UploadResponse } from '../api/types'
import { candidates, receiptKyivDinner, valuation } from '../design/mocks'
import { loadProofs } from '../storage/proofs'
import { FlowProvider, useFlow } from './flow-provider'

const { PHOTO_HASH, SAMPLE_HASH } = vi.hoisted(() => ({ PHOTO_HASH: 'a'.repeat(64), SAMPLE_HASH: 'b'.repeat(64) }))

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test', demoPayer: false } }))
vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/client')>()
  return { ...real, api: { read: vi.fn(), match: vi.fn(), upload: vi.fn(), attest: vi.fn() } }
})
vi.mock('../receipt/files', async (importOriginal) => {
  const real = await importOriginal<typeof import('../receipt/files')>()
  return {
    ...real,
    // The photo is "kept" as it is; its hash is made up.
    keepReceipt: vi.fn(async (uri: string, mime: string) => ({
      uri,
      mime,
      hash: uri.includes('sample') ? SAMPLE_HASH : PHOTO_HASH,
    })),
    uploadPayload: vi.fn(async () => ({ mime: 'image/jpeg', data: 'AAAA' })),
  }
})
vi.mock('../receipt/upload', async (importOriginal) => {
  const real = await importOriginal<typeof import('../receipt/upload')>()
  return {
    ...real,
    receiptBody: vi.fn(async (uri: string) => ({ uri, type: 'image/jpeg' })),
    putReceipt: vi.fn(async () => ({ status: 200, body: '{}' })),
  }
})

const { api } = await import('../api/client')
const { putReceipt } = await import('../receipt/upload')

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const PROOF = '4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn'
const LINK = 'https://x.supabase.co/storage/v1/object/upload/sign/costsnap-receipts/aaa?token=t'

/** A prepared text as the server writes it (server/src/lib/attestation.ts), for this wallet and receipt. */
function proofText(hash: string, payment: string, sample: boolean) {
  return [
    'CostSnap proof v1',
    `signer: ${WALLET}`,
    `receipt sha256: ${hash}`,
    'receipt total: 1840.00 UAH 2026-12-10 21:14 Europe/Kyiv',
    `payment: ${payment}`,
    'paid: 44.37 USDC 2026-12-10T19:17:42Z',
    'rate: 41.49 UAH 2026-12-10T19:15:00Z 5m',
    'value: 1840.91 UAH',
    ...(sample ? ['sample: yes'] : []),
    'issued: 2026-12-14T00:00:00Z',
  ].join('\n')
}

/** The prepared option for one of the mock payments (the first by default). */
function optionFor(hash: string, sample = false, index = 0): MatchOption {
  const payment = candidates[index]!.payment
  return {
    candidate: candidates[index]!,
    valuation: { ...valuation, payment },
    attestation: { message: proofText(hash, payment.signature, sample), token: 'seal' },
  }
}

const written: AttestResponse = {
  ok: true,
  signature: PROOF,
  network: 'mainnet',
  verifyUrl: `https://costsnap.test/p/${PROOF}`,
  createdAt: '2026-12-14T00:01:00Z',
}

const signingWallet = () => ({ address: WALLET, signMessage: vi.fn(async () => new Uint8Array(64).fill(7)) })

const wrapper = ({ children }: PropsWithChildren) => <FlowProvider>{children}</FlowProvider>

/** A photo matched and its first option selected, ready to sign. */
async function photoReady(options: MatchOption[] = [optionFor(PHOTO_HASH)]) {
  vi.mocked(api.read).mockResolvedValue({ ok: true, fields: receiptKyivDinner })
  vi.mocked(api.match).mockResolvedValue({ ok: true, options, suggested: null })
  const hook = await renderHook(() => useFlow(), { wrapper })
  await act(() => hook.result.current.beginWithFile('file:///photo.jpg', 'image/jpeg', 'camera'))
  await act(async () => {
    await hook.result.current.read()
  })
  await act(() => hook.result.current.match(WALLET))
  await act(async () => hook.result.current.select(candidates[0]!.payment.signature))
  return hook
}

beforeEach(() => {
  vi.mocked(api.upload).mockReset()
  vi.mocked(api.attest).mockReset()
  vi.mocked(putReceipt).mockClear()
})

describe('FlowProvider', () => {
  it('sends the hash of the kept photo with the reading', async () => {
    await photoReady()
    expect(vi.mocked(api.read).mock.calls[0]![0]).toMatchObject({ receiptHash: PHOTO_HASH, timeZone: 'Europe/Kyiv' })
  })

  it('looks up a pasted transaction, and goes back to the search around the receipt time', async () => {
    const hook = await photoReady()
    const pasted = candidates[1]!.payment.signature
    await act(() => hook.result.current.lookUpPayment(WALLET, ` ${pasted} `))
    expect(hook.result.current.state.pastedSignature).toBe(pasted)
    expect(vi.mocked(api.match).mock.lastCall![0]).toMatchObject({ paymentSignature: pasted, receiptHash: PHOTO_HASH })
    await act(() => hook.result.current.lookUpPayment(WALLET, null))
    expect(hook.result.current.state.pastedSignature).toBeNull()
    expect(vi.mocked(api.match).mock.lastCall![0]).not.toHaveProperty('paymentSignature')
  })

  it('uploads the photo before the wallet is asked, and marks the proof as held', async () => {
    const hook = await photoReady()
    // The result screen starts the upload; the server hands out a link, then confirms the file.
    let confirm: (res: UploadResponse) => void = () => {}
    vi.mocked(api.upload)
      .mockResolvedValueOnce({ ok: true, stored: false, uploadUrl: LINK })
      .mockImplementationOnce(() => new Promise((resolve) => (confirm = resolve)))
    vi.mocked(api.attest).mockResolvedValue(written)
    await act(async () => {
      hook.result.current.confirmSelection()
      hook.result.current.prepareUpload()
    })
    await waitFor(() => expect(putReceipt).toHaveBeenCalledWith(LINK, { uri: 'file:///photo.jpg', type: 'image/jpeg' }))
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2))

    const wallet = signingWallet()
    let signed: Promise<unknown> = Promise.resolve()
    await act(async () => {
      signed = hook.result.current.sign(wallet)
    })
    // The check of the file is still going on: the wallet waits.
    expect(hook.result.current.state.signing).toBe('uploading')
    expect(wallet.signMessage).not.toHaveBeenCalled()
    await act(async () => {
      confirm({ ok: true, stored: true })
      await signed
    })
    expect(wallet.signMessage).toHaveBeenCalledTimes(1)
    expect(api.upload).toHaveBeenCalledTimes(2)
    expect(hook.result.current.state.signing).toBe('idle')
    const [saved] = await loadProofs()
    // The text had no sample line: the proof is not worded as a sample later, whatever its merchant says.
    expect(saved).toMatchObject({ id: PROOF, signer: WALLET, fileStored: true, sample: false })
  })

  it('starts the upload on arrival only for the payment the person confirmed on the match screen', async () => {
    const hook = await photoReady([optionFor(PHOTO_HASH, false, 0), optionFor(PHOTO_HASH, false, 1)])
    vi.mocked(api.upload).mockResolvedValue({ ok: true, stored: true })
    // A result opened without the confirmation (a link from outside) uploads nothing.
    await act(async () => hook.result.current.prepareUpload())
    // Choosing another payment spends the confirmation.
    await act(async () => hook.result.current.confirmSelection())
    await act(async () => hook.result.current.select(candidates[1]!.payment.signature))
    await act(async () => hook.result.current.prepareUpload())
    expect(api.upload).not.toHaveBeenCalled()
    await act(async () => {
      hook.result.current.confirmSelection()
      hook.result.current.prepareUpload()
    })
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.upload).mock.calls[0]![0].message).toBe(optionFor(PHOTO_HASH, false, 1).attestation.message)
  })

  it('does not ask the wallet for a payment the person left while the receipt was on its way', async () => {
    const hook = await photoReady([optionFor(PHOTO_HASH, false, 0), optionFor(PHOTO_HASH, false, 1)])
    let confirm: (res: UploadResponse) => void = () => {}
    vi.mocked(api.upload)
      .mockResolvedValueOnce({ ok: true, stored: false, uploadUrl: LINK })
      .mockImplementationOnce(() => new Promise((resolve) => (confirm = resolve)))
    vi.mocked(api.attest).mockResolvedValue(written)
    const wallet = signingWallet()
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = hook.result.current.sign(wallet)
    })
    expect(hook.result.current.state.signing).toBe('uploading')
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2))

    // Back to the list, and the other payment picked.
    await act(async () => {
      hook.result.current.leaveResult()
      hook.result.current.select(candidates[1]!.payment.signature)
    })
    expect(hook.result.current.state.signing).toBe('idle')
    await act(async () => {
      confirm({ ok: true, stored: true })
      expect(await first).toBeNull()
    })
    expect(wallet.signMessage).not.toHaveBeenCalled()
    expect(hook.result.current.state.signing).toBe('idle')

    // The payment now on screen is signed as usual, with its own text.
    let proof: unknown
    await act(async () => {
      proof = await hook.result.current.sign(wallet)
    })
    expect(wallet.signMessage).toHaveBeenCalledTimes(1)
    expect(wallet.signMessage).toHaveBeenCalledWith(
      new TextEncoder().encode(optionFor(PHOTO_HASH, false, 1).attestation.message),
    )
    expect(proof).toMatchObject({ id: PROOF, valuation: { payment: candidates[1]!.payment } })
  })

  it('stops before the wallet when the result is closed while the receipt is saving', async () => {
    const hook = await photoReady()
    let confirm: (res: UploadResponse) => void = () => {}
    vi.mocked(api.upload).mockImplementationOnce(() => new Promise((resolve) => (confirm = resolve)))
    const wallet = signingWallet()
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = hook.result.current.sign(wallet)
    })
    expect(hook.result.current.state.signing).toBe('uploading')
    // Back to Home: the screen no longer shows the upload, and no wallet prompt comes later.
    await act(async () => hook.result.current.leaveResult())
    expect(hook.result.current.state.signing).toBe('idle')
    await act(async () => {
      confirm({ ok: true, stored: true })
      expect(await first).toBeNull()
    })
    expect(wallet.signMessage).not.toHaveBeenCalled()
    expect(api.attest).not.toHaveBeenCalled()
    expect(hook.result.current.state.signing).toBe('idle')
  })

  it('signs once when Sign is tapped twice', async () => {
    const hook = await photoReady()
    vi.mocked(api.upload).mockResolvedValue({ ok: true, stored: true })
    vi.mocked(api.attest).mockResolvedValue(written)
    const wallet = signingWallet()
    let results: unknown[] = []
    await act(async () => {
      results = await Promise.all([hook.result.current.sign(wallet), hook.result.current.sign(wallet)])
    })
    expect(wallet.signMessage).toHaveBeenCalledTimes(1)
    expect(api.attest).toHaveBeenCalledTimes(1)
    expect(results.filter((r) => r !== null)).toHaveLength(1)
  })

  it('uploads again and sends once more when the server says the file is missing', async () => {
    const hook = await photoReady()
    vi.mocked(api.upload).mockResolvedValue({ ok: true, stored: true })
    vi.mocked(api.attest)
      .mockResolvedValueOnce({
        ok: false,
        code: 'receipt_missing',
        error: {
          kind: 'unknown',
          message: 'The receipt file has not reached CostSnap yet. Try again.',
          retryable: true,
        },
      })
      .mockResolvedValueOnce(written)
    const wallet = signingWallet()
    let proof: unknown
    await act(async () => {
      proof = await hook.result.current.sign(wallet)
    })
    expect(proof).toMatchObject({ signer: WALLET })
    // "Stored" at the first ask proves nothing about where: the proof does not claim the file is held.
    expect(proof).not.toHaveProperty('fileStored')
    expect(api.attest).toHaveBeenCalledTimes(2)
    expect(api.upload).toHaveBeenCalledTimes(2)
    // The wallet signs once; the same signed text is sent again.
    expect(wallet.signMessage).toHaveBeenCalledTimes(1)
  })

  it('does not ask the wallet when the file cannot be saved', async () => {
    const hook = await photoReady()
    const error = { kind: 'network' as const, message: 'Receipt storage cannot be reached right now.', retryable: true }
    vi.mocked(api.upload).mockResolvedValue({ ok: false, error })
    const wallet = signingWallet()
    await act(async () => {
      expect(await hook.result.current.sign(wallet)).toBeNull()
    })
    expect(wallet.signMessage).not.toHaveBeenCalled()
    expect(hook.result.current.state.signing).toBe('error')
    expect(hook.result.current.state.signError).toEqual(error)
  })

  it('needs no upload for the sample: the judge path works without one', async () => {
    vi.mocked(api.match).mockResolvedValue({
      ok: true,
      options: [optionFor(SAMPLE_HASH, true)],
      suggested: candidates[0]!.payment.signature,
    } satisfies MatchResponse)
    vi.mocked(api.attest).mockResolvedValue(written)
    const hook = await renderHook(() => useFlow(), { wrapper })
    await act(() => hook.result.current.beginSample())
    await act(() => hook.result.current.match(WALLET))
    await act(async () => hook.result.current.prepareUpload())
    const wallet = signingWallet()
    let proof: unknown
    await act(async () => {
      proof = await hook.result.current.sign(wallet)
    })
    expect(api.upload).not.toHaveBeenCalled()
    expect(putReceipt).not.toHaveBeenCalled()
    // Its text says sample: the proof keeps that, so it is worded as one later on.
    expect(proof).toMatchObject({ receiptHash: SAMPLE_HASH, signer: WALLET, sample: true })
    // The sample's file is public and never uploaded: the proof does not say CostSnap holds it.
    expect(proof).not.toHaveProperty('fileStored')
  })
})
