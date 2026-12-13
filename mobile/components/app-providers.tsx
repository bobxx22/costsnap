import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PropsWithChildren } from 'react'
import { SeekerWalletProvider } from '@/components/seeker-wallet-provider'
import { AppConfig } from '@/constants/app-config'
import { AccountProvider } from '@/src/account/account-provider'
import { FlowProvider } from '@/src/flow/flow-provider'

const queryClient = new QueryClient()

export function AppProviders({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider client={queryClient}>
      <SeekerWalletProvider chain={AppConfig.chain} identity={AppConfig.identity}>
        <AccountProvider>
          <FlowProvider>{children}</FlowProvider>
        </AccountProvider>
      </SeekerWalletProvider>
    </QueryClientProvider>
  )
}
