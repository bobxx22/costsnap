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
import type { AttestResponse, MatchOption, MatchResponse } from '../api/types'
import type { Proof, ReceiptFields, UiError } from '../design/contract'
import {
  blankFields,
  FileTooLargeError,
  keepReceipt,
  manualReceiptText,
  phoneTimeZone,
  sha256Hex,
  uploadPayload,
  type ReceiptFile,
} from '../receipt/files'
import {
  attestWithReceipt,
  ensureUploaded,
  manualReceiptBody,
  putReceipt,
  receiptBody,
  type ReceiptBody,
  type UploadOutcome,
} from '../receipt/upload'
import { SAMPLE_FIELDS } from '../sample'
import { SAMPLE_RECEIPT_PNG_BASE64 } from '../sample-receipt-data'
import { saveProof, type KeptProof } from '../storage/proofs'
import { ERRORS, walletError } from './errors'
import { flowReducer, initialState, matchKey, selectedOption, type FlowState, type Source } from './flow-state'
import { proofTextIsSample, proofTextProblem } from './proof-text'

export interface SigningWallet {
  address: string
  signMessage: (message: Uint8Array) => Promise<Uint8Array>
}

export interface FlowContextValue {
  state: FlowState
  /**
   * Starts from a photo or a picked file: keeps and hashes it. Throws when the file cannot be read, and then leaves
   * the receipt in hand as it was (its reading and its signing go on).
   */
  beginWithFile: (uri: string, mime: string, source: Extract<Source, 'camera' | 'file'>) => Promise<void>
  beginSample: () => Promise<void>
  beginManual: () => void
  /** Reads the kept file on the server. Resolves true when the fields are ready to review. */
  read: () => Promise<boolean>
  setFields: (fields: ReceiptFields) => void
  /** Finds and values the payments for the confirmed fields (skipped when nothing changed). */
  match: (wallet: string, force?: boolean) => Promise<void>
  /**
   * Looks up the one payment of a pasted transaction signature instead of searching around the receipt time;
   * null goes back to that search.
   */
  lookUpPayment: (wallet: string, signature: string | null) => Promise<void>
  select: (signature: string) => void
  selected: MatchOption | undefined
  /** The person confirmed the selected payment on the match screen ("Lock rate"), before its result opens. */
  confirmSelection: () => void
  /**
   * Starts saving the receipt file of the selected option to CostSnap in the background, before signing. Only for a
   * payment the person confirmed on the match screen: a result opened any other way uploads nothing until Sign.
   */
  prepareUpload: () => void
  /**
   * Signs the selected option in the wallet and writes the proof. Resolves the stored proof or null. One signing at a
   * time; one whose result was left before the wallet was asked stops there, quietly, and does not hold up the
   * signing of the result in front.
   */
  sign: (wallet: SigningWallet) => Promise<Proof | null>
  /** The result screen lost focus or closed: a signing that has not reached the wallet yet stops. */
  leaveResult: () => void
  /** The proof written last on this phone, even if it could not be saved to the list. */
  lastProof: () => KeptProof | null
  reset: () => void
}

const FlowContext = createContext<FlowContextValue>({} as FlowContextValue)

export function useFlow() {
  return useContext(FlowContext)
}

const utf8 = new TextEncoder()

/** What an upload needs of the receipt in hand. */
interface ReceiptInHand {
  source: Source | null
  file: ReceiptFile | null
  /** SHA-256 of the file the texts to sign name. */
  hash: string | null
  /** The text a receipt typed by hand was hashed from. */
  manual: { hash: string; text: string } | null
}

/** One upload of a receipt file: running while `outcome` is null. */
interface UploadRun {
  promise: Promise<UploadOutcome>
  outcome: UploadOutcome | null
}

/** The signing under way: the run it belongs to, and whether it has passed its check of that run. */
interface SigningHold {
  run: number
  /** Past the check after the upload: from there it asks the wallet (or says why not), whatever the screens do. */
  committed: boolean
}

/** The bundled sample file is part of the server: nothing to upload, and the server counts it as held. */
const SAMPLE_HELD: UploadOutcome = { ok: true, confirmed: true }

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
  // The same for signing: another payment, another receipt, a new search or leaving the result makes a signing's
  // number stale, and a stale signing never asks the wallet.
  const signRun = useRef(0)
  // The signing under way. Not read from the state: a new selection resets what the screens show, not the signing.
  // It belongs to its run: once that run is stale, a signing that has not reached the wallet is bound to stop at its
  // check, so it does not hold up the signing of the result in front; one that reached the wallet is waited out.
  const signing = useRef<SigningHold | null>(null)
  // The payment the person confirmed on the match screen: only its result starts the upload on arrival.
  const confirmed = useRef<string | null>(null)
  const written = useRef<KeptProof | null>(null)
  // Uploads by receipt hash, so the one started when the result opened is the one signing waits for.
  const uploads = useRef(new Map<string, UploadRun>())
  // Files the server asked for and then checked in, seen on this phone: the proofs naming them say the file is held.
  const confirmedFiles = useRef(new Set<string>())
  // The exact text a receipt typed by hand was hashed from, for its upload.
  const manualText = useRef<{ hash: string; text: string } | null>(null)

  /** The payment in hand changes (another one, a new search, a new receipt): its signing stops, unconfirmed. */
  const newSelection = useCallback(() => {
    signRun.current++
    confirmed.current = null
  }, [])

  const beginWithFile = useCallback(
    async (uri: string, mime: string, source: 'camera' | 'file') => {
      const file = await keepReceipt(uri, mime)
      // Only a receipt that was kept replaces the one in hand: a file that cannot be read stops no reading or signing.
      readRun.current++
      newSelection()
      dispatch({ type: 'begin', source, file, fields: null })
    },
    [newSelection],
  )

  const beginSample = useCallback(async () => {
    // The exact bytes of the sample receipt, so its hash is the same on every phone and on the proof page.
    const temp = new File(Paths.cache, 'sample-receipt.png')
    if (!temp.exists) temp.create()
    await temp.write(toUint8Array(SAMPLE_RECEIPT_PNG_BASE64))
    const file = await keepReceipt(temp.uri, 'image/png')
    readRun.current++
    newSelection()
    dispatch({ type: 'begin', source: 'sample', file, fields: SAMPLE_FIELDS })
  }, [newSelection])

  const beginManual = useCallback(() => {
    readRun.current++
    newSelection()
    dispatch({ type: 'begin', source: 'manual', file: null, fields: blankFields() })
  }, [newSelection])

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
    // The hash of the kept original (not of the downscaled copy) ties this reading to the proof in the activity log.
    const res = await api.read({ ...payload, timeZone: phoneTimeZone(), receiptHash: file.hash })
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

  const runMatch = useCallback(
    async (wallet: string, force: boolean, pasted: string | null) => {
      const { fields, file, source, match: current } = ref.current
      if (!fields) return
      const sample = source === 'sample'
      // A receipt typed by hand has no file: its hash is the hash of a text made from the typed fields.
      let receiptHash: string
      if (file) {
        receiptHash = file.hash
      } else {
        const text = manualReceiptText(fields)
        receiptHash = sha256Hex(utf8.encode(text))
        manualText.current = { hash: receiptHash, text }
      }
      const key = matchKey(wallet, fields, sample, receiptHash, pasted)
      // Options are kept while fresh; after 25 minutes their texts are close to expiring, so search again.
      const fresh = current.at !== null && Date.now() - current.at < 25 * 60_000
      if (!force && current.key === key && (current.state === 'loading' || fresh)) return
      newSelection()
      dispatch({ type: 'match-start', key, receiptHash })
      // Whatever goes wrong ends the search with an error, never a screen left loading.
      const res = await api
        .match({
          wallet,
          receipt: fields,
          receiptHash,
          sample,
          ...(!sample && AppConfig.demoPayer ? { demo: true } : {}),
          // The sample always uses its own public payment: the server refuses a pasted one for it.
          ...(pasted && !sample ? { paymentSignature: pasted } : {}),
        })
        .catch((): MatchResponse => ({ ok: false, error: NETWORK_ERROR }))
      if (res.ok) dispatch({ type: 'match-done', key, options: res.options, suggested: res.suggested, at: Date.now() })
      else dispatch({ type: 'match-failed', key, error: res.error })
    },
    [newSelection],
  )

  const match = useCallback(
    (wallet: string, force = false) => runMatch(wallet, force, ref.current.pastedSignature),
    [runMatch],
  )

  const lookUpPayment = useCallback(
    async (wallet: string, signature: string | null) => {
      const pasted = signature?.trim() || null
      dispatch({ type: 'paste-signature', signature: pasted })
      await runMatch(wallet, false, pasted)
    },
    [runMatch],
  )

  const select = useCallback(
    (signature: string) => {
      newSelection()
      dispatch({ type: 'select', signature })
    },
    [newSelection],
  )

  const confirmSelection = useCallback(() => {
    confirmed.current = ref.current.selected
  }, [])

  /** The receipt in hand as an upload needs it, taken at one moment (a new receipt may start while the wallet is open). */
  const receiptNow = useCallback(
    (): ReceiptInHand => ({
      source: ref.current.source,
      file: ref.current.file,
      hash: ref.current.match.receiptHash,
      manual: manualText.current,
    }),
    [],
  )

  /**
   * Makes sure CostSnap holds the receipt file `option`'s text names. One run per file: a run that is going on or
   * that succeeded is shared, a failed one is started again; `fresh` always asks the server again.
   */
  const upload = useCallback((option: MatchOption, receipt: ReceiptInHand, fresh = false): Promise<UploadOutcome> => {
    const { source, file, hash, manual } = receipt
    if (source === 'sample') return Promise.resolve(SAMPLE_HELD)
    if (!hash) return Promise.resolve({ ok: false, error: ERRORS.proofMismatch })
    const known = uploads.current.get(hash)
    if (known && !fresh && (known.outcome === null || known.outcome.ok)) return known.promise
    const run = track(
      (async (): Promise<UploadOutcome> => {
        let body: ReceiptBody | UiError
        try {
          body = await bodyFor(file, manual, hash)
        } catch (err) {
          console.warn('receipt file', err)
          return { ok: false, error: ERRORS.fileProblem }
        }
        if ('kind' in body) return { ok: false, error: body }
        const ready = body
        const outcome = await ensureUploaded(
          { message: option.attestation.message, token: option.attestation.token },
          { upload: api.upload, put: (url) => putReceipt(url, ready) },
        )
        if (outcome.ok && outcome.confirmed) confirmedFiles.current.add(hash)
        return outcome
      })(),
    )
    uploads.current.set(hash, run)
    return run.promise
  }, [])

  const prepareUpload = useCallback(() => {
    const option = selectedOption(ref.current)
    if (option && confirmed.current === option.candidate.payment.signature) void upload(option, receiptNow())
  }, [upload, receiptNow])

  const sign = useCallback(
    async (wallet: SigningWallet): Promise<Proof | null> => {
      const holder = signing.current
      if (holder && (holder.committed || holder.run === signRun.current)) return null
      const mine: SigningHold = { run: signRun.current, committed: false }
      signing.current = mine
      try {
        // Everything the proof is about is taken now: the screens may move on while the wallet and Solana answer.
        const { run } = mine
        const current = ref.current
        const receipt = receiptNow()
        const option = selectedOption(current)
        if (!option) return null
        const payment = option.candidate.payment.signature
        const receiptHash = current.match.receiptHash
        const problem =
          receiptHash === null || (current.file !== null && current.file.hash !== receiptHash)
            ? 'mismatch'
            : proofTextProblem(option.attestation.message, {
                wallet: wallet.address,
                payment,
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
        // The receipt file reaches CostSnap before the wallet is asked: a proof never names a file it does not hold.
        const known = current.source === 'sample' ? null : uploads.current.get(receiptHash)
        if (current.source !== 'sample' && !(known?.outcome?.ok === true)) {
          dispatch({ type: 'signing', state: 'uploading' })
        }
        const uploaded = await upload(option, receipt)
        // Left while the file was on its way (another payment, another receipt, the result closed): the wallet is not
        // asked for this proof, and the screens show something else now, so nothing is said either. Should a screen
        // still show this signing's upload, with no newer signing under way, its Sign button comes back.
        if (run !== signRun.current || ref.current.selected !== payment) {
          if (signing.current === mine && ref.current.signing === 'uploading') {
            dispatch({ type: 'signing', state: 'idle' })
          }
          return null
        }
        mine.committed = true
        if (!uploaded.ok) {
          dispatch({ type: 'signing', state: 'error', error: uploaded.error })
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
        const res: AttestResponse = await attestWithReceipt(
          () =>
            api.attest({
              wallet: wallet.address,
              message: option.attestation.message,
              token: option.attestation.token,
              signature: fromUint8Array(signature),
            }),
          async () => {
            // The server has not got the file after all: upload it again, then send the same signed text once more.
            dispatch({ type: 'signing', state: 'uploading' })
            const again = await upload(option, receipt, true)
            if (again.ok) dispatch({ type: 'signing', state: 'sending' })
            return again
          },
        )
        if (!res.ok) {
          dispatch({ type: 'signing', state: 'error', error: res.error })
          return null
        }
        // Said only when known: the bundled sample, or a file the server asked for and then checked in on this phone.
        // A "stored" at the first ask may also come from a server that keeps no files; the server's list tells later.
        // The sample's file is public and never uploaded, so the proof does not claim CostSnap holds it.
        const fileStored = current.source !== 'sample' && confirmedFiles.current.has(receiptHash)
        const proof: KeptProof = {
          id: res.signature,
          signature: res.signature,
          network: res.network,
          verifyUrl: res.verifyUrl,
          createdAt: res.createdAt,
          receiptHash,
          valuation: option.valuation,
          signer: wallet.address,
          ...(fileStored ? { fileStored: true } : {}),
          // What the signed text says, so the proof is worded as a sample later on (the email) whatever its merchant.
          sample: proofTextIsSample(option.attestation.message),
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
      } finally {
        // A newer signing may have taken over while this one waited for the upload: the guard is its own then.
        if (signing.current === mine) signing.current = null
      }
    },
    [upload, receiptNow],
  )

  const leaveResult = useCallback(() => {
    signRun.current++
    dispatch({ type: 'leave-result' })
  }, [])

  const reset = useCallback(() => {
    readRun.current++
    newSelection()
    manualText.current = null
    dispatch({ type: 'reset' })
  }, [newSelection])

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
      lookUpPayment,
      select,
      selected: selectedOption(state),
      confirmSelection,
      prepareUpload,
      sign,
      leaveResult,
      lastProof,
      reset,
    }),
    [
      state,
      beginWithFile,
      beginSample,
      beginManual,
      read,
      setFields,
      match,
      lookUpPayment,
      select,
      confirmSelection,
      prepareUpload,
      sign,
      leaveResult,
      lastProof,
      reset,
    ],
  )

  return <FlowContext.Provider value={value}>{children}</FlowContext.Provider>
}

/**
 * What to upload for the file the texts name: the kept file, or the text of a receipt typed by hand. Anything else (a
 * new receipt started meanwhile) is a mismatch: nothing may be uploaded for it.
 */
async function bodyFor(
  file: ReceiptFile | null,
  manual: { hash: string; text: string } | null,
  hash: string,
): Promise<ReceiptBody | UiError> {
  if (file) return file.hash === hash ? receiptBody(file.uri) : ERRORS.proofMismatch
  if (manual && manual.hash === hash) return manualReceiptBody(manual.text, hash)
  return ERRORS.proofMismatch
}

/** An upload run that records its outcome when it ends. */
function track(promise: Promise<UploadOutcome>): UploadRun {
  const run: UploadRun = { promise, outcome: null }
  run.promise = promise.then((outcome) => {
    run.outcome = outcome
    return outcome
  })
  return run
}
