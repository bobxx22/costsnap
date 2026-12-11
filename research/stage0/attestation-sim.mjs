// Run from a folder with @solana/kit, @solana-program/memo and @solana-program/compute-budget installed:
//   node --env-file=.env research/stage0/attestation-sim.mjs <any funded mainnet address>
// Mainnet simulation of the attestation transaction: fee payer = a funded mainnet account (not signed,
// sigVerify off), the wallet's signature is checked by the Ed25519 precompile during execution.
import crypto from 'node:crypto'
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
} from '@solana/kit'
import { getAddMemoInstruction } from '@solana-program/memo'
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from '@solana-program/compute-budget'

const rpc = createSolanaRpc(`https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`)
const FEE_PAYER = address(process.argv[2]) // any funded mainnet system account, only for the simulation
const user = await createKeyPairSignerFromPrivateKeyBytes(crypto.randomBytes(32)) // the wallet, 0 SOL, never on chain before

const message = [
  'CostSnap attestation v1',
  'receipt_sha256: 9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7a',
  'payment: 5kQm3Wb1nqR8sGkC7vYjZx2hT9pLaE4dF6uN1cV8bX3rM2oPq7sYtUv9wZxA1bC2dE3fG4hJ5kL6mN7pQ8rS9tU',
  'paid: 44.37 USDC at 2026-12-10T19:17:42Z',
  'rate: 1 USDC = 41.49 UAH (5m, CoinGecko, 2026-12-10T19:15:00Z)',
  'value: 1840.91 UAH',
  'receipt: 1840.00 UAH on 2026-12-10 21:14 Europe/Kyiv',
  `signer: ${user.address}`,
].join('\n')
const enc = new TextEncoder()
const signature = await signBytes(user.keyPair.privateKey, enc.encode(message))
const pubkey = getAddressEncoder().encode(user.address)

function ed25519Ix(messageIxIndex, msgLen) {
  const data = new Uint8Array(16 + 32 + 64)
  const v = new DataView(data.buffer)
  data[0] = 1
  v.setUint16(2, 48, true)
  v.setUint16(4, 2, true) // this instruction's index in the transaction (after two compute-budget instructions)
  v.setUint16(6, 16, true)
  v.setUint16(8, 2, true)
  v.setUint16(10, 0, true)
  v.setUint16(12, msgLen, true)
  v.setUint16(14, messageIxIndex, true)
  data.set(pubkey, 16)
  data.set(signature, 48)
  return { programAddress: address('Ed25519SigVerify111111111111111111111111111'), accounts: [], data }
}

async function simulate(label, memoText) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send()
  const tx = compileTransaction(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(FEE_PAYER, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
      (m) =>
        appendTransactionMessageInstructions(
          [getSetComputeUnitLimitInstruction({ units: 60_000 }), getSetComputeUnitPriceInstruction({ microLamports: 50_000n }), ed25519Ix(3, enc.encode(memoText).length), getAddMemoInstruction({ memo: memoText })],
          m,
        ),
    ),
  )
  const wire = getBase64EncodedWireTransaction(tx)
  const r = await rpc.simulateTransaction(wire, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true }).send()
  const err = r.value.err ? JSON.stringify(r.value.err, (k, v) => (typeof v === 'bigint' ? Number(v) : v)) : null
  console.log(`${label}: ${err ? 'refused ' + err : 'accepted'}, units ${r.value.unitsConsumed}, size ${Buffer.from(wire, 'base64').length} bytes`)
  return r
}

await simulate('genuine text', message)
await simulate('amount changed after signing', message.replace('1840.91', '1940.91'))
await simulate('another signer named', message.replace(user.address, FEE_PAYER))
const fees = await rpc.getRecentPrioritizationFees([address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')]).send()
const vals = fees.map((f) => Number(f.prioritizationFee)).sort((a, b) => a - b)
console.log('recent priority fees (micro-lamports/CU) for memo: median', vals[Math.floor(vals.length / 2)], 'p75', vals[Math.floor(vals.length * 0.75)], 'max', vals.at(-1))
console.log('cost per attestation at 60k CU and 50,000 micro-lamports/CU:', (5000 + (60_000 * 50_000) / 1e6) / 1e9, 'SOL')
