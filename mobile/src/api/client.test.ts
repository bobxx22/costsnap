import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountSignedIn, candidates, proofStored, valuation } from '../design/mocks'
import type { MatchOption, MatchResponse } from './types'

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test' } }))
const {
  api,
  checkedMatch,
  isProof,
  NETWORK_ERROR,
  OFFLINE_ERROR,
  onSessionExpired,
  SESSION_EXPIRED_ERROR,
  UNEXPECTED_ANSWER_ERROR,
} = await import('./client')

// Made-up options from the design's mock data.
const option: MatchOption = {
  candidate: { ...candidates[0]!, payment: { ...candidates[0]!.payment, explorerUrl: 'solana:pay?amount=1' } },
  valuation: { ...valuation, payment: { ...candidates[0]!.payment, explorerUrl: 'https://lookalike.example/tx' } },
  attestation: { message: 'CostSnap proof v1', token: 'seal' },
}

/** A stand-in for fetch: answers each call with the next status and JSON body, and records the requests. */
function serve(...answers: { status?: number; body: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!
    return {
      status: answer.status ?? 200,
      json: async () => {
        if (typeof answer.body === 'string') throw new SyntaxError('not JSON')
        return answer.body
      },
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

const headersOf = (init: RequestInit) => init.headers as Record<string, string>
const bodyOf = (init: RequestInit) => JSON.parse(String(init.body)) as unknown

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('checkedMatch', () => {
  it('makes explorer links on the phone from the payment signature', () => {
    const res = checkedMatch({ ok: true, options: [option], suggested: null })
    if (!res.ok) throw new Error('expected ok')
    const signature = option.candidate.payment.signature
    expect(res.options[0]!.candidate.payment.explorerUrl).toBe(`https://explorer.solana.com/tx/${signature}`)
    expect(res.options[0]!.valuation.payment.explorerUrl).toBe(`https://explorer.solana.com/tx/${signature}`)
  })

  it('turns an answer the screens cannot use into an error instead of a screen left loading', () => {
    const broken = [
      { ok: true, options: [{}], suggested: null },
      { ok: true, options: [{ ...option, attestation: undefined }], suggested: null },
      { ok: true, options: 'none', suggested: null },
      { ok: true, options: [option], suggested: 7 },
    ] as unknown as MatchResponse[]
    for (const res of broken) expect(checkedMatch(res)).toEqual({ ok: false, error: NETWORK_ERROR })
  })

  it('passes errors through as they are', () => {
    const error = { kind: 'limit' as const, message: 'x', retryable: false }
    expect(checkedMatch({ ok: false, error })).toEqual({ ok: false, error })
  })
})

describe('requests', () => {
  it('sends the install id and the app header, and no session on public calls', async () => {
    const calls = serve({ body: { ok: true, message: 'm', token: 't' } })
    await api.challenge('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')
    const { url, init } = calls[0]!
    expect(url).toBe('https://costsnap.test/api/auth/challenge')
    expect(init.method).toBe('POST')
    const headers = headersOf(init)
    expect(headers['content-type']).toBe('application/json')
    expect(headers['x-costsnap-device']).toMatch(/^[0-9a-f]{32}$/)
    expect(headers['x-costsnap-app']).toBe('CostSnap/1.1.0 (Android 16; google sdk_gphone64_x86_64; emulator)')
    expect(headers.authorization).toBeUndefined()
    expect(bodyOf(init)).toEqual({ wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' })
  })

  it('sends the session as a bearer token on signed-in calls', async () => {
    const calls = serve({ body: { ok: true, account: accountSignedIn } })
    const res = await api.me('v1.abc.def')
    expect(res).toEqual({ ok: true, account: accountSignedIn })
    expect(calls[0]!.url).toBe('https://costsnap.test/api/me')
    expect(headersOf(calls[0]!.init).authorization).toBe('Bearer v1.abc.def')
    expect(bodyOf(calls[0]!.init)).toEqual({})
  })

  it('ends a 401 as session_expired and tells the listeners which session it was', async () => {
    const expired = vi.fn()
    const stop = onSessionExpired(expired)
    serve({ status: 401, body: { ok: false, code: 'session_expired', error: SESSION_EXPIRED_ERROR } })
    const res = await api.proofs('v1.old.mac')
    expect(res).toEqual({ ok: false, code: 'session_expired', error: SESSION_EXPIRED_ERROR })
    expect(expired).toHaveBeenCalledWith('v1.old.mac')

    // Even a 401 without the envelope (a proxy in between) is a session to sign in again for.
    serve({ status: 401, body: 'Unauthorized' })
    expect(await api.telegramLink('v1.other.mac')).toEqual({
      ok: false,
      code: 'session_expired',
      error: SESSION_EXPIRED_ERROR,
    })
    expect(expired).toHaveBeenLastCalledWith('v1.other.mac')
    stop()
    serve({ status: 401, body: 'Unauthorized' })
    await api.me('v1.third.mac')
    expect(expired).toHaveBeenCalledTimes(2)
  })

  it('keeps the receipt_missing code and drops codes it does not know', async () => {
    const error = {
      kind: 'unknown',
      message: 'The receipt file has not reached CostSnap yet. Try again.',
      retryable: true,
    }
    serve({ status: 409, body: { ok: false, code: 'receipt_missing', error } })
    const req = { wallet: 'W', message: 'm', token: 't', signature: 's' }
    expect(await api.attest(req)).toEqual({ ok: false, code: 'receipt_missing', error })
    serve({ status: 400, body: { ok: false, code: 'made_up', error } })
    expect(await api.attest(req)).toEqual({ ok: false, error })
  })

  it('turns a broken error or an answer that is not JSON into a network error', async () => {
    serve({ status: 500, body: { ok: false, error: { message: 'no kind' } } })
    expect(await api.me('s')).toEqual({ ok: false, error: OFFLINE_ERROR })
    serve({ status: 502, body: '<html>' })
    expect(await api.me('s')).toEqual({ ok: false, error: OFFLINE_ERROR })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Network request failed')
      }),
    )
    expect(await api.me('s')).toEqual({ ok: false, error: OFFLINE_ERROR })
  })

  it('says the receipt is kept only on the calls about the receipt in hand', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Network request failed')
      }),
    )
    const receiptCalls = [
      api.read({ mime: 'image/jpeg', data: 'AAAA', timeZone: 'Europe/Kyiv' }),
      api.match({ wallet: 'W', receipt: valuation.receipt, receiptHash: 'a'.repeat(64), sample: false }),
      api.upload({ message: 'm', token: 't' }),
      api.attest({ wallet: 'W', message: 'm', token: 't', signature: 's' }),
    ]
    for (const res of await Promise.all(receiptCalls)) expect(res).toEqual({ ok: false, error: NETWORK_ERROR })
    const otherCalls = [
      api.challenge('W'),
      api.verify({ wallet: 'W', message: 'm', token: 't', signature: 's' }),
      api.me('s'),
      api.proofs('s'),
      api.proofFile('s', 'sig'),
      api.telegramLink('s'),
      api.telegramSettings('s', { autoSend: true }),
      api.telegramSend('s', 'sig'),
      api.identityStart('s'),
      api.export('s', { deliver: 'download' }),
    ]
    for (const res of await Promise.all(otherCalls)) {
      expect(res).toEqual({ ok: false, error: OFFLINE_ERROR })
      expect(res.ok ? '' : res.error.message).not.toMatch(/receipt/i)
    }
  })
})

describe('shape checks of the new answers', () => {
  /** A receipt call's answer it cannot use: told as a lost connection, the receipt is kept. */
  const unusable = { ok: false, error: NETWORK_ERROR }
  /** Any other call's answer it cannot use: the connection is not blamed. */
  const unexpected = { ok: false, error: UNEXPECTED_ANSWER_ERROR }

  it('upload: stored, or an https link to put the file to', async () => {
    const req = { message: 'm', token: 't' }
    serve({ body: { ok: true, stored: true } })
    expect(await api.upload(req)).toEqual({ ok: true, stored: true })
    const uploadUrl = 'https://x.supabase.co/storage/v1/object/upload/sign/costsnap-receipts/abc?token=t'
    serve({ body: { ok: true, stored: false, uploadUrl } })
    expect(await api.upload(req)).toEqual({ ok: true, stored: false, uploadUrl })
    for (const body of [
      { ok: true, stored: false, uploadUrl: 'http://x.supabase.co/upload' },
      { ok: true, stored: false },
      { ok: true, stored: 'yes' },
    ]) {
      serve({ body })
      expect(await api.upload(req)).toEqual(unusable)
    }
  })

  it('sign-in: a session and a whole account', async () => {
    const req = { wallet: 'W', message: 'm', token: 't', signature: 's' }
    const good = { ok: true, session: 'v1.a.b', expiresAt: '2027-01-13T00:00:00.000Z', account: accountSignedIn }
    serve({ body: good })
    expect(await api.verify(req)).toEqual(good)
    serve({ body: { ...good, account: { ...accountSignedIn, features: undefined } } })
    expect(await api.verify(req)).toEqual(unexpected)
    serve({ body: { ...good, session: '' } })
    expect(await api.verify(req)).toEqual(unexpected)
    serve({ body: { ok: true, message: 'm' } })
    expect(await api.challenge('W')).toEqual(unexpected)
  })

  it('account: identity statuses and Telegram fields are checked', async () => {
    const broken = [
      { ...accountSignedIn, identity: { ...accountSignedIn.identity, status: 'verified' } },
      { ...accountSignedIn, telegram: { linked: 'yes', username: null, autoSend: true } },
      { ...accountSignedIn, seeker: { member: '1234' } },
      { ...accountSignedIn, proofCount: null },
    ]
    for (const account of broken) {
      serve({ body: { ok: true, account } })
      expect(await api.me('s')).toEqual(unexpected)
    }
  })

  it('proofs: keeps the ones the screens can show, with explorer links made on the phone', async () => {
    const lookalike = {
      ...proofStored,
      id: 'p_02',
      receiptHash: 'c'.repeat(64),
      valuation: { ...valuation, payment: { ...valuation.payment, explorerUrl: 'https://lookalike.example' } },
    }
    const broken = { ...proofStored, id: 'p_03', receiptHash: 'not a hash' }
    serve({ body: { ok: true, proofs: [lookalike, broken, { id: 'p_04' }] } })
    const res = await api.proofs('s')
    if (!res.ok) throw new Error('expected ok')
    expect(res.proofs.map((p) => p.id)).toEqual(['p_02'])
    expect(res.proofs[0]!.valuation.payment.explorerUrl).toBe(
      `https://explorer.solana.com/tx/${valuation.payment.signature}`,
    )
    serve({ body: { ok: true, proofs: 'none' } })
    expect(await api.proofs('s')).toEqual(unexpected)
    expect(isProof(lookalike)).toBe(true)
    expect(isProof({ ...lookalike, fileStored: 'yes' })).toBe(false)
    expect(isProof({ ...lookalike, network: 'testnet' })).toBe(false)
  })

  it('proof file: an https link and its type', async () => {
    const good = { ok: true, url: 'https://x.supabase.co/f?token=1', contentType: 'image/jpeg', expiresAt: 'x' }
    serve({ body: good })
    expect(await api.proofFile('s', 'sig')).toEqual(good)
    serve({ body: { ...good, url: 'javascript:alert(1)' } })
    expect(await api.proofFile('s', 'sig')).toEqual(unexpected)
  })

  it('Telegram: only a t.me bot link with a start code is ever opened', async () => {
    const good = { ok: true, url: 'https://t.me/costsnap_bot?start=AbCdEfGhIjKlMnOpQrStUvWx', expiresAt: 'x' }
    serve({ body: good })
    expect(await api.telegramLink('s')).toEqual(good)
    for (const url of [
      'intent://scan/#Intent;scheme=zxing;end',
      'https://t.me.evil.example/costsnap_bot?start=abc',
      'https://t.me/costsnap_bot',
      'http://t.me/costsnap_bot?start=abc',
    ]) {
      serve({ body: { ...good, url } })
      expect(await api.telegramLink('s')).toEqual(unexpected)
    }
    const telegram = { linked: true, username: '@me', autoSend: false }
    serve({ body: { ok: true, telegram } })
    expect(await api.telegramSettings('s', { autoSend: false })).toEqual({ ok: true, telegram })
    serve({ body: { ok: true, telegram: { linked: true } } })
    expect(await api.telegramSettings('s', { unlink: true })).toEqual(unexpected)
    serve({ body: { ok: true, sent: true } })
    expect(await api.telegramSend('s', 'sig')).toEqual({ ok: true, sent: true })
    serve({ body: { ok: true } })
    expect(await api.telegramSend('s', 'sig')).toEqual(unexpected)
  })

  it('identity: an https link or none, with the check', async () => {
    const identity = { status: 'pending', testMode: true, updatedAt: null }
    serve({ body: { ok: true, url: 'https://verify.didit.me/session/abc', identity } })
    expect(await api.identityStart('s')).toEqual({ ok: true, url: 'https://verify.didit.me/session/abc', identity })
    serve({ body: { ok: true, url: null, identity: { ...identity, status: 'approved' } } })
    expect((await api.identityStart('s')).ok).toBe(true)
    serve({ body: { ok: true, url: 'costsnap://identity-done', identity } })
    expect(await api.identityStart('s')).toEqual(unexpected)
  })

  it('export: a count and an https link or none', async () => {
    serve({ body: { ok: true, count: 12, url: 'https://x.supabase.co/e.zip', expiresAt: '2026-12-14T01:00:00Z' } })
    expect((await api.export('s', { deliver: 'download' })).ok).toBe(true)
    serve({ body: { ok: true, count: 12, url: null, expiresAt: null } })
    expect((await api.export('s', { deliver: 'telegram' })).ok).toBe(true)
    serve({ body: { ok: true, count: '12', url: null, expiresAt: null } })
    expect(await api.export('s', { deliver: 'telegram' })).toEqual(unexpected)
  })
})

describe('read', () => {
  it('passes the hash of the kept file along', async () => {
    const calls = serve({ body: { ok: true, fields: valuation.receipt } })
    await api.read({ mime: 'image/jpeg', data: 'AAAA', timeZone: 'Europe/Kyiv', receiptHash: 'a'.repeat(64) })
    expect(bodyOf(calls[0]!.init)).toMatchObject({ receiptHash: 'a'.repeat(64) })
  })
})
