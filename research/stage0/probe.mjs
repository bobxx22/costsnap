// Stage-0 probe: what CoinGecko and Helius actually return for Solana on our keys.
//
//   node --env-file=.env research/stage0/probe.mjs <out-dir> [wallet]
//
// Keys come from the environment and are never printed: errors show only the host and status.
// Raw responses go to <out-dir> (keep it outside the repository: CoinGecko data must not be kept
// longer than a day). The summary goes to stdout.

import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2]
if (!OUT) throw new Error('usage: probe.mjs <out-dir> [wallet]')
fs.mkdirSync(OUT, { recursive: true })

const CG = 'https://pro-api.coingecko.com/api/v3'
const CG_KEY = process.env.COINGECKO_API_KEY
const HELIUS_KEY = process.env.HELIUS_API_KEY
const SOL_MINT = 'So11111111111111111111111111111111111111112'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const ORCA_SOL_USDC = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
const now = Math.floor(Date.now() / 1000)
const iso = (s) => new Date(s * 1000).toISOString().replace('.000Z', 'Z')
const save = (name, body) => fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(body, null, 1))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function get(url, headers = {}) {
  const t0 = Date.now()
  try {
    const res = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(20000) })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {}
    return { status: res.status, ms: Date.now() - t0, json, credits: res.headers.get('x-ratelimit-remaining') }
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, json: null, error: e.name }
  }
}

function cg(p, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  return get(`${CG}${p}?${qs}`, { 'x-cg-pro-api-key': CG_KEY })
}

async function rpc(method, params) {
  const t0 = Date.now()
  const res = await fetch(`https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(30000),
  }).catch((e) => ({ ok: false, status: 0, text: async () => e.name }))
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, ms: Date.now() - t0, json }
}

/** Median spacing of [ms, value] points, as a human step. */
function step(points) {
  if (!points || points.length < 2) return `${points?.length ?? 0} point(s)`
  const gaps = points.slice(1).map((p, i) => p[0] - points[i][0]).sort((a, b) => a - b)
  const med = gaps[Math.floor(gaps.length / 2)] / 1000
  const label = med < 90 ? `${Math.round(med)}s` : med < 5400 ? `${Math.round(med / 60)} min` : med < 129600 ? `${(med / 3600).toFixed(1)} h` : `${(med / 86400).toFixed(1)} d`
  return `${points.length} points, step ~${label}, first ${iso(points[0][0] / 1000)}, last ${iso(points[points.length - 1][0] / 1000)}`
}

const lines = []
const say = (s) => {
  lines.push(s)
  console.log(s)
}

async function coingecko(wallet) {
  if (!CG_KEY) return say('COINGECKO_API_KEY is not set: CoinGecko part skipped')
  say(`== CoinGecko, run at ${iso(now)}`)

  const vs = await cg('/simple/supported_vs_currencies')
  save('cg-supported-vs', vs.json)
  const list = Array.isArray(vs.json) ? vs.json : []
  say(`supported_vs_currencies: HTTP ${vs.status}, ${list.length} codes, uah=${list.includes('uah')}, eur=${list.includes('eur')}, pln=${list.includes('pln')}`)

  const windows = [
    ['5 min ago', now - 300, 15 * 60],
    ['yesterday', now - 86400, 60 * 60],
    ['week ago', now - 7 * 86400, 3 * 3600],
    ['30 days ago', now - 30 * 86400, 6 * 3600],
    ['100 days ago', now - 100 * 86400, 2 * 86400],
  ]
  for (const coin of ['solana', 'usd-coin']) {
    for (const cur of ['usd', 'uah']) {
      for (const [name, at, half] of windows) {
        const r = await cg(`/coins/${coin}/market_chart/range`, { vs_currency: cur, from: at - half, to: Math.min(now, at + half), precision: 'full' })
        save(`cg-range-${coin}-${cur}-${name.replace(/ /g, '')}`, r.json)
        say(`market_chart/range ${coin}/${cur} around ${name}: HTTP ${r.status}, ${step(r.json?.prices)}`)
      }
    }
  }
  for (const interval of ['5m', 'hourly']) {
    const at = now - 7 * 86400
    const r = await cg('/coins/solana/market_chart/range', { vs_currency: 'usd', from: at - 3600, to: at + 3600, interval, precision: 'full' })
    save(`cg-range-interval-${interval}`, r.json)
    say(`market_chart/range solana/usd week ago, interval=${interval}: HTTP ${r.status}, ${r.json?.prices ? step(r.json.prices) : JSON.stringify(r.json?.error ?? r.json?.status ?? '').slice(0, 160)}`)
  }

  const d = new Date((now - 86400) * 1000)
  const date = `${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${d.getUTCFullYear()}`
  const hist = await cg('/coins/usd-coin/history', { date, localization: 'false' })
  save('cg-history-usdc', hist.json)
  const cp = hist.json?.market_data?.current_price ?? {}
  say(`coins/usd-coin/history ${date}: HTTP ${hist.status}, usd=${cp.usd}, uah=${cp.uah}, eur=${cp.eur}`)

  const fx = await cg('/exchange_rates')
  save('cg-exchange-rates', fx.json)
  say(`exchange_rates: HTTP ${fx.status}, has uah=${Boolean(fx.json?.rates?.uah)}, usd per btc=${fx.json?.rates?.usd?.value}, uah per btc=${fx.json?.rates?.uah?.value}`)

  for (const [name, ago] of [['5 min ago', 300], ['yesterday', 86400], ['week ago', 7 * 86400], ['30 days ago', 30 * 86400], ['100 days ago', 100 * 86400]]) {
    const r = await cg(`/onchain/networks/solana/pools/${ORCA_SOL_USDC}/ohlcv/minute`, { aggregate: 1, before_timestamp: now - ago, limit: 5, currency: 'usd', token: 'base' })
    save(`cg-pool-ohlcv-${name.replace(/ /g, '')}`, r.json)
    const l = r.json?.data?.attributes?.ohlcv_list ?? []
    say(`onchain pool ohlcv/minute SOL/USDC (Orca) before ${name}: HTTP ${r.status}, ${l.length} candles, newest ${l[0] ? iso(l[0][0]) + ' close ' + l[0][4] : '-'}`)
  }
  for (const [sym, mint] of [['SOL', SOL_MINT], ['USDC', USDC_MINT]]) {
    for (const [name, ago] of [['yesterday', 86400], ['week ago', 7 * 86400]]) {
      const r = await cg(`/onchain/networks/solana/tokens/${mint}/ohlcv/minute`, { aggregate: 1, before_timestamp: now - ago, limit: 5, currency: 'usd' })
      save(`cg-token-ohlcv-${sym}-${name.replace(/ /g, '')}`, r.json)
      const l = r.json?.data?.attributes?.ohlcv_list ?? []
      say(`onchain token ohlcv/minute ${sym} before ${name}: HTTP ${r.status}, ${l.length} candles, newest ${l[0] ? iso(l[0][0]) + ' close ' + l[0][4] : '-'} ${r.json?.errors ? JSON.stringify(r.json.errors).slice(0, 160) : ''}`)
    }
  }

  if (!wallet) return say('no wallet given: wallet endpoints skipped')
  const short = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`
  const tr = await cg(`/onchain/networks/solana/wallets/${wallet}/transfers`, {})
  save('cg-wallet-transfers-default', tr.json)
  const items = tr.json?.data ?? []
  say(`wallet transfers ${short} (default window): HTTP ${tr.status}, ${items.length} items, keys ${items[0] ? Object.keys(items[0].attributes ?? items[0]).join(',') : JSON.stringify(tr.json).slice(0, 200)}`)
  const tr30 = await cg(`/onchain/networks/solana/wallets/${wallet}/transfers`, { from: iso(now - 29 * 86400), to: iso(now), direction: 'out' })
  save('cg-wallet-transfers-30d-out', tr30.json)
  say(`wallet transfers ${short} (29 days, out): HTTP ${tr30.status}, ${(tr30.json?.data ?? []).length} items ${tr30.json?.errors ? JSON.stringify(tr30.json.errors).slice(0, 200) : ''}`)
  const trades = await cg(`/onchain/networks/solana/wallets/${wallet}/trades`, {})
  save('cg-wallet-trades', trades.json)
  say(`wallet trades ${short}: HTTP ${trades.status}, ${(trades.json?.data ?? []).length} items`)
  const pnl = await cg(`/onchain/wallets/${wallet}/pnl`, { network: 'solana' })
  save('cg-wallet-pnl', pnl.json)
  say(`wallet pnl ${short}: HTTP ${pnl.status}, ${JSON.stringify(pnl.json).slice(0, 160)}`)
}

async function helius(wallet) {
  if (!HELIUS_KEY) return say('HELIUS_API_KEY is not set: Helius part skipped')
  if (!wallet) return say('no wallet given: Helius part skipped')
  const short = `${wallet.slice(0, 4)}…${wallet.slice(-4)}`
  say(`== Helius (mainnet), wallet ${short}`)
  const sigs = await rpc('getSignaturesForAddress', [wallet, { limit: 100 }])
  save('helius-signatures', sigs.json)
  const list = sigs.json?.result ?? []
  say(`getSignaturesForAddress limit 100: HTTP ${sigs.status}, ${list.length} signatures, ${sigs.ms} ms, oldest ${list.at(-1)?.blockTime ? iso(list.at(-1).blockTime) : '-'}`)
  if (list[0]) {
    const tx = await rpc('getTransaction', [list[0].signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }])
    save('helius-transaction', tx.json)
    say(`getTransaction jsonParsed: HTTP ${tx.status}, ${tx.ms} ms, ok=${Boolean(tx.json?.result)}`)
  }
  const gtfa = await rpc('getTransactionsForAddress', [wallet, { transactionDetails: 'full', sortOrder: 'desc', limit: 20, filters: { blockTime: { gte: now - 7 * 86400, lte: now } }, encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }])
  save('helius-gtfa', gtfa.json)
  say(`getTransactionsForAddress (full, 7 days): HTTP ${gtfa.status}, ${gtfa.ms} ms, ${gtfa.json?.result?.data?.length ?? 0} txs ${gtfa.json?.error ? JSON.stringify(gtfa.json.error).slice(0, 200) : ''}`)
  const enh = await get(`https://api-mainnet.helius-rpc.com/v0/addresses/${wallet}/transactions?api-key=${HELIUS_KEY}&limit=20`)
  save('helius-enhanced', enh.json)
  const first = Array.isArray(enh.json) ? enh.json[0] : null
  say(`enhanced transactions: HTTP ${enh.status}, ${enh.ms} ms, ${Array.isArray(enh.json) ? enh.json.length : 0} txs, first type ${first?.type ?? '-'}, nativeTransfers ${first?.nativeTransfers?.length ?? '-'}`)
}

const wallet = process.argv[3]
await coingecko(wallet)
await sleep(200)
await helius(wallet)
fs.writeFileSync(path.join(OUT, 'summary.txt'), lines.join('\n') + '\n')
