import { File, Paths } from 'expo-file-system'
import { fromUint8Array, toUint8Array } from 'js-base64'
import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react'
import { AppConfig } from '@/constants/app-config'
import { api, NETWORK_ERROR, TOO_LARGE_ERROR } from '../api/client'
import type { MatchOption, MatchResponse } from '../api/types'
import type { Proof, ReceiptFields } from '../design/contract'
import { blankFields, FileTooLargeError, keepReceipt, phoneTimeZone, sha256Hex, uploadPayload } from '../receipt/files'
import { SAMPLE_FIELDS } from '../sample'
import { SAMPLE_RECEIPT_PNG_BASE64 } from '../sample-receipt-data'
import { saveProof } from '../storage/proofs'
import { ERRORS, walletError } from './errors'
import { flowReducer, initialState, matchKey, selectedOption, type FlowState, type Source } from './flow-state'
import { proofTextProblem } from './proof-text'

export interface SigningWallet {
  address: string
  signMessage: (message: Uint8Array) => Promise<Uint8Array>
}

export interface FlowContextValue {
  state: FlowState
  /** Starts from a photo or a picked file: keeps and hashes it. Throws when the file cannot be read. */
  beginWithFile: (uri: string, mime: string, source: Extract<Source, 'camera' | 'file'>) => Promise<void>
  beginSample: () => Promise<void>
  beginManual: () => void
  /** Reads the kept file on the server. Resolves true when the fields are ready to review. */
  read: () => Promise<boolean>
  setFields: (fields: ReceiptFields) => void
  /** Finds and values the payments for the confirmed fields (skipped when nothing changed). */
  match: (wallet: string, force?: boolean) => Promise<void>
  select: (signature: string) => void
  selected: MatchOption | undefined
  /** Signs the selected option in the wallet and writes the proof. Resolves the stored proof or null. */
  sign: (wallet: SigningWallet) => Promise<Proof | null>
  /** The proof written last on this phone, even if it could not be saved to the list. */
  lastProof: () => Proof | null
  reset: () => void
}

const FlowContext = createContext<FlowContextValue>({} as FlowContextValue)

export function useFlow() {
  return useContext(FlowContext)
}

const utf8 = new TextEncoder()

export function FlowProvider({ children }: PropsWithChildren) {
  const [state, dispatch] = useReducer(flowReducer, initialState)
  // Actions read the latest committed state; the ref is updated after each commit, never during render.
  const ref = useRef(state)
  useLayoutEffect(() => {
    ref.current = state
  }, [state])
  // Each read gets a number; a read whose number is no longer current (cancelled, typed by hand, a new receipt)
  // must not touch the state when its answer arrives.
  const readRun = useRef(0)
  const written = useRef<Proof | null>(null)

  const beginWithFile = useCallback(async (uri: string, mime: string, source: 'camera' | 'file') => {
    readRun.current++
    const file = await keepReceipt(uri, mime)
    dispatch({ type: 'begin', source, file, fields: null })
  }, [])

  const beginSample = useCallback(async () => {
    readRun.current++
    // The exact bytes of the sample receipt, so its hash is the same on every phone and on the proof page.
    const temp = new File(Paths.cache, 'sample-receipt.png')
    if (!temp.exists) temp.create()
    await temp.write(toUint8Array(SAMPLE_RECEIPT_PNG_BASE64))
    const file = await keepReceipt(temp.uri, 'image/png')
    dispatch({ type: 'begin', source: 'sample', file, fields: SAMPLE_FIELDS })
  }, [])

  const beginManual = useCallback(() => {
    readRun.current++
    dispatch({ type: 'begin', source: 'manual', file: null, fields: blankFields() })
  }, [])

  const read = useCallback(async () => {
    const file = ref.current.file
    if (!file) return false
    const run = ++readRun.current
    const live = () => run === readRun.current
    dispatch({ type: 'reading', step: 1 })
    let payload: { mime: string; data: string }
    try {
      payload = await uploadPayload(file)
      if (!live()) return false
    } catch (err) {
      if (!live()) return false
      console.warn('prepare receipt', err)
      dispatch({
        type: 'read-failed',
        step: 1,
        error: err instanceof FileTooLargeError ? TOO_LARGE_ERROR : ERRORS.fileProblem,
      })
      return false
    }
    const res = await api.read({ ...payload, timeZone: phoneTimeZone() })
    if (!live()) return false
    if (!res.ok) {
      dispatch({ type: 'read-failed', step: 1, error: res.error })
      return false
    }
    dispatch({ type: 'reading', step: 2 })
    dispatch({ type: 'read-done', fields: res.fields })
    return true
  }, [])

  const setFields = useCallback((fields: ReceiptFields) => {
    readRun.current++
    dispatch({ type: 'set-fields', fields })
  }, [])

  const match = useCallback(async (wallet: string, force = false) => {
    const { fields, file, source, match: current } = ref.current
    if (!fields) return
    const sample = source === 'sample'
    // A receipt typed by hand has no file: its hash is the hash of the typed fields.
    const receiptHash = file?.hash ?? (await manualHash(fields))
    const key = matchKey(wallet, fields, sample, receiptHash)
    // Options are kept while fresh; after 25 minutes their texts are close to expiring, so search again.
    const fresh = current.at !== null && Date.now() - current.at < 25 * 60_000
    if (!force && current.key === key && (current.state === 'loading' || fresh)) return
    dispatch({ type: 'match-start', key, receiptHash })
    // Whatever goes wrong ends the search with an error, never a screen left loading.
    const res = await api
      .match({
        wallet,
        receipt: fields,
        receiptHash,
        sample,
        ...(!sample && AppConfig.demoPayer ? { demo: true } : {}),
      })
      .catch((): MatchResponse => ({ ok: false, error: NETWORK_ERROR }))
    if (res.ok) dispatch({ type: 'match-done', key, options: res.options, suggested: res.suggested, at: Date.now() })
    else dispatch({ type: 'match-failed', key, error: res.error })
  }, [])

  const select = useCallback((signature: string) => dispatch({ type: 'select', signature }), [])

  const sign = useCallback(async (wallet: SigningWallet): Promise<Proof | null> => {
    // Everything the proof is about is taken now: the screens may move on while the wallet and Solana answer.
    const current = ref.current
    const option = selectedOption(current)
    if (!option) return null
    const receiptHash = current.match.receiptHash
    const problem =
      receiptHash === null || (current.file !== null && current.file.hash !== receiptHash)
        ? 'mismatch'
        : proofTextProblem(option.attestation.message, {
            wallet: wallet.address,
            payment: option.candidate.payment.signature,
            receiptHash,
            // A test build's own receipts are matched against the sample's payer: their texts say sample too.
            sample: current.source === 'sample' || AppConfig.demoPayer,
          })
    if (problem !== null || receiptHash === null) {
      dispatch({
        type: 'signing',
        state: 'error',
        error: problem === 'other_wallet' ? ERRORS.otherWallet : ERRORS.proofMismatch,
      })
      return null
    }
    dispatch({ type: 'signing', state: 'awaiting_wallet' })
    let signature: Uint8Array
    try {
      signature = await wallet.signMessage(utf8.encode(option.attestation.message))
    } catch (err) {
      dispatch({ type: 'signing', state: 'error', error: walletError(err) })
      return null
    }
    dispatch({ type: 'signing', state: 'sending' })
    const res = await api.attest({
      wallet: wallet.address,
      message: option.attestation.message,
      token: option.attestation.token,
      signature: fromUint8Array(signature),
    })
    if (!res.ok) {
      dispatch({ type: 'signing', state: 'error', error: res.error })
      return null
    }
    const proof: Proof = {
      id: res.signature,
      signature: res.signature,
      network: res.network,
      verifyUrl: res.verifyUrl,
      createdAt: res.createdAt,
      receiptHash,
      valuation: option.valuation,
    }
    written.current = proof
    try {
      await saveProof(proof)
    } catch (err) {
      // The proof is on chain; only the list on this phone missed it.
      console.warn('save proof', err)
    }
    dispatch({ type: 'signing', state: 'idle' })
    return proof
  }, [])

  const reset = useCallback(() => {
    readRun.current++
    dispatch({ type: 'reset' })
  }, [])

  const lastProof = useCallback(() => written.current, [])

  const value = useMemo<FlowContextValue>(
    () => ({
      state,
      beginWithFile,
      beginSample,
      beginManual,
      read,
      setFields,
      match,
      select,
      selected: selectedOption(state),
      sign,
      lastProof,
      reset,
    }),
    [state, beginWithFile, beginSample, beginManual, read, setFields, match, select, sign, lastProof, reset],
  )

  return <FlowContext.Provider value={value}>{children}</FlowContext.Provider>
}

/** SHA-256 of the typed fields, for a receipt entered by hand without a file. */
async function manualHash(fields: ReceiptFields): Promise<string> {
  const canonical = JSON.stringify([
    fields.date,
    fields.time,
    fields.timeZone,
    fields.amount,
    fields.currency,
    fields.merchant,
  ])
  return sha256Hex(utf8.encode(`costsnap manual receipt v1\n${canonical}`))
}
