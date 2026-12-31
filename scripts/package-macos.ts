import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import pkg from '../package.json'
import { buildResources, electronRuntime, releaseRoot, root } from './package-desktop'

if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
  throw new Error('package:mac requires Apple Silicon or Intel macOS.')

const args = z
  .union([
    z.tuple([]),
    z.tuple([z.literal('--notarize'), z.string().regex(/^Developer ID Application: .+/), z.string().trim().min(1)]),
  ])
  .safeParse(process.argv.slice(2))
if (!args.success) throw new Error('Usage: bun run package:mac [--notarize "Developer ID Application: …" "profile"]')
const [, identity, profile] = args.data
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const name = `AgentShell-${pkg.version}-mac-${process.arch}`
const dist = electronRuntime()
const electron = join(dist, 'Electron.app')
const bundleId = 'com.agentshell.desktop'
const entitlements = join(root, 'desktop', 'entitlements.mac.plist')

function run(tool: string, ...args: string[]) {
  return execFileSync(`/usr/bin/${tool}`, args, { encoding: 'utf8' }).trim()
}

function rebrand(app: string, original: string, id: string) {
  const product = original.replace('Electron', 'AgentShell')
  const bin = join(app, 'Contents', 'MacOS')
  renameSync(join(bin, original), join(bin, product))
  const plist = join(app, 'Contents', 'Info.plist')
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: id,
    CFBundleExecutable: product,
    CFBundleDisplayName: product,
    CFBundleName: product,
    CFBundleVersion: pkg.version,
    CFBundleShortVersionString: pkg.version,
  }))
    run('plutil', '-replace', key, '-string', value, plist)
  if (id === bundleId) {
    run('plutil', '-replace', 'CFBundleIconFile', '-string', 'icon.icns', plist)
    run('plutil', '-remove', 'ElectronAsarIntegrity', plist)
  }
}

function buildIcon(work: string, resources: string) {
  const set = join(work, 'icon.iconset')
  mkdirSync(set)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale)
      const file = join(set, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)
      run('sips', '-z', pixels, pixels, join(resources, 'app', 'icon.png'), '--out', file)
    }
  }
  run('iconutil', '-c', 'icns', set, '-o', join(resources, 'icon.icns'))
  rmSync(join(resources, 'electron.icns'))
}

function sign(path: string, jit = false) {
  const flags = identity ? ['--timestamp', '--options', 'runtime'] : ['--timestamp=none']
  if (jit) flags.push('--entitlements', entitlements)
  run('codesign', '--force', '--sign', identity ?? '-', ...flags, path)
}

function signFrameworks(frameworks: string) {
  // Sign nested code before the containing framework seals its resources.
  const electron = join(frameworks, 'Electron Framework.framework', 'Versions', 'A')
  for (const folder of ['Libraries', 'Helpers']) {
    const dir = join(electron, folder)
    for (const file of readdirSync(dir)) {
      if (folder === 'Helpers' || file.endsWith('.dylib')) sign(join(dir, file))
    }
  }
  sign(join(frameworks, 'Squirrel.framework', 'Versions', 'A', 'Resources', 'ShipIt'))
  for (const file of readdirSync(frameworks)) {
    if (file.endsWith('.framework')) sign(join(frameworks, file))
    if (!file.startsWith('Electron Helper') || !file.endsWith('.app')) continue
    const helper = join(frameworks, file.replace('Electron', 'AgentShell'))
    renameSync(join(frameworks, file), helper)
    const role = file.match(/\((\w+)\)/)?.[1]
    rebrand(helper, file.slice(0, -4), `${bundleId}.helper${role ? `.${role}` : ''}`)
    sign(helper, true)
  }
}

function notarize(archive: string, target: string, profile: string) {
  const result = run(
    'xcrun',
    'notarytool',
    'submit',
    archive,
    '--keychain-profile',
    profile,
    '--wait',
    '--output-format',
    'json',
  )
  const { status, id } = z.object({ status: z.string(), id: z.string() }).parse(JSON.parse(result))
  if (status !== 'Accepted') throw new Error(`Notarization ${id}: ${status}`)
  run('xcrun', 'stapler', 'staple', target)
  run('xcrun', 'stapler', 'validate', target)
}

console.log('[package:mac] preparing', name, identity ? '(Developer ID + notarization)' : '(local ad-hoc signature)')
run('lipo', '-verify_arch', arch, join(electron, 'Contents', 'MacOS', 'Electron'))
run('lipo', '-verify_arch', arch, process.execPath)
mkdirSync(releaseRoot, { recursive: true })
const work = mkdtempSync(join(releaseRoot, '.mac-'))
const stage = join(work, 'stage')
const app = join(stage, 'AgentShell.app')
const resources = join(app, 'Contents', 'Resources')
const bun = join(resources, 'runtime', 'bun')
const zip = join(work, `${name}.zip`)
const dmg = join(work, `${name}.dmg`)
try {
  mkdirSync(stage)
  // Electron frameworks use relative symlinks that must survive copying and archiving.
  run('ditto', '--norsrc', electron, app)
  rebrand(app, 'Electron', bundleId)
  await buildResources(resources)
  for (const file of ['LICENSE', 'LICENSES.chromium.html']) copyFileSync(join(dist, file), join(resources, file))
  buildIcon(work, resources)
  chmodSync(bun, 0o755)
  sign(bun, true)
  signFrameworks(join(app, 'Contents', 'Frameworks'))
  sign(app, true)
  run('codesign', '--verify', '--deep', '--strict', app)
  run('codesign', '--verify', '--strict', bun)
  const version = execFileSync(bun, ['--version'], { encoding: 'utf8' }).trim()
  if (version !== Bun.version) throw new Error('Bundled Bun version mismatch.')

  if (profile) {
    const submission = join(work, 'submission.zip')
    run('ditto', '-c', '-k', '--keepParent', app, submission)
    notarize(submission, app, profile)
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])
  }
  run('ditto', '-c', '-k', '--keepParent', app, zip)
  symlinkSync('/Applications', join(stage, 'Applications'))
  // Older build hosts lack diskutil's replacement for the deprecated hdiutil create command.
  const diskutil = '/usr/sbin/diskutil'
  const create = ['image', 'create', 'from']
  if (spawnSync(diskutil, [...create, '--help']).status === 0) {
    execFileSync(diskutil, [...create, '--volumeName', 'AgentShell', '--format', 'UDZO', stage, dmg])
  } else {
    run('hdiutil', 'create', '-volname', 'AgentShell', '-srcfolder', stage, '-format', 'UDZO', dmg)
  }
  if (identity && profile) {
    run('codesign', '--force', '--timestamp', '--sign', identity, dmg)
    notarize(dmg, dmg, profile)
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg])
  }
  run('hdiutil', 'verify', dmg)

  // Leave the previous package in place until all checks have passed.
  const out = join(releaseRoot, name)
  mkdirSync(out, { recursive: true })
  rmSync(join(out, 'AgentShell.app'), { recursive: true, force: true })
  renameSync(app, join(out, 'AgentShell.app'))
  renameSync(zip, `${out}.zip`)
  renameSync(dmg, `${out}.dmg`)
  console.log(`[package:mac] ${out}/AgentShell.app\n${out}.zip\n${out}.dmg`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
