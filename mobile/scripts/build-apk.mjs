#!/usr/bin/env node

/**
 * Builds the release APK and puts it at `dist/costsnap.apk`, with its SHA-256 next to it.
 *
 *   npm run apk                                   # arm64-v8a, armeabi-v7a, x86_64: phones and emulators
 *   npm run apk -- --archs=arm64-v8a              # 64-bit phones only (smaller)
 *   npm run apk -- --archs=arm64-v8a,x86_64       # add x86_64 for an emulator
 *   npm run apk -- --clean                        # regenerate the native project from scratch
 *   npm run apk -- --minify                       # shrink the code with R8 (smaller download)
 *
 * Needs JDK 17 (JAVA_HOME) and the Android SDK (ANDROID_HOME). The keystore is read from
 * `~/.config/costsnap/keystore.properties` (or the file named by COSTSNAP_KEYSTORE_PROPERTIES):
 *
 *   storeFile=/absolute/path/to/costsnap-release.keystore
 *   storePassword=...
 *   keyAlias=costsnap
 *   keyPassword=...
 *
 * Without that file the APK is signed with the debug keystore and the script says so. A test build that may talk plain
 * http (COSTSNAP_ALLOW_CLEARTEXT=1) or to a server that is not https is always signed with the debug keystore, so it
 * can never pass for the release app or replace it on a phone.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const android = path.join(root, 'android')
const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback

// Phones are 64-bit ARM; a few budget ones still run a 32-bit Android (armeabi-v7a). Emulators on a
// PC (Android Studio, MuMu, BlueStacks, LDPlayer) are x86_64: without their own libraries they fall
// back to translating ARM code, and React Native then looks for its libraries in the wrong folder.
// The app talks only to its server; a build without one would quietly point at a placeholder domain.
if (!process.env.EXPO_PUBLIC_API_URL && !flag('allow-placeholder')) {
  console.error(
    'Set EXPO_PUBLIC_API_URL to the server (e.g. https://costsnap-proof.vercel.app), or pass --allow-placeholder.',
  )
  process.exit(1)
}

const archs = option('archs', 'arm64-v8a,armeabi-v7a,x86_64')
const demoBuild = process.env.EXPO_PUBLIC_COSTSNAP_DEMO === '1'
const testBuild =
  demoBuild ||
  process.env.COSTSNAP_ALLOW_CLEARTEXT === '1' ||
  !(process.env.EXPO_PUBLIC_API_URL ?? '').startsWith('https://')
// A test build never takes the release APK's place, on disk either.
const output = path.join(
  root,
  'dist',
  option('out', demoBuild ? 'costsnap-demo.apk' : testBuild ? 'costsnap-test.apk' : 'costsnap.apk'),
)

function run(command, commandArgs, options = {}) {
  console.log(`\n> ${command} ${commandArgs.join(' ')}`)
  const result = spawnSync(command, commandArgs, { cwd: root, shell: true, stdio: 'inherit', ...options })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function keystoreEnv() {
  if (testBuild) {
    console.warn(
      '\n! A test build (plain http or no https server): signed with the debug keystore, not the release key.',
    )
    return {}
  }
  const file =
    process.env.COSTSNAP_KEYSTORE_PROPERTIES ?? path.join(os.homedir(), '.config', 'costsnap', 'keystore.properties')
  if (!fs.existsSync(file)) {
    console.warn(`\n! No ${file}: this build is signed with the debug keystore.`)
    return {}
  }
  const values = Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim()]),
  )
  for (const key of ['storeFile', 'storePassword', 'keyAlias', 'keyPassword']) {
    if (!values[key]) throw new Error(`${file}: "${key}" is missing.`)
  }
  // Gradle turns ORG_GRADLE_PROJECT_<name> into a project property, so no secret is on a command line.
  return {
    ORG_GRADLE_PROJECT_COSTSNAP_UPLOAD_KEY_ALIAS: values.keyAlias,
    ORG_GRADLE_PROJECT_COSTSNAP_UPLOAD_KEY_PASSWORD: values.keyPassword,
    ORG_GRADLE_PROJECT_COSTSNAP_UPLOAD_STORE_FILE: values.storeFile,
    ORG_GRADLE_PROJECT_COSTSNAP_UPLOAD_STORE_PASSWORD: values.storePassword,
  }
}

/** The environment without release signing variables for a test build (keystoreEnv adds them back otherwise). */
function withoutReleaseKey(env) {
  if (!testBuild) return env
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.startsWith('ORG_GRADLE_PROJECT_COSTSNAP_UPLOAD_')),
  )
}

if (flag('clean') || !fs.existsSync(android)) {
  run('npx', ['expo', 'prebuild', '-p', 'android', '--clean', '--no-install'])
} else if (!flag('no-prebuild')) {
  run('npx', ['expo', 'prebuild', '-p', 'android', '--no-install'])
}

const minify = flag('minify')
run(
  path.join(android, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew'),
  [
    'assembleRelease',
    `-PreactNativeArchitectures=${archs}`,
    `-Pandroid.enableMinifyInReleaseBuilds=${minify}`,
    `-Pandroid.enableShrinkResourcesInReleaseBuilds=${minify}`,
    // Native libraries are extracted at install time instead of being loaded from inside the APK.
    // Loading from the APK needs the ABI folder of the device's primary ABI; an emulator that runs
    // ARM code through a translator has none, and the app would close at start-up.
    '-Pexpo.useLegacyPackaging=true',
    '-Dorg.gradle.jvmargs=-Xmx6g',
    '--console=plain',
    // The signing plugin signs with the debug keystore when this is set, whatever ~/.gradle holds.
    ...(testBuild ? ['-PCOSTSNAP_TEST_BUILD=true'] : []),
  ],
  { cwd: android, env: { ...withoutReleaseKey(process.env), ...keystoreEnv() } },
)

const built = path.join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
fs.mkdirSync(path.dirname(output), { recursive: true })
fs.copyFileSync(built, output)
const sha256 = createHash('sha256').update(fs.readFileSync(output)).digest('hex')
fs.writeFileSync(`${output}.sha256`, `${sha256}  ${path.basename(output)}\n`)
console.log(`\n${output}\n${(fs.statSync(output).size / 1024 / 1024).toFixed(1)} MB (${archs})\nSHA-256 ${sha256}`)
