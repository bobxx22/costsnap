import AsyncStorage from '@react-native-async-storage/async-storage'
import { looksLikeEmail } from '../design/utils/format'

/** The default address for "Email" on a proof. Kept on this phone only. */
export const EMAIL_KEY = 'costsnap:email:v1'

export async function loadEmail(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(EMAIL_KEY))?.trim() ?? ''
  } catch {
    return ''
  }
}

/** Keeps what was typed, even half an address, so the field shows it again; an empty field forgets it. */
export async function saveEmail(value: string): Promise<void> {
  const clean = value.trim().slice(0, 320)
  try {
    if (clean) await AsyncStorage.setItem(EMAIL_KEY, clean)
    else await AsyncStorage.removeItem(EMAIL_KEY)
  } catch (err) {
    console.warn('email: not kept', err)
  }
}

/** The recipient filled in on a proof's email: the saved address when it looks like one, otherwise nobody. */
export function emailRecipients(value: string): string[] {
  const clean = value.trim()
  return clean.length <= 254 && looksLikeEmail(clean) ? [clean] : []
}
