import { vi } from 'vitest'

// Native modules the app imports but that cannot load in Node. Tests that need behaviour mock them again.
vi.mock('expo-asset', () => ({
  Asset: { loadAsync: vi.fn(async () => [{ localUri: 'file:///sample.png', uri: 'file:///sample.png' }]) },
}))
vi.mock('expo-file-system', () => {
  class Directory {
    exists = true
    create() {}
  }
  class File {
    uri: string
    exists = false
    constructor(...parts: unknown[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : 'dir')).join('/')
    }
    async bytes() {
      return new TextEncoder().encode(this.uri)
    }
    async base64() {
      return 'AAAA'
    }
    async copy() {}
    create() {}
    async write() {}
  }
  return { Directory, File, Paths: { document: new Directory(), cache: new Directory() } }
})
vi.mock('expo-image-manipulator', () => ({ ImageManipulator: { manipulate: vi.fn() }, SaveFormat: { JPEG: 'jpeg' } }))
vi.mock('expo-localization', () => ({
  getCalendars: () => [{ timeZone: 'Europe/Kyiv' }],
  getLocales: () => [{ currencyCode: 'UAH' }],
}))
vi.mock('react-native-quick-crypto', async () => {
  // Node's own crypto stands in for the native one (the app has no Node types, hence the indirection).
  const nodeCrypto = 'node:crypto'
  const { createHash } = (await import(nodeCrypto)) as { createHash: (algorithm: string) => unknown }
  return { createHash, install: () => {} }
})
vi.mock('@solana-mobile/seeker-connect-react-native', () => ({
  SeekerConnect: {
    configure: vi.fn(async () => {}),
    restore: vi.fn(async () => null),
    connect: vi.fn(),
    disconnect: vi.fn(async () => {}),
    signMessages: vi.fn(),
  },
  SeekerConnectError: class extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  },
}))
vi.mock('expo-media-library/legacy', () => ({ requestPermissionsAsync: vi.fn(), saveToLibraryAsync: vi.fn() }))
