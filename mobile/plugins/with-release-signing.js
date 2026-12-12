const { withAppBuildGradle } = require('expo/config-plugins')

/**
 * Signs release builds with a keystore that lives outside the repository.
 *
 * The native project is generated (`expo prebuild`), so the signing setup cannot be edited in
 * `android/app/build.gradle` by hand: this plugin writes it on every prebuild. The keystore is
 * named by four Gradle properties, given in `~/.gradle/gradle.properties`, with `-P`, or as
 * `ORG_GRADLE_PROJECT_*` environment variables (what `scripts/build-apk.mjs` does):
 *
 *   COSTSNAP_UPLOAD_STORE_FILE, COSTSNAP_UPLOAD_STORE_PASSWORD,
 *   COSTSNAP_UPLOAD_KEY_ALIAS, COSTSNAP_UPLOAD_KEY_PASSWORD
 *
 * Without them a release build is signed with the debug keystore, as in the Expo template, so
 * anyone can still build and run the app. A test build (`-PCOSTSNAP_TEST_BUILD=true`, set by
 * `scripts/build-apk.mjs` for plain-http or non-https builds) is always signed with the debug keystore.
 */
const USE_RELEASE_KEY =
  "project.hasProperty('COSTSNAP_UPLOAD_STORE_FILE') && !project.hasProperty('COSTSNAP_TEST_BUILD')"
const RELEASE_CONFIG = `        release {
            if (${USE_RELEASE_KEY}) {
                storeFile file(project.property('COSTSNAP_UPLOAD_STORE_FILE'))
                storePassword project.property('COSTSNAP_UPLOAD_STORE_PASSWORD')
                keyAlias project.property('COSTSNAP_UPLOAD_KEY_ALIAS')
                keyPassword project.property('COSTSNAP_UPLOAD_KEY_PASSWORD')
            }
        }
`

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    let gradle = mod.modResults.contents
    if (gradle.includes('COSTSNAP_UPLOAD_STORE_FILE')) return mod

    // The release build type first: after the next step "release {" also appears in signingConfigs.
    const withBuildType = gradle.replace(
      /(buildTypes \{[\s\S]*?release \{[\s\S]*?)signingConfig signingConfigs\.debug/,
      // One argument in parentheses: Groovy would read `signingConfig (a) ? b : c` as a call with a boolean.
      `$1signingConfig(${USE_RELEASE_KEY} ? signingConfigs.release : signingConfigs.debug)`,
    )
    const withConfig = withBuildType.replace(/(signingConfigs \{\s*debug \{[\s\S]*?\n {8}\}\n)/, `$1${RELEASE_CONFIG}`)
    if (withBuildType === gradle || withConfig === withBuildType) {
      throw new Error('with-release-signing: android/app/build.gradle does not look like the Expo template any more.')
    }
    mod.modResults.contents = withConfig
    return mod
  })
}
