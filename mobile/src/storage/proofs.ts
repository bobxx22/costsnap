import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Proof } from '../design/contract'

/** Proofs this phone wrote, newest first. Kept on the phone only; the chain holds the public part. */
const KEY = 'costsnap:proofs:v1'
const MAX = 200
/** The phone's list plus the server's (at most 200 each). */
const MAX_LISTED = 400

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

/**
 * The phone's own proofs with the ones the server holds for the signed-in wallet, newest first, each once (by id).
 * A proof on both keeps the phone's copy, with the server's word on who signed it and whether its file is held.
 */
export function mergeProofs(local: Proof[], remote: Proof[]): Proof[] {
  const byId = new Map<string, Proof>()
  for (const proof of remote) if (!byId.has(proof.id)) byId.set(proof.id, proof)
  for (const proof of local) {
    const server = byId.get(proof.id)
    byId.set(
      proof.id,
      server
        ? {
            ...proof,
            ...(server.signer !== undefined ? { signer: server.signer } : {}),
            ...(server.fileStored !== undefined ? { fileStored: server.fileStored } : {}),
          }
        : proof,
    )
  }
  const time = (p: Proof) => {
    const t = Date.parse(p.createdAt)
    return Number.isNaN(t) ? 0 : t
  }
  return [...byId.values()].sort((a, b) => time(b) - time(a)).slice(0, MAX_LISTED)
}
