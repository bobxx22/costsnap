import * as SecureStore from 'expo-secure-store'

/**
 * The session from signing in with a wallet, kept per wallet in the phone's secure storage (encrypted with a key in
 * the Android Keystore) under "costsnap.session.<wallet>". It moves no funds; it only lets the app read and change
 * that wallet's account on the CostSnap server, for 30 days.
 */
export interface StoredSession {
  session: string
  /** ISO 8601 UTC. */
  expiresAt: string
}

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
/** A session this close to its end is not used any more: signing in again beats a refusal halfway through. */
const MARGIN_MS = 60_000

/** The secure-storage key of a wallet's session; null for anything that is not a base58 address. */
export function sessionKey(wallet: string): string | null {
  return WALLET.test(wallet) ? `costsnap.session.${wallet}` : null
}

/** The wallet's session while it is valid; an expired or unreadable one is deleted. */
export async function loadSession(wallet: string, now: number = Date.now()): Promise<StoredSession | null> {
  const key = sessionKey(wallet)
  if (!key) return null
  let raw: string | null
  try {
    raw = await SecureStore.getItemAsync(key)
  } catch (err) {
    console.warn('session: secure storage could not be read', err)
    return null
  }
  if (raw === null) return null
  const stored = parse(raw)
  if (stored && Date.parse(stored.expiresAt) - MARGIN_MS > now) return stored
  await clearSession(wallet)
  return null
}

export async function saveSession(wallet: string, stored: StoredSession): Promise<void> {
  const key = sessionKey(wallet)
  if (!key) throw new Error('session: not a wallet address')
  await SecureStore.setItemAsync(key, JSON.stringify({ session: stored.session, expiresAt: stored.expiresAt }))
}

export async function clearSession(wallet: string): Promise<void> {
  const key = sessionKey(wallet)
  if (!key) return
  try {
    await SecureStore.deleteItemAsync(key)
  } catch (err) {
    console.warn('session: secure storage could not be cleared', err)
  }
}

function parse(raw: string): StoredSession | null {
  try {
    const value = JSON.parse(raw) as Partial<StoredSession> | null
    if (
      value &&
      typeof value.session === 'string' &&
      value.session.length > 0 &&
      typeof value.expiresAt === 'string' &&
      !Number.isNaN(Date.parse(value.expiresAt))
    ) {
      return { session: value.session, expiresAt: value.expiresAt }
    }
  } catch {
    // unreadable: treated as no session
  }
  return null
}
