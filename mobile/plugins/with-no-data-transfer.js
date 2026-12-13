const fs = require('node:fs')
const path = require('node:path')
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins')

/**
 * Keeps the app's data (the receipt in hand, the list of proofs, the install id, the wallet's authorization, the
 * sign-in session in secure storage) on this phone. allowBackup=false in app.json turns off cloud backups; on Android
 * 12 and later a device-to-device transfer still copies an app's data unless its data extraction rules leave it out,
 * which these do. They cover expo-secure-store's data too, so its own backup rules are switched off in app.json.
 */
const DOMAINS = ['root', 'file', 'database', 'sharedpref', 'external']
const excludeAll = DOMAINS.map((domain) => `    <exclude domain="${domain}" path="." />`).join('\n')
const RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${excludeAll}
  </cloud-backup>
  <device-transfer>
${excludeAll}
  </device-transfer>
</data-extraction-rules>
`

module.exports = function withNoDataTransfer(config) {
  const withRules = withDangerousMod(config, [
    'android',
    async (mod) => {
      const dir = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'costsnap_data_extraction_rules.xml'), RULES)
      return mod
    },
  ])
  return withAndroidManifest(withRules, (mod) => {
    const app = mod.modResults.manifest.application?.[0]
    if (!app) throw new Error('with-no-data-transfer: the manifest has no <application>.')
    app.$['android:dataExtractionRules'] = '@xml/costsnap_data_extraction_rules'
    return mod
  })
}
