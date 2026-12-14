import { fromUint8Array } from 'js-base64'
import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { api, onSessionExpired, SESSION_EXPIRED_ERROR } from '../api/client'
import type {
  ApiResult,
  ExportRequest,
  ExportResponse,
  IdentityStartResponse,
  ProofFileResponse,
  ProofsResponse,
  TelegramLinkResponse,
  TelegramSendResponse,
  TelegramSettingsRequest,
  TelegramSettingsResponse,
} from '../api/types'
import type { Account, Proof, SettingsScreenProps, UiError } from '../design/contract'
import { walletError } from '../flow/errors'
import { clearSession, loadSession, saveSession } from './session'
import { signInTextProblem } from './sign-in-text'

/**
 * The account of the connected wallet on the CostSnap server: signing in with the wallet (a text that moves no funds),
 * the session that follows (kept per wallet in secure storage), and the signed-in calls. A 401 on any of them ends the
 * session on this phone too.
 */

export type SessionState = SettingsScreenProps['session']

export interface AccountContextValue {
  session: SessionState
  /** Null until signed in and loaded. */
  account: Account | null
  /** Signs in with the connected wallet. Resolves the error to show, or null (also when signed out meanwhile). */
  signIn: () => Promise<UiError | null>
  /** Loads the account again. Resolves the error to show, or null. */
  refresh: () => Promise<UiError | null>
  /** Forgets the session of the connected wallet on this phone; a sign-in still under way keeps nothing. */
  signOut: () => Promise<void>
  linkTelegram: () => Promise<TelegramLinkResponse>
  /** Changes Telegram delivery or unlinks the chat; the account follows the answer. */
  setTelegram: (req: TelegramSettingsRequest) => Promise<TelegramSettingsResponse>
  sendTelegram: (proof: string) => Promise<TelegramSendResponse>
  /** Starts a passport or ID check; the account's identity follows the answer. */
  startIdentity: () => Promise<IdentityStartResponse>
  exportProofs: (deliver: ExportRequest['deliver']) => Promise<ExportResponse>
  /** The wallet's proofs the server holds; kept so a proof opened from the list can be shown. */
  loadProofs: () => Promise<ProofsResponse>
  /** A proof from the last list the server sent, if it had this id. */
  remoteProof: (id: string) => Proof | undefined
  proofFile: (proof: string) => Promise<ProofFileResponse>
}

const AccountContext = createContext<AccountContextValue>({} as AccountContextValue)

export function useAccount() {
  return useContext(AccountContext)
}

export const SIGN_IN_MISMATCH: UiError = {
  kind: 'unknown',
  message: 'The sign-in text from CostSnap does not look right, so it was not signed. Try again later.',
  retryable: true,
}

export const NOT_CONNECTED: UiError = {
  kind: 'unknown',
  message: 'Connect a wallet on the home screen first.',
  retryable: false,
}

const ACCOUNT_UNREADABLE: UiError = {
  kind: 'unknown',
  message: 'Your account could not be loaded. Try again.',
  retryable: true,
}

interface State {
  /** The wallet this state belongs to; for any other wallet the app is signed out. */
  wallet: string | null
  session: SessionState
  token: string | null
  account: Account | null
}

const SIGNED_OUT: State = { wallet: null, session: 'signed_out', token: null, account: null }

const signedOut = (wallet: string | null): State => ({ ...SIGNED_OUT, wallet })

const utf8 = new TextEncoder()

export function AccountProvider({ children }: PropsWithChildren) {
  const wallet = useSeekerWallet()
  const address = wallet.account?.address ?? null
  const [stored, setState] = useState<State>(SIGNED_OUT)
  // What the screens see belongs to the wallet connected now; a state left from another wallet reads as signed out.
  const state = stored.wallet === address ? stored : signedOut(address)

  // Actions read the latest committed values; the refs are updated after each commit, never during render.
  const ref = useRef(state)
  const walletRef = useRef(wallet)
  useLayoutEffect(() => {
    ref.current = state
    walletRef.current = wallet
  })
  const remote = useRef<{ wallet: string; proofs: Proof[] } | null>(null)
  // A second tap while the wallet is open must not start a second sign-in.
  const signingIn = useRef(false)
  // Bumped by signing out: a sign-in that started before keeps nothing when its answer comes.
  const generation = useRef(0)

  // A connected wallet's stored session signs it in again, and its account is loaded.
  useEffect(() => {
    if (!address) return
    let live = true
    void (async () => {
      const kept = await loadSession(address)
      if (!live || !kept) return
      setState({ wallet: address, session: 'signed_in', token: kept.session, account: null })
      const res = await api.me(kept.session)
      if (!live || !res.ok || res.account.wallet !== address) return
      setState((s) => (s.token === kept.session ? { ...s, account: res.account } : s))
    })()
    return () => {
      live = false
    }
  }, [address])

  // A session the server refused (401) is over on the phone too.
  useEffect(
    () =>
      onSessionExpired((session) => {
        const current = ref.current
        if (current.token !== session || !current.wallet) return
        remote.current = null
        void clearSession(current.wallet)
        setState((s) => (s.token === session ? signedOut(s.wallet) : s))
      }),
    [],
  )

  const signIn = useCallback(async (): Promise<UiError | null> => {
    const w = walletRef.current
    const me = w.account?.address
    if (!me) return NOT_CONNECTED
    if (signingIn.current) return null
    signingIn.current = true
    const started = generation.current
    // Signed out meanwhile (the wallet was disconnected): this sign-in ends with nothing kept and nothing to show.
    const signedOutSince = () => generation.current !== started
    setState({ ...SIGNED_OUT, wallet: me, session: 'signing_in' })
    // Whatever ends the sign-in early leaves this wallet signed out (unless another wallet took over meanwhile).
    const fail = (error: UiError) => {
      setState((s) => (s.wallet === me && s.session === 'signing_in' ? signedOut(me) : s))
      return error
    }
    try {
      const challenge = await api.challenge(me)
      if (signedOutSince()) return null
      if (!challenge.ok) return fail(challenge.error)
      if (signInTextProblem(challenge.message, me) !== null) return fail(SIGN_IN_MISMATCH)
      let signature: Uint8Array
      try {
        signature = await w.signMessage(utf8.encode(challenge.message))
      } catch (err) {
        return fail(walletError(err))
      }
      if (signedOutSince()) return null
      const res = await api.verify({
        wallet: me,
        message: challenge.message,
        token: challenge.token,
        signature: fromUint8Array(signature),
      })
      if (signedOutSince()) return null
      if (!res.ok) return fail(res.error)
      if (res.account.wallet !== me) return fail(SIGN_IN_MISMATCH)
      try {
        await saveSession(me, { session: res.session, expiresAt: res.expiresAt })
      } catch (err) {
        // Signed in for as long as the app runs; the next start asks to sign in again.
        console.warn('session: not kept', err)
      }
      if (signedOutSince()) {
        // Signed out while the session was being written: it must not stay on the phone.
        await clearSession(me)
        return null
      }
      remote.current = null
      setState((s) =>
        s.wallet === me && s.session === 'signing_in'
          ? { wallet: me, session: 'signed_in', token: res.session, account: res.account }
          : s,
      )
      return null
    } finally {
      signingIn.current = false
    }
  }, [])

  const refresh = useCallback(async (): Promise<UiError | null> => {
    const { wallet: w, token } = ref.current
    if (!w || !token) return null
    const res = await api.me(token)
    if (!res.ok) return res.error
    if (res.account.wallet !== w) return ACCOUNT_UNREADABLE
    setState((s) => (s.token === token ? { ...s, account: res.account } : s))
    return null
  }, [])

  const signOut = useCallback(async () => {
    const w = ref.current.wallet ?? walletRef.current.account?.address ?? null
    generation.current++
    remote.current = null
    setState(signedOut(w))
    if (w) await clearSession(w)
  }, [])

  /** Runs a signed-in call with the current session; without one, answers as the server would. */
  const authed = useCallback(<R,>(call: (session: string) => Promise<R>): Promise<R | NotSignedIn> => {
    const token = ref.current.token
    if (!token) return Promise.resolve(NOT_SIGNED_IN)
    return call(token)
  }, [])

  /** Applies a change to the account of the session `token`, if that session is still the current one. */
  const patchAccount = useCallback((token: string, change: (account: Account) => Account) => {
    setState((s) => (s.token === token && s.account ? { ...s, account: change(s.account) } : s))
  }, [])

  const linkTelegram = useCallback(() => authed((s) => api.telegramLink(s)), [authed])

  const setTelegram = useCallback(
    async (req: TelegramSettingsRequest) => {
      const token = ref.current.token
      const res = await authed((s) => api.telegramSettings(s, req))
      if (res.ok && token) patchAccount(token, (a) => ({ ...a, telegram: res.telegram }))
      return res
    },
    [authed, patchAccount],
  )

  const sendTelegram = useCallback((proof: string) => authed((s) => api.telegramSend(s, proof)), [authed])

  const startIdentity = useCallback(async () => {
    const token = ref.current.token
    const res = await authed((s) => api.identityStart(s))
    if (res.ok && token) patchAccount(token, (a) => ({ ...a, identity: res.identity }))
    return res
  }, [authed, patchAccount])

  const exportProofs = useCallback(
    (deliver: ExportRequest['deliver']) => authed((s) => api.export(s, { deliver })),
    [authed],
  )

  const loadProofs = useCallback(async () => {
    const w = ref.current.wallet
    const res = await authed((s) => api.proofs(s))
    if (res.ok && w) remote.current = { wallet: w, proofs: res.proofs }
    return res
  }, [authed])

  const remoteProof = useCallback((id: string) => remote.current?.proofs.find((p) => p.id === id), [])

  const proofFile = useCallback((proof: string) => authed((s) => api.proofFile(s, proof)), [authed])

  const value = useMemo<AccountContextValue>(
    () => ({
      session: state.session,
      account: state.account,
      signIn,
      refresh,
      signOut,
      linkTelegram,
      setTelegram,
      sendTelegram,
      startIdentity,
      exportProofs,
      loadProofs,
      remoteProof,
      proofFile,
    }),
    [
      state.session,
      state.account,
      signIn,
      refresh,
      signOut,
      linkTelegram,
      setTelegram,
      sendTelegram,
      startIdentity,
      exportProofs,
      loadProofs,
      remoteProof,
      proofFile,
    ],
  )

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>
}

type NotSignedIn = Extract<ApiResult<object>, { ok: false }>

/** What a signed-in call answers when there is no session on the phone: the same as the server's 401. */
const NOT_SIGNED_IN: NotSignedIn = { ok: false, code: 'session_expired', error: SESSION_EXPIRED_ERROR }
