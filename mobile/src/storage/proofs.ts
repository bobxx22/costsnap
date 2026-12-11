import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Proof } from '../design/contract'

/** Proofs this phone wrote, newest first. Kept on the phone only; the chain holds the public part. */
const KEY = 'costsnap:proofs:v1'
const MAX = 200

export async function loadProofs(): Promise<Proof[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY)
    const list = raw ? (JSON.parse(raw) as Proof[]) : []
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export async function saveProof(proof: Proof): Promise<Proof[]> {
  const list = [proof, ...(await loadProofs()).filter((p) => p.id !== proof.id)].slice(0, MAX)
  await AsyncStorage.setItem(KEY, JSON.stringify(list))
  return list
}

export async function findProof(id: string): Promise<Proof | undefined> {
  return (await loadProofs()).find((p) => p.id === id)
}
