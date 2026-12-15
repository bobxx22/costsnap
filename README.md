# CostSnap

[![CI](https://github.com/bobxx22/costsnap/actions/workflows/ci.yml/badge.svg)](https://github.com/bobxx22/costsnap/actions/workflows/ci.yml)

**Snap the receipt. Lock the rate. Prove the spend.**

You paid for the team dinner, the hotel or the hardware in USDC or SOL, and now you have to report what it cost in the
currency on the receipt. CostSnap is an Android app that ties the paper receipt to the exact Solana payment, prices that
payment at the market rate nearest the payment with CoinGecko data (1-minute where the data has it, otherwise
5-minute or hourly, always labelled), and lets you sign a proof anyone can check from a link.

For DAO contributors and freelancers who pay in crypto and get reimbursed or audited in fiat.

**[Demo video (2:33)](https://youtu.be/_Ih3kDjQyhk)** · **[APK](https://github.com/bobxx22/costsnap/releases/latest)**

| Home | Match | Result |
| --- | --- | --- |
| ![Home](docs/home.png) | ![Match](docs/match.png) | ![Result](docs/result.png) |

> Built for the Long Tail hackathon (CoinGecko x Superteam), Seeker Mobile track. Native Android, from the official
> Solana Mobile template; the wallet connects and signs through Mobile Wallet Adapter (Seeker Connect).

## What it does

1. **Connect** your wallet (Seed Vault on a Seeker, or Phantom, Solflare and other Mobile Wallet Adapter wallets).
2. **Snap** the receipt, or pick a photo or PDF. Its SHA-256 is what the proof names.
3. **Read**: a downscaled copy of a photo, or a PDF as it is, goes to the server once; it reads the date, time,
   total, currency and merchant. You correct anything before going on; what was read and what you changed is logged.
4. **Match**: the server finds the outgoing payments of your wallet around the receipt time (USDC, USDT, SOL), values
   each one in the receipt currency at the market rate nearest its time and ranks them. SKR, the Seeker token, counts
   as a payment too. The best one is preselected only when it is clearly the best; otherwise you choose. When some
   payments near the receipt time could not be read or priced, nothing is called a strong match.
5. **Result**: one big number in the receipt currency, the rate with its real data step (1-minute, 5-minute, hourly), the
   payment with a link to the explorer, and what you would have booked with the day's average or today's rate.
6. **Sign**: before the wallet is asked, the receipt file goes to CostSnap, which reads it back and checks its SHA-256;
   a proof is written only for a file CostSnap holds, so the picture cannot be swapped afterwards. Your wallet signs a
   short readable statement, and the server writes it to Solana mainnet and pays the fee, so an empty wallet works. You
   get a link: anyone can open it, see the proof checked live, and drop the receipt file to confirm it is the same file.
7. **Keep and send**: each proof can go to your Telegram chat (@costsnap_bot) as soon as it is written, or by email with
   the receipt attached; Settings exports every proof with its receipt file as one ZIP (CSV, JSON and the files).

**Accounts, checks and evidence.** Signing in is one wallet signature of a plain sign-in text (no funds move). It
unlocks Settings: the wallet (disconnecting asks first), the Seeker Genesis Token badge, an optional passport or ID
check, Telegram and email delivery, export, and the full history. The ID check runs at Didit; CostSnap keeps only the
result and its date, never the document, shows it on proof pages as "strong evidence, not a guarantee", and forbids
checking with someone else's document. The service runs in Didit's test mode for now, and every such result is labelled
as test mode. A payment you know can also be linked directly by its transaction signature, however old (from October
2020 on), instead of searching around the receipt time. Every step (read, edits, payments offered, the one signed,
upload, proof, delivery, export) is logged with salted device and network hashes, so a disputed proof can be looked
into later.

**Try it without a payment of your own:** "Try with a sample receipt" on the home screen opens a receipt made for the
demo (marked SAMPLE) whose total belongs to a real public mainnet USDC payment, a withdrawal from an exchange hot
wallet. The search, the rate and the proof run on live data; the proof says it is a sample. Because that wallet sends
hundreds of payments an hour, the sample searches only its USDC payments from 10 minutes before to 20 minutes after the
receipt time, and its proof always names the sample receipt file.

## How Coingecko API is used

CoinGecko data is the core of the result: which payment it was and what it was worth.

| What | Endpoint | Why |
| --- | --- | --- |
| Your outgoing USDC, USDT and SKR payments near the receipt time | `GET /onchain/networks/solana/wallets/{address}/transfers` (`direction=out`, `token`, `from`/`to`) | Candidates for the receipt |
| Price of SOL at the payment minute | `GET /onchain/networks/solana/pools/{Orca SOL/USDC}/ohlcv/minute` | 1-minute candles, available far back |
| Price of USDC, USDT and SKR, and USD in the receipt currency | `GET /coins/{id}/market_chart/range?vs_currency={usd,uah,eur,…}` | CoinGecko's own fiat conversion at the nearest data point |
| "If booked at" comparisons | `market_chart/range` over the receipt's local day, `GET /simple/price` | Day average and today's value |
| Supported receipt currencies | `GET /simple/supported_vs_currencies` | Refuse what cannot be priced |

The data step is never overstated. `market_chart/range` returns 5-minute points only for the last 24 hours and hourly
points beyond, so a USDC payment from last week is priced "Hourly"; SOL is priced from 1-minute pool candles. The step
is shown next to every rate, and written into the proof. CoinGecko's USD-to-fiat rate itself changes a few times a day,
which the proof page states.

The result and proof screens say "Price data by CoinGecko"; the proof page and the website link "Data provided by
CoinGecko" and, for pool candles, "On-chain data provided by GeckoTerminal". The API key lives only on the server.

## How Solana is used

- **Wallet**: Mobile Wallet Adapter through Seeker Connect (the official template's wallet layer), on mainnet. The app
  asks the wallet for two things only: connect, and sign a message. It never asks to send a transaction, so nothing can
  be spent from the wallet.
- **Payments**: USDC, USDT and SKR transfers come from CoinGecko (above). Native SOL transfers come from Solana RPC
  (Helius `getTransfersByAddress`): CoinGecko's wallet transfers return only part of native SOL movements (on an active
  wallet over 50 minutes, 121 of the 172 that either source saw; Helius saw 168, missing only 4), so SOL is searched on
  RPC directly.
- **The proof**: the wallet signs a plain-text statement (receipt SHA-256, payment signature, amount, rate, data step,
  value, time). The server writes one mainnet transaction, paid by its own fee key, with the statement as a memo and an
  Ed25519 signature check of that exact text by the wallet. Solana refuses the transaction unless the wallet really
  signed it, so the proof on chain is the wallet's own statement; the wallet's address is part of the transaction, so the
  proof also shows in its history. A proof costs the server about 0.00001 SOL.
- **The proof page** (`/p/<signature>`) reads the transaction from Solana and checks it on its own: the signature over
  the memo bytes, and the payment it names (it exists, it succeeded, the payer signed it, same time, same amount). A
  receipt file dropped on the page is hashed in the browser and compared with the hash on chain. A proof signed by a
  wallet that holds a Seeker Genesis Token is marked "Signed from a Seeker" (checked with Solana Mobile's
  `@solana-mobile/skr-genesis-token`); a transaction in CostSnap's format that CostSnap's fee key did not pay for is
  flagged as not written by CostSnap. The page also says since when CostSnap holds the receipt file; with the private
  link the owner shares (the one sent to Telegram), it shows the file itself.

## Install

- **APK**: download `costsnap.apk` from the latest GitHub release, open it on an Android phone (allow installing apps
  from the browser or file manager when asked), connect a wallet, and press "Try with a sample receipt".
- **Demo video** (2:33): https://youtu.be/_Ih3kDjQyhk
- An emulator works too, with the Mobile Wallet Adapter test wallet (fakewallet) installed.

### Build from source

Requirements: Node 20+, JDK 17, the Android SDK (platform 36, build-tools 37, NDK 27.1.12297006, CMake 3.22.1).

```bash
cd mobile
npm install
npm run typecheck && npm run lint:check && npm test
EXPO_PUBLIC_API_URL=https://<your server> npm run apk -- --archs=arm64-v8a   # dist/costsnap.apk
```

`npm run apk` runs `expo prebuild` and Gradle. A release keystore is read from `~/.config/costsnap/keystore.properties`
when present; otherwise the APK is signed with the debug key.

### Server

```bash
cd server
npm install
cp ../.env.example ../.env   # fill in the keys
npm run dev                  # http://localhost:3000
npm test
```

Deploy `server/` to Vercel and set the variables from [`.env.example`](.env.example) in the project settings:
`COINGECKO_API_KEY`, `HELIUS_API_KEY`, `CLAUDE_API_KEY`, `SOLANA_SPONSOR_SECRET` (the fee key; make one with
`node scripts/new-sponsor.mjs <file>` and send it a little SOL), and `SUPABASE_URL` with `SUPABASE_SERVICE_ROLE_KEY`
for receipt files, the proof index, the activity log, accounts and shared limits (apply
[`server/supabase/schema.sql`](server/supabase/schema.sql) with `node scripts/migrate.mjs <env file>`, which needs
`SUPABASE_DB_URL`, or paste it into the SQL editor). Optional: `TELEGRAM_BOT_TOKEN` for the bot (it sets its own
webhook), and `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET` (and `DIDIT_TEST_MODE=1` with sandbox keys)
for identity checks, with the Didit webhook pointed at `/api/identity/webhook`. `node scripts/push-env.mjs <env file>`
copies a local env file into the linked Vercel project without printing any value.

## How well it works

- **Matching quality** ([research/quality](research/quality/README.md)): 20 receipt and payment pairs built from public
  mainnet payments of the last six days, with made-up receipts in five currencies: **0 wrong links**, 0 missed
  payments; 10 preselected correctly, 5 left for the user to choose (identical payments minutes apart, or a receipt
  total above the payment), and none of the 5 receipts that fit no payment got a suggestion.
- **Matching** is tested on the cases that break naive matchers: a card or network fee included in the paid amount, two
  payments of a similar amount minutes apart (nothing is preselected; you choose), a receipt in another currency than the
  payment (EUR receipt paid in USDC, UAH receipt paid in SOL), and the receipt's time zone (the same wall-clock time in
  Kyiv and Lisbon finds different payments), plus clock changes and receipts without a time. 549 server tests (and 16
  more that run against a local Supabase or Solana validator) and 217 app tests.
- **The whole v3 path** (sign-in, account, Telegram link, ID check start, test-mode match, upload, the refusal to write
  a proof before the file is held, the proof, history, the file link, export, and another wallet being refused, also
  when it names the same public file hash) was run against production with throwaway wallets: 18 of 18 checks passed.
- **Security review**: two independent reviews of the v3 changes, each finding checked by a separate reviewer. The first
  found 14 issues, one critical: a wallet could reach another wallet's receipt file by naming its public hash. All 14
  were fixed and proven with tests. A second attack pass on the fixes found 10 more, none critical. Those are fixed
  too. A file now belongs only to the wallet that uploaded its bytes and then signed the proof, and only the server
  writes the stored copy.
- **The judge path** runs end to end on an Android emulator with the Mobile Wallet Adapter test wallet: sample, connect,
  match, sign, proof (`mobile/e2e/sample-path.sh`, 11 checks).
- **Reading** was checked on made-up SAMPLE receipts (a PDF and a photo-like PNG): right date, time, total, currency and
  merchant, about 3 seconds and $0.0005 per receipt. Real phone photos of paper receipts are not measured yet.

## Privacy and limits

- Only the receipt's SHA-256 goes on chain; the merchant name is not written on chain. The receipt file itself is kept
  privately by CostSnap (Supabase storage in Frankfurt) from the moment of the proof, as the proof's evidence, together
  with the activity log; both are kept for five years. Only the wallet's owner (signed in) and whoever the owner gives
  the private link can see the file. A copy is also sent once for reading (a downscaled photo, or the PDF as it is).
  On the phone only the receipt in hand is kept, and the app's data is left out of Android cloud backups and of
  transfers to a new phone. The privacy page lists everything that is kept.
- The receipt is read by Claude (`claude-haiku-5-5`, Anthropic). Only the date, time, total, currency and merchant are
  extracted; buyer names and card numbers are not.
- A proof is public by design and permanent: it links your wallet to the receipt's total, date, time and time zone,
  the payment, the rate and the file's SHA-256.
- What a proof does not prove: that the receipt is genuine, or who received the money. It proves that the wallet's
  holder made this statement about this file and this payment, and that the rate came from CoinGecko data.
- Payments that leave nothing on chain per purchase (custodial or prepaid cards) cannot be matched.
- Requests are limited per phone, per network and per wallet, with daily totals for payment searches and for proofs
  (the sample has its own small quota), and reading has a daily spending cap. Each server instance also stops
  searches of people's own receipts once it has made its daily number of CoinGecko calls (the sample keeps working).
  The day's proofs are also counted on chain from the transactions the fee key paid for, sample proofs and proofs of
  people's own receipts apart, so those caps hold on every server instance; a retry of a text already on chain gets
  that proof back instead of a second one. The API refuses requests from other sites' pages and anything not sent as
  JSON.

## What is next

- **Exchange receipts**: most people sell crypto for money first (P2P or on an exchange) and pay by card. Next is a
  proof that ties the exchange receipt to the Solana payment (showing the rate actually received against the market),
  and lets several purchase receipts point to that one exchange.
- **Live identity checks**: the Didit integration runs in Didit's test mode; live checks need a funded Didit account.
- **Device attestation**: the Seeker badge proves who owns the wallet, not which phone signs; Play Integrity could add
  the phone itself.

## What was built when

- The first commit is the untouched official template (`npx solana-mobile@latest create`, `expo-kit-minimal`).
- Everything else was built during the hackathon, from 12 December 2026; receipt escrow, the activity log, accounts,
  delivery, export and identity checks were added on 13 and 14 December.
- Reused from the same author's earlier projects, with changes: the APK build script and release signing plugin (Vouch),
  the CoinGecko client patterns, cache and receipt-reading approach (Wickcheck).

## Repository

| Path | What |
| --- | --- |
| `mobile/` | The Android app (Expo SDK 58, React Native 0.88). `src/design` holds the screens and theme. |
| `server/` | Next.js server for Vercel: reading, matching, proofs (`/api/read`, `/api/match`, `/api/receipt/upload`, `/api/attest`), accounts (`/api/auth/*`, `/api/me`, `/api/proofs`, `/api/proof/*`, `/api/export`), Telegram and identity webhooks, the proof page `/p/<signature>`. `server/supabase/schema.sql` is the database. |
| `research/stage0/` | The probes behind the design decisions (what the APIs really return). |
