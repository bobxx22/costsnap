import AsyncStorage from '@react-native-async-storage/async-storage'
import { describe, expect, it } from 'vitest'
import { appHeader, appVersion, deviceInfo, deviceLabel, type DeviceInfo } from '../device/device'
import { EMAIL_KEY, emailRecipients, loadEmail, saveEmail } from './email'
import { exportFileName } from './export'

const phone = (brand: string | null, model: string | null, isDevice = true): DeviceInfo => ({
  brand,
  model,
  osVersion: '15',
  isDevice,
})

describe('deviceLabel', () => {
  it('names the Seeker', () => {
    expect(deviceLabel(phone('solanamobile', 'Seeker'))).toBe('Solana Mobile Seeker')
    expect(deviceLabel(phone('SolanaMobile', 'seeker'))).toBe('Solana Mobile Seeker')
  })

  it('says when it is an emulator', () => {
    expect(deviceLabel(phone('google', 'sdk_gphone64_x86_64', false))).toBe('Android emulator')
  })

  it('shows the brand and the model of any other phone', () => {
    expect(deviceLabel(phone('google', 'Pixel 9'))).toBe('Google Pixel 9')
    expect(deviceLabel(phone('samsung', 'SM-S918B'))).toBe('Samsung SM-S918B')
    expect(deviceLabel(phone('OnePlus', 'OnePlus 12'))).toBe('OnePlus 12')
    expect(deviceLabel(phone('solanamobile', 'Saga'))).toBe('Solanamobile Saga')
    expect(deviceLabel(phone(null, 'Pixel 9'))).toBe('Pixel 9')
    expect(deviceLabel(phone('xiaomi', null))).toBe('Xiaomi')
    expect(deviceLabel(phone(null, null))).toBe('This phone')
  })

  it('reads what the phone reports', () => {
    expect(deviceLabel(deviceInfo())).toBe('Android emulator')
    expect(appVersion()).toBe('1.1.0')
  })
})

describe('appHeader', () => {
  it('describes the app and the phone', () => {
    expect(appHeader(phone('google', 'Pixel 9'), '1.1.0')).toBe('CostSnap/1.1.0 (Android 15; google Pixel 9; device)')
    expect(appHeader(phone('google', 'sdk_gphone64_x86_64', false), '1.1.0')).toBe(
      'CostSnap/1.1.0 (Android 15; google sdk_gphone64_x86_64; emulator)',
    )
    expect(appHeader({ brand: null, model: null, osVersion: null, isDevice: true }, '')).toBe(
      'CostSnap/unknown (Android unknown; unknown; device)',
    )
  })

  it('stays a valid header value whatever the phone reports', () => {
    const value = appHeader(phone('Ünïcode;(brand)', `Model\n${'x'.repeat(400)}`), '1.1.0')
    expect(value).toMatch(/^[\x20-\x7E]+$/)
    expect(value.length).toBeLessThanOrEqual(200)
    expect(value.startsWith('CostSnap/1.1.0 (Android 15; ?n?code brand Model')).toBe(true)
  })
})

describe('email', () => {
  it('fills in the saved address only when it looks like one', () => {
    expect(emailRecipients(' name@example.com ')).toEqual(['name@example.com'])
    for (const value of ['', 'name', 'name@', 'name@example', 'a b@example.com', `${'x'.repeat(250)}@example.com`]) {
      expect(emailRecipients(value)).toEqual([])
    }
  })

  it('keeps the address on the phone, and forgets an empty one', async () => {
    await saveEmail(' name@example.com ')
    expect(await AsyncStorage.getItem(EMAIL_KEY)).toBe('name@example.com')
    expect(await loadEmail()).toBe('name@example.com')
    await saveEmail('half@')
    expect(await loadEmail()).toBe('half@')
    await saveEmail('  ')
    expect(await AsyncStorage.getItem(EMAIL_KEY)).toBeNull()
    expect(await loadEmail()).toBe('')
  })
})

describe('exportFileName', () => {
  it('dates the ZIP in UTC', () => {
    expect(exportFileName(new Date('2026-12-14T23:30:00-02:00'))).toBe('costsnap-proofs-2026-12-15.zip')
  })
})
