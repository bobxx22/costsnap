import { useFocusEffect, useRouter } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, Linking } from 'react-native'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { AppConfig } from '@/constants/app-config'
import { useAccount } from '@/src/account/account-provider'
import type { SettingsScreenProps, UiError } from '@/src/design/contract'
import { SettingsScreen } from '@/src/design/screens/SettingsScreen'
import { formatProofCount } from '@/src/design/utils/format'
import { appVersion, deviceInfo, deviceLabel } from '@/src/device/device'
import { walletStateOf } from '@/src/flow/wallet-state'
import { loadEmail, saveEmail } from '@/src/settings/email'
import { downloadExport, shareExport } from '@/src/settings/export'

type Busy = NonNullable<SettingsScreenProps['busy']>

/** Where the identity service sends the phone back when the check is done (handled by +native-intent). */
const IDENTITY_DONE = 'costsnap://identity-done'
/** The account is loaded again on arrival unless it was loaded this recently. */
const FRESH_MS = 60_000

/** What an action that failed on the phone itself (not on the server) shows. */
const FAILED: Record<Busy, UiError> = {
  refresh: { kind: 'network', message: 'Your account could not be loaded. Try again.', retryable: true },
  identity: { kind: 'unknown', message: 'The check could not be opened on this phone. Try again.', retryable: true },
  telegram: { kind: 'unknown', message: 'Telegram could not be opened on this phone. Try again.', retryable: true },
  export: { kind: 'network', message: 'The export could not be downloaded or shared. Try again.', retryable: true },
  export_telegram: { kind: 'network', message: 'The export could not be sent. Try again.', retryable: true },
}

const LINK_FAILED: UiError = {
  kind: 'unknown',
  message: 'The page could not be opened on this phone.',
  retryable: true,
}

const DISCONNECT_FAILED: UiError = {
  kind: 'unknown',
  message: 'The wallet could not be disconnected. Try again.',
  retryable: true,
}

export default function SettingsRoute() {
  const router = useRouter()
  const wallet = useSeekerWallet()
  const account = useAccount()
  const { session, refresh } = account
  const walletState = walletStateOf(wallet)
  const [device] = useState(() => deviceLabel(deviceInfo()))
  const [version] = useState(appVersion)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState<Busy | null>(null)
  const [error, setError] = useState<UiError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // One action at a time; read in handlers only.
  const running = useRef<Busy | null>(null)
  const loadedAt = useRef(0)
  // Set while the person is in Telegram linking the chat: the account is loaded again when they come back.
  const refreshOnReturn = useRef(false)

  /** Runs one action with its busy state; what it resolves (or a failure on the phone) is shown as the error. */
  const run = useCallback(async (kind: Busy, action: () => Promise<UiError | null>) => {
    if (running.current) return
    running.current = kind
    setBusy(kind)
    setError(null)
    setNotice(null)
    try {
      const failure = await action()
      if (failure) setError(failure)
    } catch (err) {
      console.warn(`settings ${kind}`, err)
      setError(FAILED[kind])
    } finally {
      running.current = null
      setBusy(null)
    }
  }, [])

  const reload = useCallback(
    () =>
      run('refresh', async () => {
        const failure = await refresh()
        if (!failure) loadedAt.current = Date.now()
        return failure
      }),
    [run, refresh],
  )

  useEffect(() => {
    let live = true
    void loadEmail().then((saved) => {
      if (live) setEmail(saved)
    })
    return () => {
      live = false
    }
  }, [])

  // Shown again (back from history, or from the check in the browser): the account may have changed meanwhile.
  useFocusEffect(
    useCallback(() => {
      if (session === 'signed_in' && Date.now() - loadedAt.current > FRESH_MS) void reload()
    }, [session, reload]),
  )

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active' || !refreshOnReturn.current) return
      refreshOnReturn.current = false
      void reload()
    })
    return () => subscription.remove()
  }, [reload])

  const open = (url: string) => {
    void Linking.openURL(url).catch(() => setError(LINK_FAILED))
  }

  return (
    <SettingsScreen
      wallet={walletState}
      account={account.account}
      session={session}
      deviceLabel={device}
      email={email}
      appVersion={version}
      busy={busy}
      error={error}
      notice={notice}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      onSignIn={() => {
        if (running.current || session === 'signing_in') return
        setError(null)
        setNotice(null)
        void account.signIn().then((failure) => {
          if (!failure) loadedAt.current = Date.now()
          // A sign-in cancelled in the wallet needs no message.
          else if (failure.kind !== 'sign_rejected') setError(failure)
        })
      }}
      onRefresh={() => void reload()}
      onDisconnect={() => {
        // Held while a sign-in runs, as the screen shows: its answer comes first.
        if (session === 'signing_in') return
        const label = walletState.label ?? 'this wallet'
        Alert.alert(
          'Disconnect wallet',
          `Disconnect ${label}? Your proofs stay on Solana and with CostSnap. You can connect again any time.`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Disconnect',
              style: 'destructive',
              onPress: () => {
                void (async () => {
                  await account.signOut()
                  try {
                    await wallet.disconnect()
                  } catch (err) {
                    console.warn('disconnect', err)
                    setError(DISCONNECT_FAILED)
                    return
                  }
                  router.dismissTo('/')
                })()
              },
            },
          ],
        )
      }}
      onVerifyIdentity={() =>
        void run('identity', async () => {
          const res = await account.startIdentity()
          if (!res.ok) return res.error
          if (res.url === null) {
            if (res.identity.status === 'approved') setNotice('Your passport or ID check has already passed.')
            return null
          }
          // The check runs on the identity service's page; it sends the result to CostSnap, not to the phone.
          await WebBrowser.openAuthSessionAsync(res.url, IDENTITY_DONE)
          const failure = await refresh()
          if (!failure) loadedAt.current = Date.now()
          return failure
        })
      }
      onLinkTelegram={() =>
        void run('telegram', async () => {
          const res = await account.linkTelegram()
          if (!res.ok) return res.error
          refreshOnReturn.current = true
          await Linking.openURL(res.url)
          setNotice('Tap Start in Telegram to link the chat, then come back here.')
          return null
        })
      }
      onUnlinkTelegram={() =>
        void run('telegram', async () => {
          const res = await account.setTelegram({ unlink: true })
          if (!res.ok) return res.error
          setNotice('Telegram is unlinked. Proofs are no longer sent there.')
          return null
        })
      }
      onToggleTelegramAutoSend={(next) =>
        void run('telegram', async () => {
          const res = await account.setTelegram({ autoSend: next })
          if (!res.ok) return res.error
          setNotice(
            res.telegram.autoSend
              ? 'Each new proof will be sent to Telegram.'
              : 'New proofs will not be sent to Telegram.',
          )
          return null
        })
      }
      onChangeEmail={(next) => {
        setEmail(next)
        void saveEmail(next)
      }}
      onExport={() =>
        void run('export', async () => {
          const res = await account.exportProofs('download')
          if (!res.ok) return res.error
          if (res.count === 0 || !res.url) {
            setNotice('CostSnap holds no proofs of this wallet yet, so there is nothing to export.')
            return null
          }
          const file = await downloadExport(res.url)
          await shareExport(file)
          setNotice(`Exported ${formatProofCount(res.count)}.`)
          return null
        })
      }
      onExportToTelegram={() =>
        void run('export_telegram', async () => {
          const res = await account.exportProofs('telegram')
          if (!res.ok) return res.error
          setNotice(
            res.count === 0
              ? 'CostSnap holds no proofs of this wallet yet, so there is nothing to send.'
              : `The ZIP with ${formatProofCount(res.count)} is on its way to Telegram.`,
          )
          return null
        })
      }
      onOpenHistory={() => router.push('/history')}
      onOpenPrivacy={() => open(`${AppConfig.apiUrl}/privacy`)}
      onOpenTerms={() => open(`${AppConfig.apiUrl}/terms`)}
    />
  )
}
