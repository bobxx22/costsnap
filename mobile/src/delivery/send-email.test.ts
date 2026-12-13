import * as MailComposer from 'expo-mail-composer'
import { Share } from 'react-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProofFileResponse } from '../api/types'
import { proof as mockProof } from '../design/mocks'
import { sha256Hex } from '../receipt/files'

// A file system in memory: what is on the phone, and what the storage links serve.
const { disk, remote } = vi.hoisted(() => ({
  disk: new Map<string, Uint8Array>(),
  remote: new Map<string, Uint8Array>(),
}))

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string
    exists = true
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = typeof parent === 'string' ? parent : `${parent.uri}/${name}`
    }
    create() {}
    list() {
      return [...disk.keys()].filter((uri) => uri.startsWith(`${this.uri}/`)).map((uri) => new File(uri))
    }
  }
  class File {
    uri: string
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = typeof parent === 'string' ? parent : `${parent.uri}/${name}`
    }
    get exists() {
      return disk.has(this.uri)
    }
    async bytes() {
      return disk.get(this.uri)!
    }
    delete() {
      disk.delete(this.uri)
    }
    static async downloadFileAsync(url: string, target: File) {
      const body = remote.get(url)
      if (!body) throw new Error('UnableToDownload: 404')
      disk.set(target.uri, body)
      return target
    }
  }
  return {
    Directory,
    File,
    Paths: { document: new Directory('file:///docs'), cache: new Directory('file:///cache') },
  }
})

const { emailProof, receiptAttachment } = await import('./send-email')

const receipt = new TextEncoder().encode('the receipt photo')
const proof = { ...mockProof, receiptHash: sha256Hex(receipt) }
const kept = `file:///docs/receipts/${proof.receiptHash}.jpg`
const LINK = 'https://x.supabase.co/storage/v1/object/sign/costsnap-receipts/abc?token=t'
const held: ProofFileResponse = { ok: true, url: LINK, contentType: 'image/jpeg', expiresAt: '2026-12-14T00:05:00Z' }

beforeEach(() => {
  disk.clear()
  remote.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('receiptAttachment', () => {
  it('attaches the file kept on the phone when it is the one the proof names', async () => {
    disk.set(kept, receipt)
    const link = vi.fn(async () => held)
    expect(await receiptAttachment(proof, link)).toBe(kept)
    expect(link).not.toHaveBeenCalled()
  })

  it('downloads the file CostSnap holds otherwise, into the cache, keeping only the latest copy there', async () => {
    remote.set(LINK, receipt)
    disk.set('file:///cache/receipt-files/receipt-00000000.jpg', new TextEncoder().encode('an earlier email'))
    const uri = await receiptAttachment(proof, async () => held)
    expect(uri).toBe(`file:///cache/receipt-files/receipt-${proof.receiptHash.slice(0, 8)}.jpg`)
    expect(disk.get(uri!)).toEqual(receipt)
    expect([...disk.keys()]).toEqual([uri])
  })

  it('never attaches a file whose SHA-256 is not the proof', async () => {
    disk.set(kept, new TextEncoder().encode('another photo'))
    remote.set(LINK, new TextEncoder().encode('yet another photo'))
    expect(await receiptAttachment(proof, async () => held)).toBeNull()
    // The download that did not match is not left behind.
    expect([...disk.keys()]).toEqual([kept])
  })

  it('attaches nothing when signed out, or when CostSnap holds no file', async () => {
    expect(await receiptAttachment(proof, null)).toBeNull()
    const none: ProofFileResponse = {
      ok: false,
      error: { kind: 'unknown', message: 'CostSnap holds no receipt file for this proof.', retryable: false },
    }
    expect(await receiptAttachment(proof, async () => none)).toBeNull()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await receiptAttachment(proof, async () => held)).toBeNull()
    expect(warn).toHaveBeenCalled()
  })
})

describe('emailProof', () => {
  it('opens the mail app with the saved address, the summary and the file', async () => {
    expect(await emailProof(proof, 'name@example.com', kept)).toBe('mail')
    const options = vi.mocked(MailComposer.composeAsync).mock.lastCall![0]
    expect(options.recipients).toEqual(['name@example.com'])
    expect(options.subject).toBe('CostSnap proof: 1,840.00 UAH, SAMPLE Bistro Podil')
    expect(options.body).toContain(`Check the proof: ${proof.verifyUrl}`)
    expect(options.body).toContain('The attached file is the receipt this proof names.')
    expect(options.attachments).toEqual([kept])
  })

  it('leaves the recipient empty when the saved address is not one', async () => {
    await emailProof(proof, 'half@', null)
    const options = vi.mocked(MailComposer.composeAsync).mock.lastCall![0]
    expect(options.recipients).toEqual([])
    expect(options.attachments).toEqual([])
    expect(options.body).not.toContain('attached')
  })

  it('shares the text when the phone has no mail app', async () => {
    vi.mocked(MailComposer.isAvailableAsync).mockResolvedValueOnce(false)
    const share = vi.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined })
    vi.mocked(MailComposer.composeAsync).mockClear()
    expect(await emailProof(proof, 'name@example.com', kept)).toBe('share')
    expect(MailComposer.composeAsync).not.toHaveBeenCalled()
    expect(share.mock.lastCall![0]).toMatchObject({ title: 'CostSnap proof: 1,840.00 UAH, SAMPLE Bistro Podil' })
  })
})
