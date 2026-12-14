import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppConfig } from '@/constants/app-config'
import type { Account, IdentityCheck, Payment, Proof, TelegramLink, UiError } from '../design/contract'
import { appHeader, appVersion, deviceInfo } from '../device/device'
import { paymentExplorerUrl } from '../flow/proof-text'
import {
  APP_HEADER,
  AUTH_HEADER,
  DEVICE_HEADER,
  type ApiErrorCode,
  type ApiResult,
  type AttestRequest,
  type AttestResponse,
  type ChallengeResponse,
  type ExportRequest,
  type ExportResponse,
  type IdentityStartResponse,
  type MatchOption,
  type MatchRequest,
  type MatchResponse,
  type MeResponse,
  type ProofFileResponse,
  type ProofsResponse,
  type ReadRequest,
  type ReadResponse,
  type SignInRequest,
  type SignInResponse,
  type TelegramLinkResponse,
  type TelegramSendResponse,
  type TelegramSettingsRequest,
  type TelegramSettingsResponse,
  type UploadRequest,
  type UploadResponse,
} from './types'

/** The server (Vercel) refuses request bodies over 4.5 MB before our code runs, with a non-JSON 413. */
export const TOO_LARGE_ERROR: UiError = {
  kind: 'unreadable_receipt',
  message: 'This file is too large to read. Take a photo of the receipt instead, or type the total.',
  retryable: false,
}

/** A lost connection on a call about the receipt in hand (read, match, upload, attest): it is kept on the phone. */
export const NETWORK_ERROR: UiError = {
  kind: 'network',
  message: 'No connection. Your receipt is kept; try again.',
  retryable: true,
}

/** A lost connection on any other call: sign-in, account, Telegram, identity, export and receipt files of proofs. */
export const OFFLINE_ERROR: UiError = {
  kind: 'network',
  message: 'No connection. Try again.',
  retryable: true,
}

/** An answer such a call cannot use. The server did answer, so the connection is not blamed. */
export const UNEXPECTED_ANSWER_ERROR: UiError = {
  kind: 'unknown',
  message: 'CostSnap sent an answer the app did not expect. Try again.',
  retryable: true,
}

/** A signed-in request whose session the server no longer takes (HTTP 401). */
export const SESSION_EXPIRED_ERROR: UiError = {
  kind: 'unknown',
  message: 'Sign in with your wallet again.',
  retryable: false,
}

const DEVICE_KEY = 'costsnap:device:v1'
let device: string | null = null

/** A random id made once per install, sent only so the server can apply per-device limits. */
export async function deviceId(): Promise<string> {
  if (device) return device
  const stored = await AsyncStorage.getItem(DEVICE_KEY)
  if (stored) return (device = stored)
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  device = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  await AsyncStorage.setItem(DEVICE_KEY, device)
  return device
}

let app: string | null = null

/** The x-costsnap-app header, made once: the app's version and what the phone says about itself. */
function appHeaderValue(): string {
  if (app === null) {
    try {
      app = appHeader(deviceInfo(), appVersion())
    } catch {
      app = appHeader({ brand: null, model: null, osVersion: null, isDevice: true }, 'unknown')
    }
  }
  return app
}

/* ---------- Sessions the server refused ---------- */

type ExpiredListener = (session: string) => void
const expiredListeners = new Set<ExpiredListener>()

/** Called with the session of any signed-in request the server refused with 401. Returns the unsubscribe. */
export function onSessionExpired(listener: ExpiredListener): () => void {
  expiredListeners.add(listener)
  return () => {
    expiredListeners.delete(listener)
  }
}

/* ---------- The JSON envelope ---------- */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isString = (v: unknown): v is string => typeof v === 'string'
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean'
const isStringOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

const ERROR_KINDS: ReadonlySet<string> = new Set<UiError['kind']>([
  'network',
  'unreadable_receipt',
  'no_payments',
  'rate_unavailable',
  'sign_rejected',
  'limit',
  'unknown',
])
const ERROR_CODES: ReadonlySet<string> = new Set<ApiErrorCode>(['session_expired', 'receipt_missing'])

function isUiError(v: unknown): v is UiError {
  return isObject(v) && isString(v.kind) && ERROR_KINDS.has(v.kind) && isString(v.message) && isBoolean(v.retryable)
}

type Failure = Extract<ApiResult<object>, { ok: false }>

export interface CallOptions {
  /** The session of a signed-in call, sent as "Authorization: Bearer". */
  session?: string
  /** What a lost connection, or an answer that is not an envelope, becomes. NETWORK_ERROR unless set. */
  offline?: UiError
}

/**
 * POST JSON to the CostSnap server. The JSON envelope comes back as it is, with these exceptions: a 401 always ends as
 * code "session_expired" (and is told to onSessionExpired listeners); network failures and answers that are not an
 * envelope become the call's `offline` error.
 */
export async function post<T extends object>(
  path: string,
  body: unknown,
  timeoutMs: number,
  { session, offline = NETWORK_ERROR }: CallOptions = {},
): Promise<ApiResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${AppConfig.apiUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        [DEVICE_HEADER]: await deviceId(),
        [APP_HEADER]: appHeaderValue(),
        ...(session ? { [AUTH_HEADER]: `Bearer ${session}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const json: unknown = await res.json().catch(() => null)
    if (res.status === 401) {
      if (session) for (const listener of [...expiredListeners]) listener(session)
      const error = isObject(json) && isUiError(json.error) ? json.error : SESSION_EXPIRED_ERROR
      return { ok: false, code: 'session_expired', error }
    }
    if (isObject(json) && json.ok === true) return json as ApiResult<T>
    if (isObject(json) && json.ok === false && isUiError(json.error)) {
      const failure: Failure = { ok: false, error: json.error }
      if (isString(json.code) && ERROR_CODES.has(json.code)) failure.code = json.code as ApiErrorCode
      return failure
    }
    return { ok: false, error: res.status === 413 ? TOO_LARGE_ERROR : offline }
  } catch {
    return { ok: false, error: offline }
  } finally {
    clearTimeout(timer)
  }
}

/** Calls that have nothing to do with the receipt in hand: a lost connection is told without it. */
const NOT_RECEIPT: CallOptions = { offline: OFFLINE_ERROR }
const signedIn = (session: string): CallOptions => ({ ...NOT_RECEIPT, session })

/**
 * An answer to a receipt call whose data the screens cannot use: shown as a lost connection (the receipt is kept),
 * never as a screen left loading.
 */
const unusable = (): Failure => ({ ok: false, error: NETWORK_ERROR })
/** An answer to any other call whose data the app cannot use. */
const unexpected = (): Failure => ({ ok: false, error: UNEXPECTED_ANSWER_ERROR })

/* ---------- Shapes the screens rely on ---------- */

/** Explorer links are made on the phone from the payment's signature, never taken from the answer. */
function ownLinks<T extends Payment>(payment: T): T {
  return { ...payment, explorerUrl: paymentExplorerUrl(payment.signature) ?? '' }
}

function isToken(v: unknown): boolean {
  return (
    isObject(v) &&
    isString(v.symbol) &&
    isStringOrNull(v.mint) &&
    (v.logoUrl === undefined || isStringOrNull(v.logoUrl))
  )
}

const isPayment = (v: unknown): v is Payment => isObject(v) && isString(v.signature) && isObject(v.token)

function isFullPayment(v: unknown): v is Payment {
  return isPayment(v) && isString(v.time) && isToken(v.token) && isNumber(v.amount) && isString(v.to)
}

const FIELD_NAMES: ReadonlySet<string> = new Set(['date', 'time', 'amount', 'currency', 'merchant'])

function isReceiptFields(v: unknown): boolean {
  return (
    isObject(v) &&
    isString(v.date) &&
    isStringOrNull(v.time) &&
    isString(v.timeZone) &&
    isNumber(v.amount) &&
    isString(v.currency) &&
    isStringOrNull(v.merchant) &&
    Array.isArray(v.unsure) &&
    v.unsure.every((f) => isString(f) && FIELD_NAMES.has(f))
  )
}

const GRANULARITIES: ReadonlySet<string> = new Set(['1m', '5m', 'hourly', 'daily'])

function isRate(v: unknown): boolean {
  return (
    isObject(v) &&
    isToken(v.token) &&
    isNumber(v.usd) &&
    isNumber(v.fiat) &&
    isString(v.currency) &&
    isString(v.at) &&
    isString(v.granularity) &&
    GRANULARITIES.has(v.granularity)
  )
}

const isNumberOrNull = (v: unknown) => v === null || isNumber(v)

function isValuation(v: unknown): boolean {
  return (
    isObject(v) &&
    isReceiptFields(v.receipt) &&
    isFullPayment(v.payment) &&
    isRate(v.rate) &&
    isNumber(v.valueInReceiptCurrency) &&
    isNumber(v.gapToReceipt) &&
    isObject(v.ifBookedAt) &&
    isNumberOrNull(v.ifBookedAt.dayAverage) &&
    isNumberOrNull(v.ifBookedAt.today)
  )
}

const HEX64 = /^[0-9a-f]{64}$/i

/** A proof the history and proof screens can show in full. */
export function isProof(v: unknown): v is Proof {
  return (
    isObject(v) &&
    isString(v.id) &&
    isString(v.signature) &&
    (v.network === 'mainnet' || v.network === 'devnet') &&
    isString(v.verifyUrl) &&
    /^https?:\/\//.test(v.verifyUrl) &&
    isString(v.createdAt) &&
    isString(v.receiptHash) &&
    HEX64.test(v.receiptHash) &&
    isValuation(v.valuation) &&
    (v.signer === undefined || isString(v.signer)) &&
    (v.fileStored === undefined || isBoolean(v.fileStored))
  )
}

function withOwnLinks(proof: Proof): Proof {
  return { ...proof, valuation: { ...proof.valuation, payment: ownLinks(proof.valuation.payment) } }
}

/** Whether an option has what the screens and the signing step read from it. */
function isOption(o: unknown): o is MatchOption {
  return (
    isObject(o) &&
    isObject(o.candidate) &&
    isPayment(o.candidate.payment) &&
    typeof o.candidate.score === 'number' &&
    Array.isArray(o.candidate.reasons) &&
    isObject(o.valuation) &&
    isPayment(o.valuation.payment) &&
    isObject(o.valuation.receipt) &&
    isObject(o.valuation.rate) &&
    typeof o.valuation.valueInReceiptCurrency === 'number' &&
    isObject(o.attestation) &&
    typeof o.attestation.message === 'string' &&
    typeof o.attestation.token === 'string'
  )
}

/** A search answer the screens can use: options as a list, each with its own explorer links; otherwise an error. */
export function checkedMatch(res: MatchResponse): MatchResponse {
  if (!res.ok) return res
  if (
    !Array.isArray(res.options) ||
    !res.options.every(isOption) ||
    !(res.suggested === null || typeof res.suggested === 'string')
  ) {
    return unusable()
  }
  return {
    ...res,
    options: res.options.map((o) => ({
      ...o,
      candidate: { ...o.candidate, payment: ownLinks(o.candidate.payment) },
      valuation: { ...o.valuation, payment: ownLinks(o.valuation.payment) },
    })),
  }
}

const IDENTITY_STATUSES: ReadonlySet<string> = new Set(['none', 'pending', 'in_review', 'approved', 'declined'])

export function isIdentityCheck(v: unknown): v is IdentityCheck {
  return (
    isObject(v) &&
    isString(v.status) &&
    IDENTITY_STATUSES.has(v.status) &&
    isBoolean(v.testMode) &&
    isStringOrNull(v.updatedAt)
  )
}

export function isTelegramLink(v: unknown): v is TelegramLink {
  return isObject(v) && isBoolean(v.linked) && isStringOrNull(v.username) && isBoolean(v.autoSend)
}

export function isAccount(v: unknown): v is Account {
  return (
    isObject(v) &&
    isString(v.wallet) &&
    (v.seeker === null || (isObject(v.seeker) && isNumber(v.seeker.member))) &&
    isIdentityCheck(v.identity) &&
    isTelegramLink(v.telegram) &&
    isNumber(v.proofCount) &&
    isObject(v.features) &&
    isBoolean(v.features.storage) &&
    isBoolean(v.features.telegram) &&
    isBoolean(v.features.identity)
  )
}

/**
 * Links the phone opens or sends files to: https only, except in a test build that talks plain http to its own server
 * (COSTSNAP_ALLOW_CLEARTEXT), where the storage next to that server may be plain http too.
 */
export function isWebLink(v: unknown): v is string {
  if (!isString(v) || v.length > 4096) return false
  if (v.startsWith('https://')) return true
  return AppConfig.apiUrl.startsWith('http://') && v.startsWith('http://')
}

/** A Telegram bot link with a start code; nothing else is ever opened from that answer. */
const TELEGRAM_LINK = /^https:\/\/t\.me\/[A-Za-z0-9_]{5,64}\?start=[A-Za-z0-9_-]{1,64}$/

/** Keeps an ok answer whose data passes `check`, turns any other ok answer into the `fail` error. */
function checked<R extends ApiResult<object>>(
  res: R,
  check: (ok: Extract<R, { ok: true }>) => boolean,
  fail: () => Failure = unexpected,
): R {
  if (!res.ok) return res
  return check(res as Extract<R, { ok: true }>) ? res : (fail() as R)
}

export function checkedUpload(res: UploadResponse): UploadResponse {
  return checked(res, (r) => r.stored === true || (r.stored === false && isWebLink(r.uploadUrl)), unusable)
}

export function checkedChallenge(res: ChallengeResponse): ChallengeResponse {
  return checked(res, (r) => isString(r.message) && isString(r.token))
}

export function checkedSignIn(res: SignInResponse): SignInResponse {
  return checked(
    res,
    (r) => isString(r.session) && r.session.length > 0 && isString(r.expiresAt) && isAccount(r.account),
  )
}

export function checkedMe(res: MeResponse): MeResponse {
  return checked(res, (r) => isAccount(r.account))
}

/** The server's proofs: the ones the screens can show, with explorer links made on the phone. */
export function checkedProofs(res: ProofsResponse): ProofsResponse {
  if (!res.ok) return res
  if (!Array.isArray(res.proofs)) return unexpected()
  return { ...res, proofs: res.proofs.filter(isProof).map(withOwnLinks) }
}

export function checkedProofFile(res: ProofFileResponse): ProofFileResponse {
  return checked(res, (r) => isWebLink(r.url) && isString(r.contentType) && isString(r.expiresAt))
}

export function checkedTelegramLink(res: TelegramLinkResponse): TelegramLinkResponse {
  return checked(res, (r) => isString(r.url) && TELEGRAM_LINK.test(r.url) && isString(r.expiresAt))
}

export function checkedTelegramSettings(res: TelegramSettingsResponse): TelegramSettingsResponse {
  return checked(res, (r) => isTelegramLink(r.telegram))
}

export function checkedTelegramSend(res: TelegramSendResponse): TelegramSendResponse {
  return checked(res, (r) => r.sent === true)
}

export function checkedIdentityStart(res: IdentityStartResponse): IdentityStartResponse {
  return checked(res, (r) => (r.url === null || isWebLink(r.url)) && isIdentityCheck(r.identity))
}

export function checkedExport(res: ExportResponse): ExportResponse {
  return checked(res, (r) => isNumber(r.count) && (r.url === null || isWebLink(r.url)) && isStringOrNull(r.expiresAt))
}

type Ok<R> = Extract<R, { ok: true }>

/** Signed-in calls send no parameters but an empty JSON object. */
const NONE = {}

/** The receipt calls (read, match, upload, attest) keep NETWORK_ERROR; every other call is NOT_RECEIPT. */
export const api = {
  read: (req: ReadRequest) => post<Ok<ReadResponse>>('/api/read', req, 45_000) as Promise<ReadResponse>,
  match: async (req: MatchRequest) =>
    checkedMatch((await post<Ok<MatchResponse>>('/api/match', req, 60_000)) as MatchResponse),
  upload: async (req: UploadRequest) =>
    // The server may read a stored file of up to 25 MB back to check it before it answers.
    checkedUpload((await post<Ok<UploadResponse>>('/api/receipt/upload', req, 65_000)) as UploadResponse),
  attest: (req: AttestRequest) => post<Ok<AttestResponse>>('/api/attest', req, 75_000) as Promise<AttestResponse>,
  challenge: async (wallet: string) =>
    checkedChallenge(
      (await post<Ok<ChallengeResponse>>('/api/auth/challenge', { wallet }, 20_000, NOT_RECEIPT)) as ChallengeResponse,
    ),
  verify: async (req: SignInRequest) =>
    checkedSignIn((await post<Ok<SignInResponse>>('/api/auth/verify', req, 30_000, NOT_RECEIPT)) as SignInResponse),
  me: async (session: string) =>
    checkedMe((await post<Ok<MeResponse>>('/api/me', NONE, 30_000, signedIn(session))) as MeResponse),
  proofs: async (session: string) =>
    checkedProofs((await post<Ok<ProofsResponse>>('/api/proofs', NONE, 30_000, signedIn(session))) as ProofsResponse),
  proofFile: async (session: string, proof: string) =>
    checkedProofFile(
      (await post<Ok<ProofFileResponse>>('/api/proof/file', { proof }, 30_000, signedIn(session))) as ProofFileResponse,
    ),
  telegramLink: async (session: string) =>
    checkedTelegramLink(
      (await post<Ok<TelegramLinkResponse>>(
        '/api/telegram/link',
        NONE,
        30_000,
        signedIn(session),
      )) as TelegramLinkResponse,
    ),
  telegramSettings: async (session: string, req: TelegramSettingsRequest) =>
    checkedTelegramSettings(
      (await post<Ok<TelegramSettingsResponse>>(
        '/api/telegram/settings',
        req,
        30_000,
        signedIn(session),
      )) as TelegramSettingsResponse,
    ),
  telegramSend: async (session: string, proof: string) =>
    checkedTelegramSend(
      (await post<Ok<TelegramSendResponse>>(
        '/api/telegram/send',
        { proof },
        60_000,
        signedIn(session),
      )) as TelegramSendResponse,
    ),
  identityStart: async (session: string) =>
    checkedIdentityStart(
      (await post<Ok<IdentityStartResponse>>(
        '/api/identity/start',
        NONE,
        30_000,
        signedIn(session),
      )) as IdentityStartResponse,
    ),
  // Every proof and its receipt file go into one ZIP on the server first (it may take up to two minutes there).
  export: async (session: string, req: ExportRequest) =>
    checkedExport((await post<Ok<ExportResponse>>('/api/export', req, 130_000, signedIn(session))) as ExportResponse),
}
