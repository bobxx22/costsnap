import Constants from 'expo-constants'
import * as Device from 'expo-device'

/** What the phone reports about itself. Any of it may be missing; the phone can say anything here. */
export interface DeviceInfo {
  brand: string | null
  model: string | null
  osVersion: string | null
  /** False on an emulator. */
  isDevice: boolean
}

export function deviceInfo(): DeviceInfo {
  return {
    brand: Device.brand,
    model: Device.modelName,
    osVersion: Device.osVersion,
    isDevice: Device.isDevice,
  }
}

/** The app's version from app.json, e.g. "1.1.0". */
export function appVersion(): string {
  return Constants.expoConfig?.version?.trim() || 'unknown'
}

const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim()

/** "Solana Mobile Seeker", "Android emulator", or the brand and model, e.g. "Google Pixel 9". */
export function deviceLabel(info: DeviceInfo): string {
  const brand = clean(info.brand)
  const model = clean(info.model)
  if (brand.toLowerCase() === 'solanamobile' && model.toLowerCase() === 'seeker') return 'Solana Mobile Seeker'
  if (!info.isDevice) return 'Android emulator'
  const name = brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : ''
  // Some phones repeat the brand in the model ("OnePlus" + "OnePlus 12").
  if (!model) return name || 'This phone'
  if (!name || model.toLowerCase().startsWith(name.toLowerCase())) return model
  return `${name} ${model}`
}

/**
 * The x-costsnap-app header: "CostSnap/1.1.0 (Android 16; google sdk_gphone64_x86_64; emulator)". Header values must
 * be plain ASCII, so anything else a phone reports is replaced; the server keeps at most 200 characters.
 */
export function appHeader(info: DeviceInfo, version: string): string {
  const part = (value: string | null) =>
    clean(value)
      .replace(/[^\x20-\x7E]/g, '?')
      .replace(/[;()]/g, ' ')
      .trim()
  const os = part(info.osVersion) || 'unknown'
  const phone = [part(info.brand), part(info.model)].filter(Boolean).join(' ') || 'unknown'
  const value = `CostSnap/${part(version) || 'unknown'} (Android ${os}; ${phone}; ${info.isDevice ? 'device' : 'emulator'})`
  return value.replace(/\s+/g, ' ').slice(0, 200)
}
