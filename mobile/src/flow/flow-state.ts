import type { MatchOption } from '../api/types'
import type {
  MatchScreenProps,
  ReadingScreenProps,
  ReceiptFields,
  ResultScreenProps,
  UiError,
} from '../design/contract'
import type { ReceiptFile } from '../receipt/files'

/** One receipt on its way from the photo to the proof. Pure state and reducer, so it can be tested alone. */

export type Source = 'camera' | 'file' | 'sample' | 'manual'
export type ReadingStep = ReadingScreenProps['steps'][number]

export const STEP_LABELS = [
  'Saving the receipt on this phone',
  'Reading date, time, total and currency',
  'Preparing the fields to check',
] as const

export interface FlowState {
  source: Source | null
  file: ReceiptFile | null
  fields: ReceiptFields | null
  steps: ReadingStep[]
  readError: UiError | null
  match: {
    state: 'idle' | MatchScreenProps['state']
    options: MatchOption[]
    suggested: string | null
    error: UiError | null
    /** The wallet, fields and receipt file the options were found for; a change means searching again. */
    key: string | null
    /** SHA-256 of the receipt file the search was made for: the one its texts name. */
    receiptHash: string | null
    /** When the options arrived (ms). Their attestation texts expire on the server after 30 minutes. */
    at: number | null
  }
  /** A transaction signature the person pasted: the search then looks up only that payment. */
  pastedSignature: string | null
  selected: string | null
  signing: ResultScreenProps['signing']
  signError: UiError | null
}

export const initialState: FlowState = {
  source: null,
  file: null,
  fields: null,
  steps: [],
  readError: null,
  match: { state: 'idle', options: [], suggested: null, error: null, key: null, receiptHash: null, at: null },
  pastedSignature: null,
  selected: null,
  signing: 'idle',
  signError: null,
}

export type FlowAction =
  | { type: 'begin'; source: Source; file: ReceiptFile | null; fields: ReceiptFields | null }
  | { type: 'reading'; step: number }
  | { type: 'read-done'; fields: ReceiptFields }
  | { type: 'read-failed'; step: number; error: UiError }
  | { type: 'set-fields'; fields: ReceiptFields }
  | { type: 'paste-signature'; signature: string | null }
  | { type: 'match-start'; key: string; receiptHash: string }
  | { type: 'match-done'; key: string; options: MatchOption[]; suggested: string | null; at: number }
  | { type: 'match-failed'; key: string; error: UiError }
  | { type: 'select'; signature: string }
  | { type: 'signing'; state: ResultScreenProps['signing']; error?: UiError | null }
  | { type: 'leave-result' }
  | { type: 'reset' }

function steps(active: number, failed = false): ReadingStep[] {
  return STEP_LABELS.map((label, i) => ({
    label,
    state: i < active ? 'done' : i === active ? (failed ? 'failed' : 'active') : 'waiting',
  }))
}

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case 'begin':
      return {
        ...initialState,
        source: action.source,
        file: action.file,
        fields: action.fields,
        steps: action.source === 'camera' || action.source === 'file' ? steps(1) : [],
      }
    case 'reading':
      return { ...state, steps: steps(action.step), readError: null }
    case 'read-done':
      return { ...state, steps: steps(STEP_LABELS.length), fields: action.fields, readError: null }
    case 'read-failed':
      return { ...state, steps: steps(action.step, true), readError: action.error }
    case 'set-fields':
      return { ...state, fields: action.fields }
    case 'paste-signature':
      return { ...state, pastedSignature: action.signature }
    case 'match-start':
      return {
        ...state,
        match: {
          state: 'loading',
          options: [],
          suggested: null,
          error: null,
          key: action.key,
          receiptHash: action.receiptHash,
          at: null,
        },
        selected: null,
        signing: 'idle',
        signError: null,
      }
    case 'match-done':
      if (action.key !== state.match.key) return state
      return {
        ...state,
        match: {
          state: action.options.length > 0 ? 'ready' : 'empty',
          options: action.options,
          suggested: action.suggested,
          error: null,
          key: action.key,
          receiptHash: state.match.receiptHash,
          at: action.at,
        },
        selected: action.suggested,
      }
    case 'match-failed':
      if (action.key !== state.match.key) return state
      return {
        ...state,
        match: {
          state: 'error',
          options: [],
          suggested: null,
          error: action.error,
          key: action.key,
          receiptHash: state.match.receiptHash,
          at: null,
        },
      }
    case 'select':
      return { ...state, selected: action.signature, signing: 'idle', signError: null }
    case 'signing':
      return { ...state, signing: action.state, signError: action.error ?? null }
    case 'leave-result':
      // A signing still saving the receipt stops when its result is left (the wallet is not asked); one that reached
      // the wallet or Solana goes on and says how it ended.
      return state.signing === 'uploading' ? { ...state, signing: 'idle', signError: null } : state
    case 'reset':
      return initialState
  }
}

/** The option the user picked, if any. */
export function selectedOption(state: FlowState): MatchOption | undefined {
  return state.match.options.find((o) => o.candidate.payment.signature === state.selected)
}

/**
 * Identifies a search: the same wallet, the same confirmed fields, the same receipt file and the same pasted
 * transaction (or none) give the same answer. The file is part of it because the texts to sign name the file's hash:
 * an answer for an earlier photo of the same receipt must not be taken for the current one.
 */
export function matchKey(
  wallet: string,
  fields: ReceiptFields,
  sample: boolean,
  receiptHash: string,
  pastedSignature: string | null = null,
): string {
  return JSON.stringify([
    wallet,
    sample,
    fields.date,
    fields.time,
    fields.timeZone,
    fields.amount,
    fields.currency,
    receiptHash,
    pastedSignature,
  ])
}
