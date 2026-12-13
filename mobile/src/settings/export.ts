import { Directory, File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'

/**
 * The export ZIP (every proof of the wallet with its receipt files) comes as a link valid for an hour. It is saved in
 * the app's cache, where only the newest export is kept, and handed to the share sheet.
 */

/** "costsnap-proofs-2026-12-14.zip" (UTC date). */
export function exportFileName(now: Date = new Date()): string {
  return `costsnap-proofs-${now.toISOString().slice(0, 10)}.zip`
}

export async function downloadExport(url: string, now: Date = new Date()): Promise<File> {
  const dir = new Directory(Paths.cache, 'exports')
  if (dir.exists) {
    for (const entry of dir.list()) {
      try {
        entry.delete()
      } catch (err) {
        console.warn('old export', err)
      }
    }
  } else {
    dir.create({ intermediates: true })
  }
  return File.downloadFileAsync(url, new File(dir, exportFileName(now)), { idempotent: true })
}

export async function shareExport(file: File): Promise<void> {
  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/zip',
    dialogTitle: 'CostSnap proofs',
    UTI: 'public.zip-archive',
  })
}
