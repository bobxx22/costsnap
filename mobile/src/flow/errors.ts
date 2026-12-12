import type { UiError } from '../design/contract'

/** User-facing errors raised on the phone itself (the server sends its own). */
export const ERRORS = {
  signCancelled: { kind: 'sign_rejected', message: 'Signing was cancelled in the wallet.', retryable: true },
  noWallet: {
    kind: 'unknown',
    message: 'No wallet app found. Install Phantom or Solflare, or use the wallet of your Seeker.',
    retryable: true,
  },
  walletFailed: { kind: 'unknown', message: 'The wallet could not sign. Try again.', retryable: true },
  unreadable: {
    kind: 'unreadable_receipt',
    message: "Couldn't read this receipt. Retake it flat and in good light, or type the total.",
    retryable: true,
  },
  fileProblem: { kind: 'unknown', message: 'This file could not be opened. Try a photo or a PDF.', retryable: false },
  proofMismatch: {
    kind: 'unknown',
    message: 'This proof does not match the receipt and payment on screen. Go back and match again.',
    retryable: false,
  },
  otherWallet: {
    kind: 'unknown',
    message: 'This proof was prepared for another wallet. Connect that wallet, or match again.',
    retryable: false,
  },
  noPayments: {
    kind: 'no_payments',
    message: 'No outgoing payment from this wallet near that time.',
    retryable: false,
  },
} satisfies Record<string, UiError>

/** Maps a wallet failure (Seeker Connect error codes) to what the user sees. */
export function walletError(err: unknown): UiError {
  const code = (err as { code?: string } | null)?.code
  if (code === 'no-wallet-found') return ERRORS.noWallet
  if (
    code === 'request-declined' ||
    code === 'authorization-declined' ||
    code === 'cancelled' ||
    code === 'session-closed'
  ) {
    return ERRORS.signCancelled
  }
  return ERRORS.walletFailed
}
