import * as SecureStore from 'expo-secure-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSession, loadSession, saveSession, sessionKey } from './session'

// expo-secure-store is an in-memory map here (test/setup.ts).
const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const OTHER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const NOW = Date.parse('2026-12-14T00:00:00Z')
const stored = { session: 'v1.eyJ3IjoiN3hLWCJ9.mac', expiresAt: '2027-01-13T00:00:00.000Z' }

beforeEach(async () => {
  await clearSession(WALLET)
  await clearSession(OTHER)
  vi.mocked(SecureStore.setItemAsync).mockClear()
})

describe('session store', () => {
  it('keeps one session per wallet under costsnap.session.<wallet>', async () => {
    await saveSession(WALLET, stored)
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(`costsnap.session.${WALLET}`, JSON.stringify(stored))
    expect(await loadSession(WALLET, NOW)).toEqual(stored)
    expect(await loadSession(OTHER, NOW)).toBeNull()
  })

  it('forgets a session on sign-out', async () => {
    await saveSession(WALLET, stored)
    await clearSession(WALLET)
    expect(await loadSession(WALLET, NOW)).toBeNull()
  })

  it('drops a session that has expired, or is about to', async () => {
    await saveSession(WALLET, stored)
    expect(await loadSession(WALLET, Date.parse(stored.expiresAt) - 30_000)).toBeNull()
    // Deleted, not only hidden.
    expect(await SecureStore.getItemAsync(`costsnap.session.${WALLET}`)).toBeNull()
  })

  it('drops what it cannot read', async () => {
    for (const raw of ['not json', '{"session":""}', '{"session":"x","expiresAt":"soon"}', 'null']) {
      await SecureStore.setItemAsync(`costsnap.session.${WALLET}`, raw)
      expect(await loadSession(WALLET, NOW)).toBeNull()
      expect(await SecureStore.getItemAsync(`costsnap.session.${WALLET}`)).toBeNull()
    }
  })

  it('makes keys only from wallet addresses', async () => {
    expect(sessionKey(WALLET)).toBe(`costsnap.session.${WALLET}`)
    expect(sessionKey('../x')).toBeNull()
    expect(sessionKey('')).toBeNull()
    expect(await loadSession('not a wallet', NOW)).toBeNull()
    await expect(saveSession('not a wallet', stored)).rejects.toThrow()
  })

  it('treats secure storage that cannot be read as signed out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('keystore locked'))
    expect(await loadSession(WALLET, NOW)).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
