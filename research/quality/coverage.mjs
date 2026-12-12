// Side check for the matching measurement: the test payments and the server both read USDC and USDT
// payments from CoinGecko wallet transfers, so a payment that source misses could never show up as
// "missed". This compares it with an independent reader, Helius getTransfersByAddress, for the wallets of
// a cases file: outgoing USDC and USDT transfers over the last six days, by transaction.
//
//   node --env-file=<file with COINGECKO_API_KEY and HELIUS_API_KEY> research/quality/coverage.mjs <cases.json>
//
// Prints counts only. Nothing is written; keys are never printed.

import fs from "node:fs";

const casesFile = process.argv[2];
if (!casesFile) throw new Error("usage: node research/quality/coverage.mjs <cases.json>");
const CG_KEY = process.env.COINGECKO_API_KEY;
const HELIUS_KEY = process.env.HELIUS_API_KEY;
if (!CG_KEY || !HELIUS_KEY) throw new Error("COINGECKO_API_KEY and HELIUS_API_KEY must be set (node --env-file=...)");

const MINTS = { USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" };
/** Smaller amounts are dust for the server too. */
const MIN_AMOUNT = 0.01;
const wallets = [...new Set(JSON.parse(fs.readFileSync(casesFile, "utf8")).map((c) => c.wallet))];
const nowSec = Math.floor(Date.now() / 1000);
const fromSec = nowSec - 6 * 86_400 + 3_600;
const toSec = nowSec - 3_600;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function json(url, init, what) {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let body = null;
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
      status = res.status;
      body = await res.json().catch(() => null);
    } catch {
      status = 0;
    }
    if (status === 200 && body && !body.error) return body;
    if ((status === 0 || status === 429 || status >= 500) && attempt < 4) {
      await sleep(1500 * 2 ** attempt);
      continue;
    }
    throw new Error(`${what}: HTTP ${status}${body?.error?.code ? `, JSON-RPC error ${body.error.code}` : ""}`);
  }
}

/** Signature -> amount sent, from CoinGecko wallet transfers (as the server reads them, payments.ts). */
async function fromCoinGecko(wallet, mint) {
  const sent = new Map();
  let cursor = null;
  do {
    const qs = new URLSearchParams({ from: fromSec, to: toSec, direction: "out", token: mint, per_page: 300, ...(cursor ? { cursor } : {}) });
    const body = await json(
      `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/wallets/${wallet}/transfers?${qs}`,
      { headers: { accept: "application/json", "x-cg-pro-api-key": CG_KEY } },
      "CoinGecko wallet transfers",
    );
    for (const row of body.data ?? []) {
      const a = row.attributes ?? {};
      if (a.direction !== "out" || a.token_address !== mint || (a.from_address && a.from_address !== wallet) || a.to_address === wallet) continue;
      sent.set(a.tx_hash, (sent.get(a.tx_hash) ?? 0) + Number(a.amount));
    }
    cursor = body.meta?.next_cursor || null;
    await sleep(200);
  } while (cursor);
  return sent;
}

/** Signature -> amount sent, from Helius getTransfersByAddress. */
async function fromHelius(wallet, mint) {
  const sent = new Map();
  let token = null;
  do {
    const body = await json(
      `https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransfersByAddress",
          params: [
            wallet,
            { direction: "out", mint, filters: { blockTime: { gte: fromSec, lte: toSec } }, limit: 100, sortOrder: "asc", ...(token ? { paginationToken: token } : {}) },
          ],
        }),
      },
      "Helius getTransfersByAddress",
    );
    for (const row of body.result?.data ?? []) {
      if (row.mint !== mint || row.fromUserAccount !== wallet || row.toUserAccount === wallet) continue;
      const amount = typeof row.amount === "string" && /^\d+$/.test(row.amount) ? Number(row.amount) / 10 ** (row.decimals ?? 6) : Number(row.uiAmount);
      sent.set(row.signature, (sent.get(row.signature) ?? 0) + amount);
    }
    token = body.result?.paginationToken || null;
  } while (token);
  return sent;
}

const counts = { wallets: wallets.length, both: 0, onlyHelius: 0, onlyCoinGecko: 0, amountDiffers: 0 };
for (const wallet of wallets) {
  for (const mint of Object.values(MINTS)) {
    const [cg, helius] = await Promise.all([fromCoinGecko(wallet, mint), fromHelius(wallet, mint)]);
    const keep = (m) => new Map([...m].filter(([, amount]) => amount >= MIN_AMOUNT));
    const a = keep(cg);
    const b = keep(helius);
    for (const [signature, amount] of b) {
      if (!a.has(signature)) counts.onlyHelius++;
      else {
        counts.both++;
        if (Math.abs(a.get(signature) - amount) > 1e-6) counts.amountDiffers++;
      }
    }
    for (const signature of a.keys()) if (!b.has(signature)) counts.onlyCoinGecko++;
  }
}
console.log(`Outgoing USDC and USDT transfers, ${new Date(fromSec * 1000).toISOString()} .. ${new Date(toSec * 1000).toISOString()}`);
console.log(JSON.stringify(counts));
