import type { ReceiptFields } from './design/contract'

/**
 * The judge path: a receipt made for the demo (marked SAMPLE) whose total belongs to a real public mainnet
 * USDC payment. The server searches that payment's wallet instead of the connected one, prices it live and
 * the proof says it is a sample. Keep these fields in step with server/src/lib/sample.ts.
 */
export const SAMPLE_FIELDS: ReceiptFields = {
  date: '2026-12-10',
  time: '21:53',
  timeZone: 'Europe/Kyiv',
  amount: 2215,
  currency: 'UAH',
  merchant: 'SAMPLE Bistro Podil',
  unsure: [],
}

export const SAMPLE_RECEIPT_ASSET: number = require('../assets/sample/sample-receipt.png')
