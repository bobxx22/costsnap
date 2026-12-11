import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PropsWithChildren } from 'react'
import { SeekerWalletProvider } from '@/components/seeker-wallet-provider'
import { AppConfig } from '@/constants/app-config'
import { FlowProvider } from '@/src/flow/flow-provider'

const queryClient = new QueryClient()

export function AppProviders({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider client={queryClient}>
      <SeekerWalletProvider chain={AppConfig.chain} identity={AppConfig.identity}>
        <FlowProvider>{children}</FlowProvider>
      </SeekerWalletProvider>
    </QueryClientProvider>
  )
}
