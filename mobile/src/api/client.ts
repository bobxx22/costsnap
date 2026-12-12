import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppConfig } from '@/constants/app-config'
import type { Payment, UiError } from '../design/contract'
import { paymentExplorerUrl } from '../flow/proof-text'
import {
  DEVICE_HEADER,
  type MatchOption,
  type AttestRequest,
  type AttestResponse,
  type MatchRequest,
  type MatchResponse,
  type ReadRequest,
  type ReadResponse,
} from './types'

/** The server (Vercel) refuses request bodies over 4.5 MB before our code runs, with a non-JSON 413. */
export const TOO_LARGE_ERROR: UiError = {
  kind: 'unreadable_receipt',
  message: 'This file is too large to read. Take a photo of the receipt instead, or type the total.',
  retryable: false,
}

export const NETWORK_ERROR: UiError = {
  kind: 'network',
  message: 'No connection. Your receipt is kept; try again.',
  retryable: true,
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

type Envelope<T> = ({ ok: true } & T) | { ok: false; error: UiError }

/** POST JSON to the CostSnap server. Network failures and unreadable answers become a "network" error. */
export async function post<T>(path: string, body: unknown, timeoutMs: number): Promise<Envelope<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${AppConfig.apiUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', [DEVICE_HEADER]: await deviceId() },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const json = (await res.json().catch(() => null)) as Envelope<T> | null
    if (json && typeof json === 'object' && 'ok' in json) return json
    return { ok: false, error: res.status === 413 ? TOO_LARGE_ERROR : NETWORK_ERROR }
  } catch {
    return { ok: false, error: NETWORK_ERROR }
  } finally {
    clearTimeout(timer)
  }
}

/** Explorer links are made on the phone from the payment's signature, never taken from the answer. */
function ownLinks<T extends Payment>(payment: T): T {
  return { ...payment, explorerUrl: paymentExplorerUrl(payment.signature) ?? '' }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isPayment = (v: unknown) => isObject(v) && typeof v.signature === 'string' && isObject(v.token)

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
    return { ok: false, error: NETWORK_ERROR }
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

export const api = {
  read: (req: ReadRequest) =>
    post<Extract<ReadResponse, { ok: true }>>('/api/read', req, 45_000) as Promise<ReadResponse>,
  match: async (req: MatchRequest) =>
    checkedMatch((await post<Extract<MatchResponse, { ok: true }>>('/api/match', req, 60_000)) as MatchResponse),
  attest: (req: AttestRequest) =>
    post<Extract<AttestResponse, { ok: true }>>('/api/attest', req, 75_000) as Promise<AttestResponse>,
}
