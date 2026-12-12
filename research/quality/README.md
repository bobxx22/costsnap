# Matching quality

**20 receipt and payment pairs built from public Solana mainnet payments: 0 wrong links, 0 missed payments.**
Of 15 real payments, each given a made-up receipt, 10 were preselected correctly. The other 5 were listed for the user
to pick: the right payment came first in 4 of them and second in 1. None of the 5 receipts that fit no payment got a
preselected payment.

| | Pairs | Right | Wrong | Choose | Missed | Correctly left unlinked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Real payment, synthetic receipt | 15 | 10 | 0 | 5 | 0 | - |
| Synthetic receipt that fits no payment | 5 | - | 0 | - | - | 5 |
| **All** | **20** | **10** | **0** | **5** | **0** | **5** |

One run on 12 December 2026 against this repository's server (`POST /api/match`, code as of commit `0534607`), on
payments from the six days before. Each receipt was sent once, with no retries, and the matcher was not changed for
the test. At that commit the matcher searches USDC, USDT, SKR and SOL; the test payments are USDC, USDT and SOL, and
no SKR payment showed up among the options of any case.

Outcomes, as `run.mjs` counts them:

- **Right**: the matcher preselected the receipt's payment.
- **Wrong**: it preselected another payment, or any payment for a receipt that fits none. This is the worst case:
  the proof would name the wrong payment.
- **Choose**: nothing was preselected, and the receipt's payment is in the list for the user to pick.
- **Missed**: the receipt's payment is not in the list.
- **Correctly left unlinked**: no payment fits the receipt, and none was preselected.

## Why five were left to the user

The matcher preselects a payment only when it scores at least 0.8 and leads the next one by at least 0.15
(`server/src/lib/match.ts`). A wrong link is worse than a question, so close calls go to the user.

| Cases | What happened |
| ---: | --- |
| 2 | The receipt total was 3% above the payment's value (a discount, built in on purpose). A payment worth less than the total scores at most 0.76 at that gap, so it was listed first and left for the user to confirm. One of the two wallets also paid the same amount again 20 minutes later, so that case would have been a choice anyway. |
| 2 | The wallet paid the same round amount twice within three minutes. A receipt cannot tell such payments apart. Both were listed. Ties are ordered by distance from the receipt time, so the right payment came first in one case and second in the other. |
| 1 | The wallet sent two payments of about the same value 25 seconds apart, in different tokens. Their values were about 2% apart, which is within the noise of a currency conversion. The right one was listed first. |

These are rule choices rather than data errors. A gentler score for payments below the receipt total would have
preselected the discount case that had no rival. It would also make it easier to preselect a payment that falls a
few percent short of a receipt it does not belong to, so the rule stays as it is until real receipts show that such
discounts are common.

## Breakdown of the 15 real payments

| | Pairs | Right | Choose |
| --- | ---: | ---: | ---: |
| USDC | 10 | 6 | 4 |
| SOL | 4 | 4 | 0 |
| USDT | 1 | 0 | 1 |
| Receipt prints a time | 13 | 8 | 5 |
| Receipt prints no time | 2 | 2 | 0 |
| Payment equal to the receipt's value | 4 | 3 | 1 |
| Payment includes a 0.5% fee | 3 | 2 | 1 |
| Payment includes a 1.5% fee | 3 | 2 | 1 |
| Payment includes a 2.5% fee | 3 | 3 | 0 |
| Payment 3% below the total (discount) | 2 | 0 | 2 |

Each of the five receipt currencies (UAH, EUR, PLN, USD, GBP) was used for 3 pairs.

The five receipts that fit no payment were all left unlinked:

- a receipt printed minutes before a real payment, with a total 37% above that payment's value;
- the same kind of receipt, with a total 37% below the payment's value;
- the same kind of receipt, with a total 12% above the payment's value (the payment falls 11% short). The payment
  was listed with a low score but not preselected;
- a receipt without a time, on a day whose whole search window (from two hours before that day to two days after
  it) holds no payment of the wallet;
- a receipt without a time, on a wallet's busiest day (20 payments), with a total at least 37% away from each of
  them.

## How the pairs were made

`make-cases.mjs` built all of them once, before any matching was run (seed 20261212).

1. **Wallets.** The script took recipients of USDC and SOL withdrawals from a large exchange's public hot wallet
   during the six days, in random order. It kept a wallet when the wallet's own outgoing activity was sparse, as a
   person's might be: 1 to 30 outgoing USDC, USDT or SOL payments in six days. Payments were counted the way the
   server counts them: one per transaction and token, without dust or transfers to the wallet itself. Of 120 wallets
   checked, 74 were kept, 43 were too busy and 3 had no payments.
2. **Payments.** One payment per wallet, worth 5 to 500 USD, picked at random with plain transfers first: 10 USDC,
   4 SOL and 1 USDT. 14 are plain transfers. The USDT payment is a swap, because no sparse wallet had a plain USDT
   payment in that range. USDC and USDT payments come from CoinGecko wallet transfers and SOL payments from Helius,
   the same sources the server reads.
3. **Receipts (synthetic).** Each payment got a made-up receipt in one of five currencies and time zones, three each:
   UAH (Kyiv), EUR (Lisbon), PLN (Warsaw), USD (New York) and GBP (London).
   - The total is the payment's value at its time in that currency. For USDC and USDT this is the nearest CoinGecko
     market-chart point. For SOL it is the Orca SOL/USDC pool's one-minute candle times CoinGecko's USD rate.
   - From that value, a fee that the payment included was taken off: 0, 0.5, 1.5 or 2.5%. Two receipts instead got a
     total 3% above the value (a discount).
   - The receipt time is 0 to 8 minutes before the payment, written as local time. Two receipts print no time.
4. **Negative receipts.** The script built five more receipts on the same wallets, so that no payment fits them (see
   above). For each one, the whole search window lies in the past and was checked against every payment of the
   wallet.

`run.mjs` then sent each receipt with its wallet to `/api/match` once and compared the answer with the expected
payment.

**Side check of the data source.** The test payments and the server both read USDC and USDT from CoinGecko wallet
transfers. A payment that this source misses therefore could not show up here as "missed". `coverage.mjs` compares the
source with Helius for the 15 test wallets over the six days. Both returned the same 140 outgoing USDC and USDT
transfers, with the same amounts. Native SOL comes from Helius in both the test and the server, and was not
cross-checked.

## What is synthetic, and what this does not measure

- **The receipts are made up.** There was no paper, no photo and no reading step: the fields went straight to the
  matcher. This number says nothing about how well the app reads real phone photos of receipts.
- **The totals come from the same rates the server uses.** A shop that converts at its own rate, or a card's exchange
  margin, would move the total in ways that only the designed gaps of 0 to 3% stand in for.
- **The time gap is short.** Every receipt that prints a time is 0 to 8 minutes before its payment, which is the
  matcher's best case. An invoice paid hours or days later is not covered.
- **Real merchants and other ways to pay are not covered.** That includes card and custodial payments (they leave
  nothing on chain per purchase), Solana Pay references, a bill split over several payments and a tip paid
  separately. SKR payments were not tested.
- **The wallets are not verified to belong to people.** They were chosen by their activity. Some of them pay the same
  round amount many times a day and may be automated; three of the five cases left to the user came from such
  wallets.
- **The sample is small and comes from one run.** 0 wrong links in 20 pairs is still consistent with a true
  wrong-link rate of up to about 14% (95% upper bound). Only one USDT payment was tested. A new run of
  `make-cases.mjs` picks other payments, because the six-day window moves with the clock.

## Run it again

```bash
# with the server running: cd server && npm run dev   (http://localhost:3000)
node --env-file=<.env with COINGECKO_API_KEY and HELIUS_API_KEY> research/quality/make-cases.mjs research/quality/cases.test.local.json 20261212
node research/quality/run.mjs research/quality/cases.test.local.json http://localhost:3000 research/quality/results.test.local.json
node --env-file=<.env with COINGECKO_API_KEY and HELIUS_API_KEY> research/quality/coverage.mjs research/quality/cases.test.local.json
```

`cases.test.local.json` and `results.test.local.json` hold other people's wallet addresses and payment signatures, and
receipt totals derived from CoinGecko prices. They stay out of the repository and should be deleted within a day.
`summary.json` holds only the counts and case ids of the run above.
