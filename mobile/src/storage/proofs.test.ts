import { describe, expect, it } from 'vitest'
import { proof } from '../design/mocks'
import type { Proof } from '../design/contract'
import { mergeProofs } from './proofs'

const at = (id: string, createdAt: string, extra: Partial<Proof> = {}): Proof => ({ ...proof, id, createdAt, ...extra })

describe('mergeProofs', () => {
  it("lists the phone's and the server's proofs once each, newest first", () => {
    const local = [at('b', '2026-12-12T10:00:00Z'), at('a', '2026-12-10T10:00:00Z')]
    const server = [at('c', '2026-12-13T10:00:00Z'), at('a', '2026-12-10T10:00:00Z')]
    expect(mergeProofs(local, server).map((p) => p.id)).toEqual(['c', 'b', 'a'])
  })

  it("keeps the phone's copy, with the server's word on the signer and the file", () => {
    const local = [at('a', '2026-12-10T10:00:00Z', { verifyUrl: 'https://costsnap.test/p/a' })]
    const server = [
      at('a', '2026-12-10T10:00:00Z', { verifyUrl: 'https://other.test/p/a', signer: 'W', fileStored: false }),
    ]
    const [merged] = mergeProofs(local, server)
    expect(merged).toMatchObject({ verifyUrl: 'https://costsnap.test/p/a', signer: 'W', fileStored: false })
    // A server copy that says nothing leaves the phone's word as it is.
    const [kept] = mergeProofs(
      [at('a', '2026-12-10T10:00:00Z', { fileStored: true })],
      [at('a', '2026-12-10T10:00:00Z')],
    )
    expect(kept!.fileStored).toBe(true)
  })

  it('is the local list alone when signed out', () => {
    const local = [at('a', '2026-12-10T10:00:00Z'), at('b', 'not a date')]
    expect(mergeProofs(local, []).map((p) => p.id)).toEqual(['a', 'b'])
  })
})
