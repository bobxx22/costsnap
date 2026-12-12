import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppConfig } from '@/constants/app-config'
import type { UiError } from '../design/contract'
import {
  DEVICE_HEADER,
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

export const api = {
  read: (req: ReadRequest) =>
    post<Extract<ReadResponse, { ok: true }>>('/api/read', req, 45_000) as Promise<ReadResponse>,
  match: (req: MatchRequest) =>
    post<Extract<MatchResponse, { ok: true }>>('/api/match', req, 60_000) as Promise<MatchResponse>,
  attest: (req: AttestRequest) =>
    post<Extract<AttestResponse, { ok: true }>>('/api/attest', req, 75_000) as Promise<AttestResponse>,
}
