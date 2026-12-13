import { describe, expect, it } from 'vitest'
import { signInTextProblem } from './sign-in-text'

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const OTHER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

/** A text as server/src/lib/session.ts writes it. */
const text = (wallet = WALLET, nonce = 'AbCdEfGhIjKlMnOpQrStUv', issued = '2026-12-14T00:00:00Z') =>
  [
    'CostSnap sign-in',
    `wallet: ${wallet}`,
    `nonce: ${nonce}`,
    `issued: ${issued}`,
    'Signing this only signs you in to CostSnap. It moves no funds and costs nothing.',
  ].join('\n')

describe('signInTextProblem', () => {
  it('signs a CostSnap sign-in text for the connected wallet, whatever the phone clock says', () => {
    expect(signInTextProblem(text(), WALLET)).toBeNull()
    expect(signInTextProblem(text(WALLET, 'AbCdEfGhIjKlMnOpQrSt-_', '2020-01-01T00:00:00Z'), WALLET)).toBeNull()
  })

  it("refuses another wallet's sign-in", () => {
    expect(signInTextProblem(text(OTHER), WALLET)).toBe('other_wallet')
  })

  it('refuses anything else: a proof text, extra or changed lines, other characters', () => {
    const proof = `CostSnap proof v1\nsigner: ${WALLET}\nreceipt sha256: ${'a'.repeat(64)}`
    const cases = [
      proof,
      `${text()}\nsigner: ${WALLET}`,
      text().replace('It moves no funds', 'It moves funds'),
      text(WALLET, 'short'),
      text(WALLET, 'AbCdEfGhIjKlMnOpQrStUv', '14 Dec 2026'),
      text().replace('CostSnap sign-in', 'CostSnap sign-in v2'),
      text().replace('\n', '\r\n'),
      text(WALLET.replace('7', 'é')),
      '',
    ]
    for (const message of cases) expect(signInTextProblem(message, WALLET)).toBe('mismatch')
  })
})
