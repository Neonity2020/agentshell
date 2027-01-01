import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isWritableDirectory,
  listArchiveEntries,
  prepareUpdate,
  UpdateError,
  validateArchiveListing,
  verifyExtractedApp,
} from '../../desktop/update'
import { availableUpdate, expectUpdateError, withTemp } from './update-fixture'

test('archive listing validation rejects traversal and unexpected roots', () => {
  expect(() =>
    validateArchiveListing(['AgentShell.app/', 'AgentShell.app/Contents/Info.plist'], 'darwin'),
  ).not.toThrow()
  expect(() =>
    validateArchiveListing(['AgentShell-win32-x64/', 'AgentShell-win32-x64/AgentShell.exe'], 'win32'),
  ).not.toThrow()
  const badLists: Array<[string[], string]> = [
    [[], 'darwin'],
    [['AgentShell.app/../evil'], 'darwin'],
    [['/AgentShell.app/Contents/Info.plist'], 'darwin'],
    [['C:/AgentShell.app/file'], 'darwin'],
    [['AgentShell.app\\file'], 'darwin'],
    [['AgentShell.app/./file'], 'darwin'],
    [['Other.app/file'], 'darwin'],
    [['AgentShell.app/'], 'win32'],
    [['AgentShell-win32-x64/AgentShell.exe', 'extra.txt'], 'win32'],
  ]
  for (const [entries, platform] of badLists) {
    expect(() => validateArchiveListing(entries, platform)).toThrow(UpdateError)
  }
  expect(() => validateArchiveListing(['AgentShell.app/a'], 'linux')).toThrow(UpdateError)
})

function writeAppFixture(root: string, platform: 'darwin' | 'win32', version: string): string {
  const appPath = join(root, platform === 'darwin' ? 'AgentShell.app' : 'AgentShell-win32-x64')
  const resources = platform === 'darwin' ? join(appPath, 'Contents', 'Resources') : join(appPath, 'resources')
  mkdirSync(join(resources, 'app'), { recursive: true })
  mkdirSync(join(resources, 'server'), { recursive: true })
  mkdirSync(join(resources, 'web'), { recursive: true })
  mkdirSync(join(resources, 'runtime'), { recursive: true })
  writeFileSync(
    join(resources, 'app', 'package.json'),
    JSON.stringify({ name: 'agentshell', version, type: 'module', main: 'main.js' }),
  )
  for (const file of ['main.js', 'preload.cjs', 'icon.png']) writeFileSync(join(resources, 'app', file), 'x')
  for (const file of ['main.js', 'install.js']) writeFileSync(join(resources, 'server', file), 'x')
  writeFileSync(join(resources, 'web', 'index.html'), '<div id="root"></div>')
  if (platform === 'darwin') {
    writeFileSync(join(resources, 'icon.icns'), 'icns')
    mkdirSync(join(appPath, 'Contents', 'MacOS'), { recursive: true })
    const executable = join(appPath, 'Contents', 'MacOS', 'AgentShell')
    const runtime = join(resources, 'runtime', 'bun')
    writeFileSync(executable, '#!/bin/sh\n')
    writeFileSync(runtime, '#!/bin/sh\n')
    chmodSync(executable, 0o755)
    chmodSync(runtime, 0o755)
    writeFileSync(
      join(appPath, 'Contents', 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
</dict></plist>\n`,
    )
  } else {
    writeFileSync(join(resources, 'app', 'icon.ico'), 'ico')
    writeFileSync(join(resources, 'runtime', 'bun.exe'), 'bun')
    writeFileSync(join(appPath, 'AgentShell.exe'), 'exe')
  }
  return appPath
}

test('extracted application verification checks layout, version and executables', async () =>
  withTemp(async (root) => {
    const platforms: Array<'darwin' | 'win32'> = process.platform === 'win32' ? ['win32'] : ['darwin', 'win32']
    for (const platform of platforms) {
      const appRoot = join(root, platform)
      mkdirSync(appRoot)
      const appPath = writeAppFixture(appRoot, platform, '0.2.0')
      expect(() => verifyExtractedApp(appPath, { platform, version: '0.2.0' })).not.toThrow()
      expect(() => verifyExtractedApp(appPath, { platform, version: '0.3.0' })).toThrow(UpdateError)
      const resources = platform === 'darwin' ? join(appPath, 'Contents', 'Resources') : join(appPath, 'resources')
      rmSync(join(resources, 'server', 'install.js'))
      expect(() => verifyExtractedApp(appPath, { platform, version: '0.2.0' })).toThrow(UpdateError)
    }
  }))

// Windows chmod cannot create a valid macOS executable.
test.if(process.platform !== 'win32')('macOS updates require matching bundle versions and executable files', async () =>
  withTemp(async (root) => {
    const wrongVersionRoot = join(root, 'wrong-version')
    mkdirSync(wrongVersionRoot)
    const wrongVersion = writeAppFixture(wrongVersionRoot, 'darwin', '0.1.9')
    expect(() => verifyExtractedApp(wrongVersion, { platform: 'darwin', version: '0.2.0' })).toThrow(UpdateError)

    const wrongPlistRoot = join(root, 'wrong-plist')
    mkdirSync(wrongPlistRoot)
    const wrongPlist = writeAppFixture(wrongPlistRoot, 'darwin', '0.2.0')
    writeFileSync(
      join(wrongPlist, 'Contents', 'Info.plist'),
      '<plist><dict><key>CFBundleShortVersionString</key><string>9.9.9</string>' +
        '<key>CFBundleVersion</key><string>0.2.0</string></dict></plist>',
    )
    expect(() => verifyExtractedApp(wrongPlist, { platform: 'darwin', version: '0.2.0' })).toThrow(UpdateError)

    const notExecutableRoot = join(root, 'not-executable')
    mkdirSync(notExecutableRoot)
    const notExecutable = writeAppFixture(notExecutableRoot, 'darwin', '0.2.0')
    chmodSync(join(notExecutable, 'Contents', 'Resources', 'runtime', 'bun'), 0o644)
    expect(() => verifyExtractedApp(notExecutable, { platform: 'darwin', version: '0.2.0' })).toThrow(UpdateError)
  }),
)

test('prepareUpdate validates listing, unpacks into a sibling staging directory and cleans up failures', async () =>
  withTemp(async (root) => {
    const platform = process.platform === 'win32' ? 'win32' : 'darwin'
    const bundle = platform === 'win32' ? 'AgentShell-win32-x64' : 'AgentShell.app'
    const archive = { ...availableUpdate(new TextEncoder().encode('x')), zipPath: join(root, 'update.zip') }
    const parent = join(root, 'Applications')
    mkdirSync(parent)
    let extracted = 0
    const prepared = await prepareUpdate({
      archive,
      platform,
      targetParent: parent,
      list: () => [`${bundle}/`, `${bundle}/file`],
      extract: (_zip, destination) => {
        extracted++
        writeAppFixture(destination, platform, '0.2.0')
      },
    })
    expect(extracted).toBe(1)
    expect(prepared.staged).toBe(join(prepared.stagingRoot, bundle))
    expect(existsSync(prepared.staged)).toBe(true)
    expect(prepared.stagingRoot.startsWith(join(parent, '.agentshell-update-'))).toBe(true)
    rmSync(prepared.stagingRoot, { recursive: true, force: true })

    await expectUpdateError(
      () =>
        prepareUpdate({
          archive,
          platform,
          targetParent: parent,
          list: () => [`${bundle}/../evil`],
          extract: () => {
            extracted++
          },
        }),
      'invalid_archive',
    )
    expect(extracted).toBe(1)
    expect(readdirSync(parent)).toEqual([])

    await expect(
      prepareUpdate({
        archive,
        platform,
        targetParent: parent,
        list: () => [`${bundle}/`],
        extract: () => {
          throw new Error('unzip failed')
        },
      }),
    ).rejects.toThrow('unzip failed')
    expect(readdirSync(parent)).toEqual([])

    await expectUpdateError(
      () =>
        prepareUpdate({
          archive,
          platform,
          targetParent: parent,
          list: () => [`${bundle}/`],
          extract: (_zip, destination) => {
            writeAppFixture(destination, platform, '0.1.0')
          },
        }),
      'invalid_package',
    )
    expect(readdirSync(parent)).toEqual([])

    const fileParent = join(root, 'not-a-dir')
    writeFileSync(fileParent, 'x')
    expect(isWritableDirectory(parent)).toBe(true)
    expect(isWritableDirectory(fileParent)).toBe(false)
    expect(isWritableDirectory(join(root, 'missing'))).toBe(false)
    await expectUpdateError(
      () => prepareUpdate({ archive, platform, targetParent: fileParent, list: () => [] }),
      'not_writable',
    )
  }))

test('real zip extraction on supported hosts', async () =>
  withTemp(async (root) => {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return
    const platform = process.platform === 'darwin' ? 'darwin' : 'win32'
    const work = join(root, 'work')
    mkdirSync(work)
    writeAppFixture(work, platform, '0.2.0')
    const zipPath = join(root, 'AgentShell-0.2.0.zip')
    if (platform === 'darwin') {
      const result = spawnSync(
        '/usr/bin/ditto',
        ['-c', '-k', '--norsrc', '--keepParent', join(work, 'AgentShell.app'), zipPath],
        {
          encoding: 'utf8',
        },
      )
      expect(result.status).toBe(0)
    } else {
      const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      const result = spawnSync(tar, ['-a', '-c', '-f', zipPath, '-C', work, 'AgentShell-win32-x64'], {
        encoding: 'utf8',
      })
      expect(result.status).toBe(0)
    }
    const parent = join(root, 'Applications')
    mkdirSync(parent)
    const archive = {
      ...availableUpdate(new TextEncoder().encode('x'), { version: '0.2.0', name: `zip-${platform}.zip` }),
      zipPath,
    }
    const entries = listArchiveEntries(zipPath, platform)
    expect(entries.length).toBeGreaterThan(0)
    const prepared = await prepareUpdate({ archive, platform, targetParent: parent })
    expect(existsSync(join(prepared.staged, platform === 'darwin' ? 'Contents' : 'resources'))).toBe(true)
  }))
