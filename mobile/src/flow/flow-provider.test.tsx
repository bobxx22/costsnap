import { act, renderHook, waitFor } from '@testing-library/react-native'
import type { PropsWithChildren } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttestResponse, MatchOption, MatchResponse, ReadResponse, UploadResponse } from '../api/types'
import { candidates, receiptKyivDinner, valuation } from '../design/mocks'
import { loadProofs } from '../storage/proofs'
import { FlowProvider, useFlow } from './flow-provider'
import type { FlowAction, FlowState } from './flow-state'

const { PHOTO_HASH, SAMPLE_HASH, screens } = vi.hoisted(() => ({
  PHOTO_HASH: 'a'.repeat(64),
  SAMPLE_HASH: 'b'.repeat(64),
  // One test plays a change of screens that marks the signing as left but keeps "Saving the receipt…" in view.
  screens: { keepUploadWhenLeft: false },
}))

vi.mock('./flow-state', async (importOriginal) => {
  const real = await importOriginal<typeof import('./flow-state')>()
  const flowReducer = (state: FlowState, action: FlowAction) =>
    screens.keepUploadWhenLeft && action.type === 'leave-result' ? state : real.flowReducer(state, action)
  return { ...real, flowReducer }
})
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
const { keepReceipt } = await import('../receipt/files')
const { putReceipt } = await import('../receipt/upload')

/** Another photo, kept while the first one's signing may still be on its way. */
const SECOND_HASH = 'c'.repeat(64)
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

/** Sign tapped on the result while the receipt file is still on its way: the server's check of it waits. */
async function signWhileSaving(hook: Awaited<ReturnType<typeof photoReady>>, wallet: ReturnType<typeof signingWallet>) {
  let confirm: (res: UploadResponse) => void = () => {}
  vi.mocked(api.upload)
    .mockResolvedValueOnce({ ok: true, stored: false, uploadUrl: LINK })
    .mockImplementationOnce(() => new Promise((resolve) => (confirm = resolve)))
  let signed: Promise<unknown> = Promise.resolve()
  await act(async () => {
    signed = hook.result.current.sign(wallet)
  })
  expect(hook.result.current.state.signing).toBe('uploading')
  await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2))
  return { signed, confirm: (res: UploadResponse) => confirm(res) }
}

beforeEach(() => {
  vi.mocked(api.upload).mockReset()
  vi.mocked(api.attest).mockReset()
  vi.mocked(putReceipt).mockClear()
  screens.keepUploadWhenLeft = false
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

  for (const back of ['the same payment', 'the other payment'] as const) {
    it(`signs ${back} on a reopened result while the signing that was left still waits for the upload`, async () => {
      const index = back === 'the same payment' ? 0 : 1
      const hook = await photoReady([optionFor(PHOTO_HASH, false, 0), optionFor(PHOTO_HASH, false, 1)])
      vi.mocked(api.attest).mockResolvedValue(written)
      const wallet = signingWallet()
      const left = await signWhileSaving(hook, wallet)

      // Back to the list, then Lock rate again: the result opens with Sign enabled.
      await act(async () => {
        hook.result.current.leaveResult()
        if (index === 1) hook.result.current.select(candidates[1]!.payment.signature)
      })
      await act(async () => {
        hook.result.current.confirmSelection()
        hook.result.current.prepareUpload()
      })
      expect(hook.result.current.state.signing).toBe('idle')

      // Sign on the result in front: it waits for the same upload, and says so.
      let second: Promise<unknown> = Promise.resolve()
      await act(async () => {
        second = hook.result.current.sign(wallet)
      })
      expect(hook.result.current.state.signing).toBe('uploading')
      await act(async () => {
        left.confirm({ ok: true, stored: true })
        expect(await left.signed).toBeNull()
        expect(await second).toMatchObject({
          id: PROOF,
          fileStored: true,
          valuation: { payment: candidates[index]!.payment },
        })
      })
      // One upload, and one wallet request, for the text of the result in front.
      expect(api.upload).toHaveBeenCalledTimes(2)
      expect(wallet.signMessage).toHaveBeenCalledTimes(1)
      expect(wallet.signMessage).toHaveBeenCalledWith(
        new TextEncoder().encode(optionFor(PHOTO_HASH, false, index).attestation.message),
      )
      expect(api.attest).toHaveBeenCalledTimes(1)
      expect(hook.result.current.state.signing).toBe('idle')
    })
  }

  it('signs a new receipt while a signing that was left still uploads the one before, without touching its screen', async () => {
    const hook = await photoReady()
    vi.mocked(api.attest).mockResolvedValue(written)
    const wallet = signingWallet()
    const left = await signWhileSaving(hook, wallet)

    // Home, and a new photo read, matched and confirmed while the first file is still on its way.
    await act(async () => hook.result.current.leaveResult())
    vi.mocked(keepReceipt).mockResolvedValueOnce({ uri: 'file:///second.jpg', mime: 'image/jpeg', hash: SECOND_HASH })
    vi.mocked(api.match).mockResolvedValueOnce({ ok: true, options: [optionFor(SECOND_HASH)], suggested: null })
    let checkSecond: (res: UploadResponse) => void = () => {}
    vi.mocked(api.upload).mockImplementationOnce(() => new Promise((resolve) => (checkSecond = resolve)))
    await act(() => hook.result.current.beginWithFile('file:///second.jpg', 'image/jpeg', 'camera'))
    await act(async () => {
      await hook.result.current.read()
    })
    await act(() => hook.result.current.match(WALLET))
    await act(async () => hook.result.current.select(candidates[0]!.payment.signature))
    await act(async () => {
      hook.result.current.confirmSelection()
      hook.result.current.prepareUpload()
    })
    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(3))

    let second: Promise<unknown> = Promise.resolve()
    await act(async () => {
      second = hook.result.current.sign(wallet)
    })
    expect(hook.result.current.state.signing).toBe('uploading')

    // The first file is checked in: that signing stops, and leaves the new one's "Saving the receipt…" alone.
    await act(async () => {
      left.confirm({ ok: true, stored: true })
      expect(await left.signed).toBeNull()
    })
    expect(hook.result.current.state.signing).toBe('uploading')
    expect(wallet.signMessage).not.toHaveBeenCalled()

    await act(async () => {
      checkSecond({ ok: true, stored: true })
      expect(await second).toMatchObject({ id: PROOF, receiptHash: SECOND_HASH })
    })
    expect(wallet.signMessage).toHaveBeenCalledTimes(1)
    expect(wallet.signMessage).toHaveBeenCalledWith(
      new TextEncoder().encode(optionFor(SECOND_HASH).attestation.message),
    )
  })

  it('puts Sign back when a signing that was left still shows its upload and nothing newer is under way', async () => {
    screens.keepUploadWhenLeft = true
    const hook = await photoReady()
    const wallet = signingWallet()
    const left = await signWhileSaving(hook, wallet)
    await act(async () => hook.result.current.leaveResult())
    expect(hook.result.current.state.signing).toBe('uploading')
    await act(async () => {
      left.confirm({ ok: true, stored: true })
      expect(await left.signed).toBeNull()
    })
    expect(hook.result.current.state.signing).toBe('idle')
    expect(wallet.signMessage).not.toHaveBeenCalled()
  })

  it('asks the wallet for one proof at a time, also after the result of the first was left', async () => {
    const hook = await photoReady([optionFor(PHOTO_HASH, false, 0), optionFor(PHOTO_HASH, false, 1)])
    vi.mocked(api.upload).mockResolvedValue({ ok: true, stored: true })
    vi.mocked(api.attest).mockResolvedValue(written)
    let answer: (signature: Uint8Array) => void = () => {}
    const wallet = {
      address: WALLET,
      signMessage: vi.fn(() => new Promise<Uint8Array>((resolve) => (answer = resolve))),
    }
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = hook.result.current.sign(wallet)
    })
    await waitFor(() => expect(wallet.signMessage).toHaveBeenCalledTimes(1))

    // Back from the wallet without answering it, and the other payment picked and signed.
    await act(async () => {
      hook.result.current.leaveResult()
      hook.result.current.select(candidates[1]!.payment.signature)
    })
    await act(async () => {
      expect(await hook.result.current.sign(wallet)).toBeNull()
    })
    expect(wallet.signMessage).toHaveBeenCalledTimes(1)

    // The wallet answers the request it has: that proof is written as usual.
    await act(async () => {
      answer(new Uint8Array(64).fill(7))
      expect(await first).toMatchObject({ id: PROOF, valuation: { payment: candidates[0]!.payment } })
    })
    expect(api.attest).toHaveBeenCalledTimes(1)
  })

  for (const start of ['a shared file', 'the sample'] as const) {
    it(`goes on signing when ${start} cannot be opened while the receipt is saving`, async () => {
      const hook = await photoReady()
      vi.mocked(api.attest).mockResolvedValue(written)
      const wallet = signingWallet()
      const signing = await signWhileSaving(hook, wallet)

      // The new receipt cannot be kept: the app says so and stays on the result, which is still saving the receipt.
      vi.mocked(keepReceipt).mockRejectedValueOnce(new Error('cannot read the file'))
      await act(async () => {
        const begin =
          start === 'a shared file'
            ? hook.result.current.beginWithFile('content://unreadable/1', 'image/jpeg', 'file')
            : hook.result.current.beginSample()
        await expect(begin).rejects.toThrow('cannot read the file')
      })
      expect(hook.result.current.state.signing).toBe('uploading')

      await act(async () => {
        signing.confirm({ ok: true, stored: true })
        expect(await signing.signed).toMatchObject({ id: PROOF, receiptHash: PHOTO_HASH })
      })
      expect(wallet.signMessage).toHaveBeenCalledTimes(1)
      expect(hook.result.current.state.signing).toBe('idle')
    })
  }

  it('goes on reading when a shared file that cannot be opened arrives meanwhile', async () => {
    const hook = await renderHook(() => useFlow(), { wrapper })
    await act(() => hook.result.current.beginWithFile('file:///photo.jpg', 'image/jpeg', 'camera'))
    let asked = false
    let answer: (res: ReadResponse) => void = () => {}
    vi.mocked(api.read).mockImplementationOnce(() => {
      asked = true
      return new Promise((resolve) => (answer = resolve))
    })
    let reading: Promise<boolean> = Promise.resolve(false)
    await act(async () => {
      reading = hook.result.current.read()
    })
    await waitFor(() => expect(asked).toBe(true))

    vi.mocked(keepReceipt).mockRejectedValueOnce(new Error('cannot read the file'))
    await act(async () => {
      await expect(hook.result.current.beginWithFile('content://unreadable/1', 'image/jpeg', 'file')).rejects.toThrow()
    })
    await act(async () => {
      answer({ ok: true, fields: receiptKyivDinner })
      expect(await reading).toBe(true)
    })
    expect(hook.result.current.state.file?.uri).toBe('file:///photo.jpg')
    expect(hook.result.current.state.fields).toEqual(receiptKyivDinner)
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
