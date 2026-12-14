import { act, renderHook, waitFor } from '@testing-library/react-native'
import * as SecureStore from 'expo-secure-store'
import { fromUint8Array } from 'js-base64'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountNew, accountSignedIn } from '../design/mocks'

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const OTHER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const KEY = `costsnap.session.${WALLET}`

const { wallet } = vi.hoisted(() => ({
  wallet: {
    current: {
      account: undefined as { address: string; label: string } | undefined,
      signMessage: (async () => new Uint8Array(64)) as (message: Uint8Array) => Promise<Uint8Array>,
    },
  },
}))

vi.mock('@/constants/app-config', () => ({ AppConfig: { apiUrl: 'https://costsnap.test' } }))
vi.mock('@/components/seeker-wallet-provider', () => ({ useSeekerWallet: () => wallet.current }))

const { AccountProvider, SIGN_IN_MISMATCH, useAccount } = await import('./account-provider')
const { saveSession } = await import('./session')

/** The sign-in text as server/src/lib/session.ts writes it. */
const signInText = (address: string) =>
  [
    'CostSnap sign-in',
    `wallet: ${address}`,
    'nonce: AbCdEfGhIjKlMnOpQrStUv',
    'issued: 2026-12-14T00:00:00Z',
    'Signing this only signs you in to CostSnap. It moves no funds and costs nothing.',
  ].join('\n')

type Answer = { status?: number; body: unknown }
type Handler = (body: Record<string, unknown>, headers: Record<string, string>) => Answer | Promise<Answer>

/** The server: one handler per path (it may take its time); every request is recorded. */
function serve(routes: Record<string, Handler>) {
  const requests: { path: string; body: Record<string, unknown>; headers: Record<string, string> }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      const headers = init.headers as Record<string, string>
      requests.push({ path, body, headers })
      const handler = routes[path]
      const answer = handler ? await handler(body, headers) : { status: 404, body: 'Not found' }
      return { status: answer.status ?? 200, json: async () => answer.body }
    }),
  )
  return requests
}

/** A promise held until `open` is called. */
function gate() {
  let open: () => void = () => {}
  const held = new Promise<void>((resolve) => (open = resolve))
  return { held, open }
}

const SESSION = 'v1.eyJ3Ijoid2FsbGV0In0.mac'
const verified = { ok: true, session: SESSION, expiresAt: '2027-01-13T00:00:00.000Z', account: accountSignedIn }

const wrapper = ({ children }: PropsWithChildren) => <AccountProvider>{children}</AccountProvider>

beforeEach(async () => {
  await SecureStore.deleteItemAsync(KEY)
  wallet.current = {
    account: { address: WALLET, label: 'Wallet' },
    signMessage: vi.fn(async () => new Uint8Array(64).fill(9)),
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AccountProvider', () => {
  it('signs in: the wallet signs the sign-in text, the session is kept for this wallet', async () => {
    const requests = serve({
      '/api/auth/challenge': () => ({ body: { ok: true, message: signInText(WALLET), token: 'seal' } }),
      '/api/auth/verify': () => ({ body: verified }),
    })
    const hook = await renderHook(() => useAccount(), { wrapper })
    expect(hook.result.current.session).toBe('signed_out')
    let failure: unknown = 'not run'
    await act(async () => {
      failure = await hook.result.current.signIn()
    })
    expect(failure).toBeNull()
    expect(wallet.current.signMessage).toHaveBeenCalledWith(new TextEncoder().encode(signInText(WALLET)))
    const verify = requests.find((r) => r.path === '/api/auth/verify')!
    expect(verify.body).toEqual({
      wallet: WALLET,
      message: signInText(WALLET),
      token: 'seal',
      signature: fromUint8Array(new Uint8Array(64).fill(9)),
    })
    expect(hook.result.current.session).toBe('signed_in')
    expect(hook.result.current.account).toEqual(accountSignedIn)
    expect(JSON.parse((await SecureStore.getItemAsync(KEY))!)).toEqual({
      session: SESSION,
      expiresAt: verified.expiresAt,
    })
  })

  it('never signs a text that is not a sign-in for this wallet', async () => {
    serve({ '/api/auth/challenge': () => ({ body: { ok: true, message: signInText(OTHER), token: 'seal' } }) })
    const hook = await renderHook(() => useAccount(), { wrapper })
    let failure: unknown
    await act(async () => {
      failure = await hook.result.current.signIn()
    })
    expect(failure).toBe(SIGN_IN_MISMATCH)
    expect(wallet.current.signMessage).not.toHaveBeenCalled()
    expect(hook.result.current.session).toBe('signed_out')
  })

  it('stays signed out when the wallet declines', async () => {
    serve({ '/api/auth/challenge': () => ({ body: { ok: true, message: signInText(WALLET), token: 'seal' } }) })
    wallet.current.signMessage = vi.fn(async () => {
      throw Object.assign(new Error('declined'), { code: 'request-declined' })
    })
    const hook = await renderHook(() => useAccount(), { wrapper })
    let failure: unknown
    await act(async () => {
      failure = await hook.result.current.signIn()
    })
    expect(failure).toMatchObject({ kind: 'sign_rejected' })
    expect(hook.result.current.session).toBe('signed_out')
    expect(await SecureStore.getItemAsync(KEY)).toBeNull()
  })

  it('keeps no session when the wallet is disconnected while the sign-in is being checked', async () => {
    const verify = gate()
    const requests = serve({
      '/api/auth/challenge': () => ({ body: { ok: true, message: signInText(WALLET), token: 'seal' } }),
      '/api/auth/verify': async () => {
        await verify.held
        return { body: verified }
      },
      '/api/me': () => ({ body: { ok: true, account: accountSignedIn } }),
    })
    const hook = await renderHook(() => useAccount(), { wrapper })
    let signingIn: Promise<unknown> = Promise.resolve()
    await act(async () => {
      signingIn = hook.result.current.signIn()
    })
    await waitFor(() => expect(requests.some((r) => r.path === '/api/auth/verify')).toBe(true))
    expect(hook.result.current.session).toBe('signing_in')

    // Disconnect: signed out, then the wallet goes; only then does the server answer.
    await act(() => hook.result.current.signOut())
    wallet.current = { ...wallet.current, account: undefined }
    await hook.rerender({})
    await act(async () => {
      verify.open()
      expect(await signingIn).toBeNull()
    })
    expect(await SecureStore.getItemAsync(KEY)).toBeNull()
    expect(hook.result.current.session).toBe('signed_out')

    // The same wallet connects again: nothing signs it in without a new signature.
    wallet.current = { ...wallet.current, account: { address: WALLET, label: 'Wallet' } }
    await hook.rerender({})
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(hook.result.current.session).toBe('signed_out')
    expect(requests.some((r) => r.path === '/api/me')).toBe(false)
  })

  it('clears a session that was being written when the wallet signed out', async () => {
    serve({
      '/api/auth/challenge': () => ({ body: { ok: true, message: signInText(WALLET), token: 'seal' } }),
      '/api/auth/verify': () => ({ body: verified }),
    })
    const write = gate()
    const store = vi.mocked(SecureStore.setItemAsync)
    store.mockClear()
    const realWrite = store.getMockImplementation()!
    store.mockImplementationOnce(async (key, value) => {
      await write.held
      await realWrite(key, value)
    })
    const hook = await renderHook(() => useAccount(), { wrapper })
    let signingIn: Promise<unknown> = Promise.resolve()
    await act(async () => {
      signingIn = hook.result.current.signIn()
    })
    await waitFor(() => expect(store).toHaveBeenCalled())
    await act(() => hook.result.current.signOut())
    await act(async () => {
      write.open()
      expect(await signingIn).toBeNull()
    })
    expect(await SecureStore.getItemAsync(KEY)).toBeNull()
    expect(hook.result.current.session).toBe('signed_out')
  })

  it('signs in again with the kept session and loads the account with it', async () => {
    await saveSession(WALLET, { session: SESSION, expiresAt: '2099-01-01T00:00:00.000Z' })
    const requests = serve({ '/api/me': () => ({ body: { ok: true, account: accountNew } }) })
    const hook = await renderHook(() => useAccount(), { wrapper })
    await waitFor(() => expect(hook.result.current.account).toEqual(accountNew))
    expect(hook.result.current.session).toBe('signed_in')
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${SESSION}`)
  })

  it("shows nothing of one wallet's account to another wallet", async () => {
    await saveSession(WALLET, { session: SESSION, expiresAt: '2099-01-01T00:00:00.000Z' })
    serve({ '/api/me': () => ({ body: { ok: true, account: accountSignedIn } }) })
    const hook = await renderHook(() => useAccount(), { wrapper })
    await waitFor(() => expect(hook.result.current.account).toEqual(accountSignedIn))
    wallet.current = { ...wallet.current, account: { address: OTHER, label: 'Other' } }
    await hook.rerender({})
    expect(hook.result.current.session).toBe('signed_out')
    expect(hook.result.current.account).toBeNull()
  })

  it('ends the session on a 401 from any signed-in call', async () => {
    await saveSession(WALLET, { session: SESSION, expiresAt: '2099-01-01T00:00:00.000Z' })
    serve({
      '/api/me': () => ({ body: { ok: true, account: accountSignedIn } }),
      '/api/proofs': () => ({
        status: 401,
        body: {
          ok: false,
          code: 'session_expired',
          error: { kind: 'unknown', message: 'Sign in with your wallet again.', retryable: false },
        },
      }),
    })
    const hook = await renderHook(() => useAccount(), { wrapper })
    await waitFor(() => expect(hook.result.current.account).not.toBeNull())
    let res: unknown
    await act(async () => {
      res = await hook.result.current.loadProofs()
    })
    expect(res).toMatchObject({ ok: false, code: 'session_expired' })
    await waitFor(() => expect(hook.result.current.session).toBe('signed_out'))
    expect(hook.result.current.account).toBeNull()
    expect(await SecureStore.getItemAsync(KEY)).toBeNull()
  })

  it('answers signed-in calls without a session as the server would, without asking it', async () => {
    const requests = serve({})
    const hook = await renderHook(() => useAccount(), { wrapper })
    let res: unknown
    await act(async () => {
      res = await hook.result.current.exportProofs('download')
    })
    expect(res).toMatchObject({ ok: false, code: 'session_expired' })
    expect(requests).toHaveLength(0)
  })

  it('follows the Telegram and identity answers, and forgets the session on sign-out', async () => {
    await saveSession(WALLET, { session: SESSION, expiresAt: '2099-01-01T00:00:00.000Z' })
    const telegram = { linked: true, username: '@me', autoSend: false }
    const identity = { status: 'pending', testMode: true, updatedAt: '2026-12-14T00:00:00Z' }
    const requests = serve({
      '/api/me': () => ({ body: { ok: true, account: accountNew } }),
      '/api/telegram/settings': () => ({ body: { ok: true, telegram } }),
      '/api/identity/start': () => ({ body: { ok: true, url: 'https://verify.didit.me/session/x', identity } }),
    })
    const hook = await renderHook(() => useAccount(), { wrapper })
    await waitFor(() => expect(hook.result.current.account).toEqual(accountNew))
    await act(async () => {
      await hook.result.current.setTelegram({ autoSend: false })
    })
    expect(requests.at(-1)!.body).toEqual({ autoSend: false })
    expect(hook.result.current.account?.telegram).toEqual(telegram)
    await act(async () => {
      await hook.result.current.startIdentity()
    })
    expect(hook.result.current.account?.identity).toEqual(identity)
    await act(() => hook.result.current.signOut())
    expect(hook.result.current.session).toBe('signed_out')
    expect(await SecureStore.getItemAsync(KEY)).toBeNull()
  })
})
