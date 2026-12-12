// Builds receipt and payment pairs for run.mjs from public Solana mainnet data of the last six days.
//
//   node --env-file=<file with COINGECKO_API_KEY and HELIUS_API_KEY> research/quality/make-cases.mjs \
//     [out, default research/quality/cases.test.local.json] [seed, default 20261212]
//
// In this order, before any matching is run:
// 1. Wallets: recipients of USDC and SOL withdrawals from a public exchange hot wallet in the last six days,
//    kept when their own outgoing activity is sparse, like a person's wallet: 1 to 30 outgoing USDC, USDT or
//    SOL payments in six days (counted the way the server counts them: one per transaction and token, no
//    dust, no transfers to the wallet itself).
// 2. Payments: outgoing payments of those wallets worth 5 to 500 USD, plain transfers first (no token came
//    back to the wallet in the same transaction), one per wallet, picked at random with a fixed seed:
//    mostly USDC, some SOL, one USDT when there is one.
// 3. Receipts, synthetic: the payment's value at its time in a receipt currency (USDC, USDT: CoinGecko market
//    chart, nearest point; SOL: the Orca SOL/USDC pool's one-minute candle times CoinGecko's USD rate), less
//    a fee the payment included (0, 0.5, 1.5 or 2.5%), or in two cases 3% above it (a discount: the payment
//    was worth less than the total). Printed 0 to 8 minutes before the payment, as local time in the
//    currency's zone; two receipts print no time.
// 4. Negative receipts on the same wallets: totals and days that fit none of their payments.
//
// The output holds other people's wallet addresses and payment signatures: it stays out of git (*.local.json).
// CoinGecko responses stay in memory; only receipt totals derived from them are written. Keys are read from
// the environment and never printed.

import fs from "node:fs";

const OUT = process.argv[2] ?? "research/quality/cases.test.local.json";
const SEED = Number(process.argv[3] ?? 20261212);
const CG_KEY = process.env.COINGECKO_API_KEY;
const HELIUS_KEY = process.env.HELIUS_API_KEY;
if (!CG_KEY || !HELIUS_KEY) throw new Error("COINGECKO_API_KEY and HELIUS_API_KEY must be set (node --env-file=...)");

const CG = "https://pro-api.coingecko.com/api/v3";
/** Public exchange hot wallet: its withdrawals lead to ordinary people's wallets. */
const HOT_WALLET = "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Helius' mint for native SOL in getTransfersByAddress. */
const NATIVE_SOL = "So11111111111111111111111111111111111111111";
/** CoinGecko's token address for native SOL rows. */
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ORCA_SOL_USDC = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
/** Below these a movement is dust for the server too (tokens.ts). */
const MIN_AMOUNT = { USDC: 0.01, USDT: 0.01, SOL: 0.001 };
const COIN_ID = { USDC: "usd-coin", USDT: "tether", SOL: "solana" };

const STYLES = [
  { currency: "UAH", timeZone: "Europe/Kyiv", place: "Kyiv" },
  { currency: "EUR", timeZone: "Europe/Lisbon", place: "Lisbon" },
  { currency: "PLN", timeZone: "Europe/Warsaw", place: "Warsaw" },
  { currency: "USD", timeZone: "America/New_York", place: "New York" },
  { currency: "GBP", timeZone: "Europe/London", place: "London" },
];
const FEES = [0, 0.005, 0.015, 0.025];
const DISCOUNT = 0.03;
const POSITIVES = 15;
const MIX = { USDT: 1, SOL: 4 }; // the rest USDC
const SPEND_USD = [5, 500];
const MAX_PAYMENTS = 30;
const MAX_CHECKS = 160;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The server's search window (match-service.ts). */
const WINDOW = { beforeMs: 2 * HOUR_MS, afterMs: 48 * HOUR_MS };

const NOW_MS = (Math.floor(Date.now() / 1000) - 60) * 1000;
const START_MS = NOW_MS - 6 * DAY_MS;

/* ---------- Randomness with a seed ---------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const pickOne = (list) => list[Math.floor(rand() * list.length)];

/* ---------- HTTP: CoinGecko and Helius, paced, with retries; errors carry no URL or key ---------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const calls = { coingecko: 0, helius: 0 };
let nextCgSlot = 0;

async function cgGet(path, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) qs.set(k, String(v));
  const what = path.split("/").slice(1, 3).join("/");
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const slot = Math.max(now, nextCgSlot);
    nextCgSlot = slot + 160; // at most ~6 calls a second; the plan allows 500 a minute
    if (slot > now) await sleep(slot - now);
    let status = 0;
    let body = null;
    try {
      const res = await fetch(`${CG}${path}?${qs}`, {
        headers: { accept: "application/json", "x-cg-pro-api-key": CG_KEY },
        signal: AbortSignal.timeout(30_000),
      });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch {
      status = 0;
    }
    calls.coingecko++;
    if (status === 200 && body) return body;
    if ((status === 0 || status === 429 || status >= 500) && attempt < 4) {
      await sleep(1500 * 2 ** attempt);
      continue;
    }
    throw new Error(`CoinGecko ${what}: HTTP ${status}`);
  }
}

async function heliusRpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let body = null;
    try {
      const res = await fetch(`https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch {
      status = 0;
    }
    calls.helius++;
    if (status === 200 && body && !body.error) return body.result;
    if ((status === 0 || status === 429 || status >= 500) && attempt < 4) {
      await sleep(1500 * 2 ** attempt);
      continue;
    }
    throw new Error(`Helius ${method}: HTTP ${status}${body?.error ? `, JSON-RPC error ${body.error.code}` : ""}`);
  }
}

/* ---------- Transfers ---------- */

function parseTransfer(row) {
  const a = row?.attributes;
  if (!a) return null;
  const timeMs = Date.parse(a.block_timestamp);
  let amount = Number(a.amount);
  if (!Number.isFinite(amount) && /^\d+$/.test(String(a.amount_raw)) && Number.isInteger(a.decimals)) {
    amount = Number(a.amount_raw) / 10 ** a.decimals;
  }
  if (typeof a.tx_hash !== "string" || !Number.isFinite(timeMs) || !Number.isFinite(amount) || amount < 0) return null;
  return {
    id: typeof row.id === "string" ? row.id : `${a.tx_hash}:${a.token_address}:${a.from_address}:${a.to_address}:${amount}`,
    signature: a.tx_hash,
    timeMs,
    direction: a.direction,
    token: a.token_address ?? "",
    amount,
    from: a.from_address ?? "",
    to: a.to_address ?? "",
  };
}

/** CoinGecko wallet transfers in [fromMs, toMs], both directions unless given; `complete` false when pages ran out. */
async function walletTransfers(wallet, fromMs, toMs, { direction, token, maxPages = 2 } = {}) {
  const rows = [];
  const seen = new Set();
  let cursor = null;
  let pages = 0;
  do {
    const body = await cgGet(`/onchain/networks/solana/wallets/${wallet}/transfers`, {
      from: Math.floor(fromMs / 1000),
      to: Math.floor(toMs / 1000),
      direction,
      token,
      per_page: 300,
      cursor,
    });
    for (const raw of Array.isArray(body.data) ? body.data : []) {
      const t = parseTransfer(raw);
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        rows.push(t);
      }
    }
    const next = body.meta?.next_cursor;
    cursor = typeof next === "string" && next.length > 0 ? next : null;
    pages++;
  } while (cursor && pages < maxPages);
  return { rows, complete: cursor === null };
}

/** Native SOL sent from `wallet` in [fromMs, toMs], from Helius, as the server reads it (helius.ts). */
async function solSent(wallet, fromMs, toMs, maxPages = 2) {
  const rows = [];
  const seen = new Set();
  let token = null;
  let pages = 0;
  do {
    const result = await heliusRpc("getTransfersByAddress", [
      wallet,
      {
        direction: "out",
        mint: NATIVE_SOL,
        solMode: "separate",
        filters: { blockTime: { gte: Math.floor(fromMs / 1000), lte: Math.floor(toMs / 1000) } },
        limit: 100,
        sortOrder: "asc",
        ...(token ? { paginationToken: token } : {}),
      },
    ]);
    for (const r of result?.data ?? []) {
      if (r.mint !== NATIVE_SOL || r.fromUserAccount !== wallet || typeof r.blockTime !== "number") continue;
      const decimals = typeof r.decimals === "number" ? r.decimals : 9;
      const amount = typeof r.amount === "string" && /^\d+$/.test(r.amount) ? Number(r.amount) / 10 ** decimals : Number(r.uiAmount);
      if (!Number.isFinite(amount) || amount < 0) continue;
      const key = `${r.signature}:${r.transactionIdx}.${r.instructionIdx}.${r.innerInstructionIdx}:${r.toUserAccount}:${amount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ signature: r.signature, timeMs: r.blockTime * 1000, to: r.toUserAccount ?? "", amount });
    }
    const next = result?.paginationToken;
    token = typeof next === "string" && next.length > 0 ? next : null;
    pages++;
  } while (token && pages < maxPages);
  return { rows, complete: token === null };
}

/**
 * Outgoing payments as the server builds them (payments.ts): one per transaction and token, summed, without
 * transfers to the wallet itself and dust. `kind` is "swap" when a token came back to the wallet in the same
 * transaction, else "transfer".
 */
function paymentsOf(wallet, cgRows, solRows) {
  const groups = new Map();
  const add = (signature, timeMs, symbol, amount, to) => {
    if (to === wallet || !(amount > 0)) return;
    const key = `${signature}:${symbol}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { signature, timeMs, symbol, amount, largest: amount, to });
    else {
      g.amount += amount;
      if (amount > g.largest) {
        g.largest = amount;
        g.to = to;
      }
    }
  };
  for (const r of cgRows) {
    if (r.direction !== "out" || (r.from && r.from !== wallet)) continue;
    const symbol = r.token === USDC_MINT ? "USDC" : r.token === USDT_MINT ? "USDT" : null;
    if (symbol) add(r.signature, r.timeMs, symbol, r.amount, r.to);
  }
  for (const s of solRows) add(s.signature, s.timeMs, "SOL", s.amount, s.to);
  const cameBack = new Set(cgRows.filter((r) => r.direction === "in" && (!r.to || r.to === wallet)).map((r) => r.signature));
  return [...groups.values()]
    .filter((p) => p.amount >= MIN_AMOUNT[p.symbol])
    .map((p) => ({ signature: p.signature, timeMs: p.timeMs, symbol: p.symbol, amount: p.amount, kind: cameBack.has(p.signature) ? "swap" : "transfer" }))
    .sort((a, b) => a.timeMs - b.timeMs || a.signature.localeCompare(b.signature));
}

/* ---------- Prices: exact ones for receipt totals, hourly ones for rough checks ---------- */

const nearestPoint = (points, ms) => {
  let best = null;
  for (const p of points) if (!best || Math.abs(p[0] - ms) < Math.abs(best[0] - ms)) best = p;
  return best;
};

async function chart(coinId, vs, fromMs, toMs) {
  const body = await cgGet(`/coins/${coinId}/market_chart/range`, {
    vs_currency: vs,
    from: Math.floor(fromMs / 1000),
    to: Math.floor(Math.min(toMs, NOW_MS) / 1000),
    precision: "full",
  });
  return (Array.isArray(body.prices) ? body.prices : []).filter((p) => Array.isArray(p) && p[0] > 0 && p[1] > 0).sort((a, b) => a[0] - b[0]);
}

/** CoinGecko's own USD-to-`vs` rate at the timestamp nearest to `ms`: a coin's price in both at that timestamp. */
async function usdTo(vs, coinId, ms) {
  if (vs === "usd") return 1;
  const [usd, fiat] = await Promise.all([chart(coinId, "usd", ms - 3 * HOUR_MS, ms + 3 * HOUR_MS), chart(coinId, vs, ms - 3 * HOUR_MS, ms + 3 * HOUR_MS)]);
  const usdAt = new Map(usd.map(([t, p]) => [t, p]));
  let best = null;
  for (const [t, p] of fiat) {
    const u = usdAt.get(t);
    if (u && (!best || Math.abs(t - ms) < Math.abs(best.t - ms))) best = { t, rate: p / u };
  }
  if (!best || Math.abs(best.t - ms) > 2 * HOUR_MS) throw new Error(`no USD rate for ${vs}`);
  return best.rate;
}

/** SOL in USD: close of the Orca SOL/USDC pool's candle of the payment's minute, or the nearest traded minute within 5. */
async function solUsdAt(ms) {
  const minuteSec = Math.floor(ms / MINUTE_MS) * 60;
  const body = await cgGet(`/onchain/networks/solana/pools/${ORCA_SOL_USDC}/ohlcv/minute`, {
    aggregate: 1,
    before_timestamp: Math.min(minuteSec + 300, Math.floor(NOW_MS / 1000)),
    limit: 11,
    currency: "usd",
    token: "base",
    include_empty_intervals: "true",
  });
  let best = null;
  let bestDistance = Infinity;
  for (const c of body?.data?.attributes?.ohlcv_list ?? []) {
    const [t, , , , close, volume] = c.map(Number);
    if (!(volume > 0) || !(close > 0)) continue;
    const away = Math.abs(t - minuteSec) / 60;
    if (away > 5) continue;
    const distance = away === 0 ? -1 : Math.abs(t * 1000 + 30_000 - ms);
    if (distance < bestDistance) {
      best = close;
      bestDistance = distance;
    }
  }
  if (best === null) throw new Error("no SOL candle near the payment");
  return best;
}

/** What the payment was worth at its time in `currency`. */
async function valueAt(payment, currency) {
  const vs = currency.toLowerCase();
  if (payment.symbol === "SOL") return payment.amount * (await solUsdAt(payment.timeMs)) * (await usdTo(vs, "solana", payment.timeMs));
  const points = await chart(COIN_ID[payment.symbol], vs, payment.timeMs - 3 * HOUR_MS, payment.timeMs + 3 * HOUR_MS);
  const p = nearestPoint(points, payment.timeMs);
  if (!p || Math.abs(p[0] - payment.timeMs) > 2 * HOUR_MS) throw new Error("no price near the payment");
  return payment.amount * p[1];
}

/** Hourly series over the six days, for rough values only (eligibility, what a negative receipt must avoid). */
const rough = { solUsd: [], usdTo: {} };
function roughUsd(p) {
  if (p.symbol !== "SOL") return p.amount;
  const point = nearestPoint(rough.solUsd, p.timeMs);
  return point ? p.amount * point[1] : NaN;
}
function roughIn(p, currency) {
  const usd = roughUsd(p);
  if (currency === "USD") return usd;
  const point = nearestPoint(rough.usdTo[currency] ?? [], p.timeMs);
  return point ? usd * point[1] : NaN;
}
function roughUsdToFiat(currency, ms) {
  if (currency === "USD") return 1;
  return nearestPoint(rough.usdTo[currency], ms)[1];
}

/* ---------- Local time ---------- */

const formatters = new Map();
function wallClock(ms, zone) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, parts: p };
}
function zoneOffsetMs(ms, zone) {
  const p = wallClock(ms, zone).parts;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
function localToUtcMs(date, time, zone) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  return wall - zoneOffsetMs(wall - zoneOffsetMs(wall, zone), zone);
}
function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function localDay(date, zone) {
  return { startMs: localToUtcMs(date, "00:00", zone), endMs: localToUtcMs(addDays(date, 1), "00:00", zone) };
}

/** The server's search window for a receipt (match-service.ts searchWindow): `toMs` capped at now, `endMs` not. */
function searchWindow(receipt) {
  let fromMs;
  let endMs;
  if (receipt.time !== null) {
    const at = localToUtcMs(receipt.date, receipt.time, receipt.timeZone);
    fromMs = at - WINDOW.beforeMs;
    endMs = at + WINDOW.afterMs;
  } else {
    const day = localDay(receipt.date, receipt.timeZone);
    fromMs = day.startMs - WINDOW.beforeMs;
    endMs = day.endMs + WINDOW.afterMs;
  }
  return { fromMs, toMs: Math.min(endMs, NOW_MS), endMs };
}
const inWindow = (w, p) => p.timeMs >= w.fromMs && p.timeMs <= w.toMs;
/** A window wholly inside the data read and over an hour ago, so payments made later cannot enter it. */
const settled = (w) => w.fromMs >= START_MS && w.endMs <= NOW_MS - HOUR_MS;

const round2 = (n) => Math.round(n * 100) / 100;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const pct = (x) => `${Math.round(x * 1000) / 10}%`;

/* ---------- 1. Wallets ---------- */

console.log(`Data window ${iso(START_MS)} .. ${iso(NOW_MS)}, seed ${SEED}`);

rough.solUsd = await chart("solana", "usd", START_MS - 3 * HOUR_MS, NOW_MS);
for (const s of STYLES) if (s.currency !== "USD") rough.usdTo[s.currency] = await chart("usd-coin", s.currency.toLowerCase(), START_MS - 3 * HOUR_MS, NOW_MS);

const recipients = { USDC: new Map(), SOL: new Map() };
for (let k = 0; k < 10; k++) {
  const fromMs = START_MS + 2 * HOUR_MS + k * 13 * HOUR_MS;
  const { rows } = await walletTransfers(HOT_WALLET, fromMs, fromMs + HOUR_MS, { direction: "out", token: USDC_MINT, maxPages: 1 });
  for (const r of rows) {
    if (r.to && r.to !== HOT_WALLET && r.amount >= SPEND_USD[0] && r.amount <= 5000) recipients.USDC.set(r.to, (recipients.USDC.get(r.to) ?? 0) + 1);
  }
}
for (let k = 0; k < 6; k++) {
  const fromMs = START_MS + 3 * HOUR_MS + k * 20 * HOUR_MS;
  const { rows } = await solSent(HOT_WALLET, fromMs, fromMs + 15 * MINUTE_MS, 1);
  for (const r of rows) {
    const usd = roughUsd({ symbol: "SOL", amount: r.amount, timeMs: r.timeMs });
    if (r.to && r.to !== HOT_WALLET && usd >= SPEND_USD[0] && usd <= 5000) recipients.SOL.set(r.to, (recipients.SOL.get(r.to) ?? 0) + 1);
  }
}
console.log(`Withdrawal recipients sampled: ${recipients.USDC.size} of USDC, ${recipients.SOL.size} of SOL`);

// Two USDC recipients, then one SOL recipient, each list in random order.
const usdcQueue = shuffle([...recipients.USDC.keys()]);
const solQueue = shuffle([...recipients.SOL.keys()].filter((a) => !recipients.USDC.has(a)));
const queue = [];
while (usdcQueue.length || solQueue.length) {
  for (let i = 0; i < 2 && usdcQueue.length; i++) queue.push({ address: usdcQueue.shift(), source: "USDC" });
  if (solQueue.length) queue.push({ address: solQueue.shift(), source: "SOL" });
}

const isSpending = (p) =>
  p.timeMs >= START_MS + 3 * HOUR_MS && p.timeMs <= NOW_MS - 2 * HOUR_MS && roughUsd(p) >= SPEND_USD[0] && roughUsd(p) <= SPEND_USD[1];

async function checkWallet(address) {
  const cg = await walletTransfers(address, START_MS, NOW_MS, { maxPages: 2 });
  if (!cg.complete) return { address, skip: "busy" };
  const visible = new Set(
    cg.rows.filter((r) => r.direction === "out" && [USDC_MINT, USDT_MINT, SYSTEM_PROGRAM].includes(r.token)).map((r) => `${r.signature}:${r.token}`),
  );
  if (visible.size > MAX_PAYMENTS + 10) return { address, skip: "busy" };
  const sol = await solSent(address, START_MS, NOW_MS, 2);
  if (!sol.complete) return { address, skip: "busy" };
  const payments = paymentsOf(address, cg.rows, sol.rows);
  if (payments.length < 1) return { address, skip: "no payments" };
  if (payments.length > MAX_PAYMENTS) return { address, skip: "busy" };
  return { address, payments };
}

const pool = [];
const skipped = { busy: 0, "no payments": 0, error: 0 };
const have = (symbol) => pool.filter((w) => w.payments.some((p) => p.symbol === symbol && p.kind === "transfer" && isSpending(p))).length;
let checked = 0;
for (let i = 0; i < queue.length && checked < MAX_CHECKS; i += 4) {
  const batch = queue.slice(i, Math.min(i + 4, queue.length));
  const results = await Promise.all(batch.map((c) => checkWallet(c.address).catch(() => ({ address: c.address, skip: "error" }))));
  checked += batch.length;
  for (const [j, r] of results.entries()) {
    if (r.skip) skipped[r.skip]++;
    else pool.push({ ...r, source: batch[j].source });
  }
  if (have("USDC") >= 18 && have("SOL") >= 7 && (have("USDT") >= 1 || checked >= 120)) break;
}
console.log(
  `Wallets checked: ${checked}; sparse: ${pool.length}; skipped: ${skipped.busy} busy, ${skipped["no payments"]} without payments, ${skipped.error} errors`,
);
console.log(`Sparse wallets with a plain 5-500 USD payment: USDC ${have("USDC")}, SOL ${have("SOL")}, USDT ${have("USDT")}`);

/* ---------- 2. Payments ---------- */

const used = new Set();
const chosen = [];
function choose(symbol, count) {
  for (const allowSwaps of [false, true]) {
    for (const w of shuffle(pool)) {
      if (chosen.filter((c) => c.payment.symbol === symbol).length >= count) return;
      if (used.has(w.address)) continue;
      const options = w.payments.filter((p) => p.symbol === symbol && isSpending(p) && (allowSwaps || p.kind === "transfer"));
      if (options.length === 0) continue;
      used.add(w.address);
      chosen.push({ wallet: w, payment: pickOne(options) });
    }
  }
}
choose("USDT", MIX.USDT);
choose("SOL", MIX.SOL);
choose("USDC", POSITIVES - chosen.length);
if (chosen.length < POSITIVES) console.log(`Only ${chosen.length} payments could be chosen`);

/* ---------- 3. Receipts for the chosen payments ---------- */

const order = shuffle(chosen.map((_, i) => i));
const variants = new Map(); // index -> { discount, timeless }
order.forEach((idx, k) => variants.set(idx, { discount: k < 2, timeless: k >= 2 && k < 4 }));
const styleOrder = shuffle(chosen.map((_, i) => i));
const feeOrder = shuffle(chosen.map((_, i) => i).filter((i) => !variants.get(i).discount));

const cases = [];
for (const [i, c] of chosen.entries()) {
  const style = STYLES[styleOrder.indexOf(i) % STYLES.length];
  const { discount, timeless } = variants.get(i);
  const fee = discount ? null : FEES[feeOrder.indexOf(i) % FEES.length];
  const offsetMin = Math.floor(rand() * 9);
  const printedMs = c.payment.timeMs - offsetMin * MINUTE_MS;
  const local = wallClock(printedMs, style.timeZone);
  const value = await valueAt(c.payment, style.currency);
  const total = round2(discount ? value * (1 + DISCOUNT) : value * (1 - fee));
  const receipt = {
    date: local.date,
    time: timeless ? null : local.time,
    timeZone: style.timeZone,
    amount: total,
    currency: style.currency,
    merchant: null,
    unsure: [],
  };
  const w = searchWindow(receipt);
  const others = c.wallet.payments.filter((p) => p.signature !== c.payment.signature && inWindow(w, p));
  const similar = others.filter((p) => Math.abs(roughIn(p, style.currency) / total - 1) <= 0.05).length;
  const how = discount
    ? `total ${pct(DISCOUNT)} above the payment's value (a discount: paid less)`
    : fee === 0
      ? "total equal to the payment's value"
      : `payment includes a ${pct(fee)} fee`;
  const when = timeless ? "receipt prints no time" : `printed ${offsetMin} min before the payment`;
  cases.push({
    id: `p${String(cases.length + 1).padStart(2, "0")}`,
    kind: "test",
    note:
      `${c.payment.symbol} ${c.payment.kind}, ${style.currency} receipt (${style.place}), ${how}, ${when}; ` +
      `${others.length} other payment(s) of the wallet in the search window, ${similar} within 5% of the total`,
    design: {
      token: c.payment.symbol,
      paymentKind: c.payment.kind,
      currency: style.currency,
      fee,
      discount: discount ? DISCOUNT : null,
      offsetMin,
      timePrinted: !timeless,
      walletPayments6d: c.wallet.payments.length,
      othersInWindow: others.length,
      similarInWindow: similar,
    },
    wallet: c.wallet.address,
    receipt,
    expected: c.payment.signature,
  });
}

/* ---------- 4. Negative receipts ---------- */

const negStyles = shuffle(STYLES);
const negWallets = shuffle(chosen.map((c) => c.wallet));
const fallbackWallets = shuffle(pool.filter((w) => !used.has(w.address)));
const positiveAnchors = new Set(chosen.map((c) => c.payment.signature));
const negUsed = new Set();
const negatives = [];

/** A receipt printed a few minutes before a real payment, its total `factor` times the payment's value. */
async function anchoredNegative(style, factor, label, tolerance) {
  for (const walls of [negWallets, fallbackWallets]) {
    for (const reuseAnchor of [false, true]) {
      for (const w of walls) {
        if (negUsed.has(w.address)) continue;
        for (const p of shuffle(w.payments.filter((x) => isSpending(x) && reuseAnchor === positiveAnchors.has(x.signature)))) {
          const offsetMin = 2 + Math.floor(rand() * 5);
          const local = wallClock(p.timeMs - offsetMin * MINUTE_MS, style.timeZone);
          const draft = { date: local.date, time: local.time, timeZone: style.timeZone, amount: 0, currency: style.currency, merchant: null, unsure: [] };
          const win = searchWindow(draft);
          if (!settled(win)) continue;
          const roughTotal = roughIn(p, style.currency) * factor;
          const others = w.payments.filter((x) => x.signature !== p.signature && inWindow(win, x));
          const clash = others.some((x) => {
            const d = roughIn(x, style.currency) / roughTotal - 1;
            return !(d < -tolerance || d > tolerance);
          });
          if (clash) continue;
          const total = round2((await valueAt(p, style.currency)) * factor);
          negUsed.add(w.address);
          return {
            wallet: w.address,
            receipt: { ...draft, amount: total },
            note: `Negative: printed ${offsetMin} min before a real ${p.symbol} payment, ${label}; no other payment of the wallet in the search window within ${pct(tolerance)} of the total${reuseAnchor ? " (same payment as a positive case)" : ""}`,
            design: { negative: label, anchorToken: p.symbol, factor, othersInWindow: others.length },
          };
        }
      }
    }
  }
  return null;
}

/** A receipt (no time printed) on a local day whose whole search window holds no payment of the wallet. */
function quietDayNegative(style) {
  for (const w of [...negWallets, ...fallbackWallets]) {
    if (negUsed.has(w.address)) continue;
    for (let d = 0; d < 7; d++) {
      const date = wallClock(START_MS + d * DAY_MS, style.timeZone).date;
      const draft = { date, time: null, timeZone: style.timeZone, amount: 0, currency: style.currency, merchant: null, unsure: [] };
      const win = searchWindow(draft);
      if (!settled(win) || w.payments.some((p) => inWindow(win, p))) continue;
      const spend = w.payments.filter(isSpending).map((p) => roughIn(p, style.currency)).sort((a, b) => a - b);
      const typical = spend.length ? spend[Math.floor(spend.length / 2)] : 40 * roughUsdToFiat(style.currency, win.fromMs);
      negUsed.add(w.address);
      return {
        wallet: w.address,
        receipt: { ...draft, amount: round2(typical) },
        note: "Negative: no time printed, a local day whose search window (two hours before to two days after) holds no payment of the wallet; total of a typical payment of the wallet",
        design: { negative: "quiet day", othersInWindow: 0 },
      };
    }
  }
  return null;
}

/** A receipt (no time printed) on the wallet's busiest day, with a total at least `gap` away from every payment around it. */
function busyDayNegative(style, gap) {
  const options = [];
  for (const w of [...negWallets, ...fallbackWallets]) {
    if (negUsed.has(w.address)) continue;
    for (let d = 0; d < 7; d++) {
      const date = wallClock(START_MS + d * DAY_MS, style.timeZone).date;
      const draft = { date, time: null, timeZone: style.timeZone, amount: 0, currency: style.currency, merchant: null, unsure: [] };
      const win = searchWindow(draft);
      if (!settled(win)) continue;
      const day = localDay(date, style.timeZone);
      const sameDay = w.payments.filter((p) => p.timeMs >= day.startMs && p.timeMs < day.endMs).length;
      const around = w.payments.filter((p) => inWindow(win, p));
      if (sameDay >= 2) options.push({ w, draft, sameDay, around });
    }
  }
  options.sort((a, b) => b.sameDay - a.sameDay || b.around.length - a.around.length);
  for (const o of options) {
    const values = o.around.map((p) => roughIn(p, style.currency)).filter((v) => v > 0).sort((a, b) => a - b);
    const fx = roughUsdToFiat(style.currency, localDay(o.draft.date, style.timeZone).startMs);
    const tries = [values[0] / 1.6, values[values.length - 1] * 1.6];
    for (let k = 1; k < values.length; k++) tries.push(Math.sqrt(values[k - 1] * values[k]));
    let best = null;
    for (const t of tries) {
      if (!(t >= 5 * fx && t <= 600 * fx)) continue;
      const distance = Math.min(...values.map((v) => Math.abs(Math.log(t / v))));
      if (!best || distance > best.distance) best = { t, distance };
    }
    if (!best || best.distance < Math.log(gap)) continue;
    negUsed.add(o.w.address);
    return {
      wallet: o.w.address,
      receipt: { ...o.draft, amount: round2(best.t) },
      note: `Negative: no time printed, the wallet's busiest day in the data (${o.sameDay} payments that day, ${o.around.length} in the search window); total at least ${pct(gap - 1)} away from every one of them`,
      design: { negative: "busy day", othersInWindow: o.around.length },
    };
  }
  return null;
}

const plans = [
  (s) => anchoredNegative(s, 1.37, "total 37% above its value", 0.25),
  (s) => anchoredNegative(s, 0.63, "total 37% below its value", 0.25),
  (s) => anchoredNegative(s, 1.12, "total 12% above its value (the payment falls 11% short)", 0.25),
  (s) => quietDayNegative(s),
  (s) => busyDayNegative(s, 1.37),
];
for (const [k, plan] of plans.entries()) {
  const n = await plan(negStyles[k]);
  if (n) negatives.push(n);
  else console.log(`Negative ${k + 1}: no wallet fits, left out`);
}
for (const n of negatives) {
  cases.push({
    id: `n${String(cases.filter((c) => c.expected === null).length + 1).padStart(2, "0")}`,
    kind: "test",
    note: n.note,
    design: { ...n.design, currency: n.receipt.currency, timePrinted: n.receipt.time !== null },
    wallet: n.wallet,
    receipt: n.receipt,
    expected: null,
  });
}

fs.writeFileSync(OUT, JSON.stringify(cases, null, 1) + "\n");

const by = (f) => Object.entries(cases.reduce((m, c) => ((m[f(c)] = (m[f(c)] ?? 0) + 1), m), {})).map(([k, v]) => `${k} ${v}`).join(", ");
console.log(`\n${cases.length} cases written to ${OUT}`);
console.log(`Positive: ${by((c) => (c.expected ? c.design.token : "negative"))}`);
console.log(`Payment kind: ${by((c) => (c.expected ? c.design.paymentKind : "negative"))}`);
console.log(`Currency: ${by((c) => c.receipt.currency)}`);
console.log(`Time printed: ${by((c) => (c.receipt.time ? "yes" : "no"))}`);
console.log(`Calls: CoinGecko ${calls.coingecko}, Helius ${calls.helius} (10 credits each)`);
