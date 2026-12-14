import { describe, expect, it } from 'vitest'
import { redirectSystemPath } from '@/app/+native-intent'

const open = (path: string) => redirectSystemPath({ path, initial: false })

describe('redirectSystemPath', () => {
  it("opens the app's own screens, Settings included", () => {
    expect(open('costsnap://settings')).toBe('/settings')
    expect(open('/settings')).toBe('/settings')
    expect(open('costsnap://history/')).toBe('/history')
    expect(open('costsnap://proof/abc')).toBe('/proof/abc')
  })

  it('opens Settings when the identity check sends the phone back', () => {
    expect(open('costsnap://identity-done')).toBe('/settings')
    expect(open('costsnap://identity-done?verificationSessionId=x&status=Approved')).toBe('/settings')
    expect(redirectSystemPath({ path: 'costsnap://identity-done', initial: true })).toBe('/settings')
  })

  it('never opens a screen in the middle of a proof from outside', () => {
    for (const route of ['reading', 'review', 'match', 'result']) {
      expect(open(`costsnap://${route}`)).toBe('/')
      expect(open(`/${route}`)).toBe('/')
      expect(redirectSystemPath({ path: `costsnap://${route}/`, initial: true })).toBe('/')
    }
    expect(open('costsnap://capture')).toBe('/capture')
  })

  it('starts at Home for anything else, such as a share intent', () => {
    expect(open('content://media/external/images/1')).toBe('/')
    expect(open('costsnap://nowhere')).toBe('/')
    expect(open('costsnap://')).toBe('/')
  })
})
