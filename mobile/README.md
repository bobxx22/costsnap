# costsnap-mobile

An [Expo](https://expo.dev) app wired up to the Seeker's wallet with
[`@solana-mobile/seeker-connect-react-native`](https://www.npmjs.com/package/@solana-mobile/seeker-connect-react-native).

Seeker Connect is Android only, so connecting a wallet needs an Android device or emulator with a
wallet app installed, and a development build: the native module cannot run in Expo Go.

## Getting started

```bash
npm install
npm run android
```

## What is wired up

- `index.js` installs the crypto polyfill, then hands off to `expo-router`.
- `constants/app-config.ts` holds the cluster the app talks to and the identity wallets show on
  approval. Change the cluster there to point somewhere else.
- `components/app-providers.tsx` sets up React Query and `SeekerWalletProvider`, the wrapper in
  `components/seeker-wallet-provider.tsx` that keeps the Seeker Connect authorization in React state.
- `app/index.tsx` is the home screen — empty, ready for your own code.

## Using the wallet

`useSeekerWallet()` works anywhere below `AppProviders`:

```tsx
import { useSeekerWallet } from '@/components/seeker-wallet-provider'

const { account, chain, client, connect, disconnect, sendTransactions, signIn, signMessages } = useSeekerWallet()
```

`account` is `null` until a wallet is connected, and `client.rpc` is a
[`@solana/kit`](https://www.npmjs.com/package/@solana/kit) RPC client pointed at the cluster from
`app-config.ts`.

Every call that touches the wallet — `connect`, `signIn`, `signMessages`, `sendTransactions` —
launches the wallet app for the user to approve, and rejects if they decline.

## Scripts

```bash
npm run dev      # start the dev server
npm run android  # build and run on a device or emulator
npm run test     # run the test suite
npm run ci       # type check, lint, format check, test, prebuild
```
