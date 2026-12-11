import {
  DappIdentity,
  SeekerConnect,
  SeekerConnectError,
  StoredAuthorization,
} from '@solana-mobile/seeker-connect-react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, PropsWithChildren, useContext, useMemo, useState } from 'react'

/**
 * The wallet, through Seeker Connect (Mobile Wallet Adapter underneath): the Seeker's own wallet when there
 * is one, any MWA wallet otherwise. CostSnap only connects and signs a message; it never asks the wallet to
 * send a transaction, so an empty wallet works and nothing can be spent.
 */

export interface SeekerWalletAccount {
  address: string
  label: string
}

export interface SeekerWalletContextValue {
  account?: SeekerWalletAccount
  /** True while the wallet app is open for a connection. */
  connecting: boolean
  chain: string
  identity: DappIdentity
  connect: () => Promise<SeekerWalletAccount>
  disconnect: () => Promise<void>
  /** Signs `message` with the connected account and returns the 64-byte ed25519 signature. */
  signMessage: (message: Uint8Array) => Promise<Uint8Array>
}

const SeekerWalletContext = createContext<SeekerWalletContextValue>({} as SeekerWalletContextValue)

export function useSeekerWallet() {
  return useContext(SeekerWalletContext)
}

export function SeekerWalletProvider({
  children,
  chain,
  identity,
}: PropsWithChildren<{ chain: string; identity: DappIdentity }>) {
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => ['seeker-authorization', chain], [chain])
  const [connecting, setConnecting] = useState(false)
  const { data: authorization } = useQuery({
    queryKey,
    queryFn: async () => {
      await SeekerConnect.configure({ chain, identity })
      const restored = await SeekerConnect.restore()
      return restored?.chain === chain ? restored : null
    },
  })

  const value = useMemo<SeekerWalletContextValue>(() => {
    const account = toAccount(authorization)

    async function seeker() {
      await SeekerConnect.configure({ chain, identity })
      return SeekerConnect
    }

    async function setAuthorization(next: StoredAuthorization | null) {
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, next)
    }

    return {
      account,
      connecting,
      chain,
      identity,
      async connect() {
        setConnecting(true)
        try {
          const next = await (await seeker()).connect()
          await setAuthorization(next)
          const connected = toAccount(next)
          if (!connected) throw new SeekerConnectError('authorization-declined', 'The wallet returned no account')
          return connected
        } finally {
          setConnecting(false)
        }
      },
      async disconnect() {
        await (await seeker()).disconnect()
        await setAuthorization(null)
      },
      async signMessage(message) {
        if (!account) throw new Error('Connect a wallet first')
        const [signed] = await (await seeker()).signMessages([account.address], [message])
        return signatureOf(signed)
      },
    }
  }, [authorization, chain, connecting, identity, queryClient, queryKey])

  return <SeekerWalletContext.Provider value={value}>{children}</SeekerWalletContext.Provider>
}

/**
 * Mobile Wallet Adapter returns the signed message: the message followed by the 64-byte signature (some test
 * wallets return the signature alone). Either way the signature is the last 64 bytes.
 */
export function signatureOf(signed: Uint8Array | undefined): Uint8Array {
  if (!signed || signed.length < 64) throw new Error('The wallet returned no signature')
  return signed.slice(signed.length - 64)
}

function toAccount(authorization: StoredAuthorization | null | undefined): SeekerWalletAccount | undefined {
  const account = authorization?.accounts[0]
  return account ? { address: account.address, label: account.label ?? account.address } : undefined
}
