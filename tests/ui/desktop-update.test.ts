import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { parseInstallerArgs } from '../../desktop/install'
import {
  assetNameFor,
  checkForUpdate,
  confirmAndInstallUpdate,
  downloadUpdate,
  isNewerVersion,
  isUpdateEnabled,
  MAX_API_BYTES,
  MAX_ARCHIVE_BYTES,
  parseStableVersion,
  resolveInstallTarget,
  UPDATE_API_URL,
  UpdateError,
  type UpdateTarget,
  updateTarget,
} from '../../desktop/update'
import { assetUrl, availableUpdate, expectUpdateError, sha256, withTemp } from './update-fixture'

function releaseBody(tag: string, assets: unknown[], extra: Record<string, unknown> = {}) {
  return { tag_name: tag, draft: false, prerelease: false, assets, ...extra }
}

function releaseAsset(version: string, name: string, data: Uint8Array, extra: Record<string, unknown> = {}) {
  return {
    name,
    size: data.byteLength,
    browser_download_url: assetUrl(`v${version}`, name),
    digest: `sha256:${sha256(data)}`,
    ...extra,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

test('version comparison and platform asset selection', () => {
  expect(parseStableVersion('v1.2.3')).toEqual([1, 2, 3])
  expect(parseStableVersion('0.0.0')).toEqual([0, 0, 0])
  for (const invalid of ['v1.2', '1.2.3-beta', 'v01.2.3', 'V1.2.3', ' 1.2.3', '1.2.3.4', 'latest']) {
    expect(parseStableVersion(invalid)).toBeNull()
  }
  expect(isNewerVersion('v0.2.0', '0.1.0')).toBe(true)
  expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true)
  expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false)
  expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false)
  expect(isNewerVersion('0.1.0-beta', '0.1.0')).toBe(false)

  expect(updateTarget('darwin', 'arm64')).toEqual({ platform: 'darwin', arch: 'arm64' })
  expect(updateTarget('darwin', 'x64')).toEqual({ platform: 'darwin', arch: 'x64' })
  expect(updateTarget('win32', 'x64')).toEqual({ platform: 'win32', arch: 'x64' })
  expect(updateTarget('win32', 'arm64')).toBeNull()
  expect(updateTarget('linux', 'x64')).toBeNull()
  expect(assetNameFor({ platform: 'darwin', arch: 'arm64' }, '0.2.0')).toBe('AgentShell-0.2.0-mac-arm64.zip')
  expect(assetNameFor({ platform: 'darwin', arch: 'x64' }, '0.2.0')).toBe('AgentShell-0.2.0-mac-x64.zip')
  expect(assetNameFor({ platform: 'win32', arch: 'x64' }, '0.2.0')).toBe('AgentShell-0.2.0-win32-x64.zip')

  const enabled = { packaged: true, platform: 'darwin', arch: 'arm64', env: {} }
  expect(isUpdateEnabled(enabled)).toBe(true)
  expect(isUpdateEnabled({ ...enabled, packaged: false })).toBe(false)
  expect(isUpdateEnabled({ ...enabled, env: { AGENTSHELL_DISABLE_UPDATES: '1' } })).toBe(false)
  expect(isUpdateEnabled({ ...enabled, env: { NODE_ENV: 'test' } })).toBe(false)
  expect(isUpdateEnabled({ ...enabled, platform: 'linux' })).toBe(false)
  expect(isUpdateEnabled({ ...enabled, platform: 'win32', arch: 'arm64' })).toBe(false)
})

test('update check selects the platform asset and sends anonymous HTTPS', async () => {
  const data = new TextEncoder().encode('archive bytes')
  const arm = assetNameFor({ platform: 'darwin', arch: 'arm64' }, '0.2.0')
  const win = assetNameFor({ platform: 'win32', arch: 'x64' }, '0.2.0')
  let requested: string | undefined
  let init: RequestInit | undefined
  const fetchImpl = async (input: RequestInfo | URL, options?: RequestInit) => {
    requested = String(input)
    init = options
    return jsonResponse(releaseBody('v0.2.0', [releaseAsset('0.2.0', win, data), releaseAsset('0.2.0', arm, data)]))
  }
  const found = await checkForUpdate({
    currentVersion: '0.1.0',
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl,
  })
  expect(found).toEqual({
    version: '0.2.0',
    tag: 'v0.2.0',
    name: arm,
    url: assetUrl('v0.2.0', arm),
    size: data.byteLength,
    sha256: sha256(data),
  })
  expect(requested).toBe(UPDATE_API_URL)
  expect(requested?.startsWith('https://')).toBe(true)
  expect(init?.credentials).toBe('omit')
  expect(init?.redirect).toBe('error')
  expect(JSON.stringify(init?.headers).toLowerCase()).not.toContain('authorization')
  expect(JSON.stringify(init?.headers).toLowerCase()).not.toContain('token')
  expect(JSON.stringify(init?.headers).toLowerCase()).not.toContain('cookie')

  const winFound = await checkForUpdate({
    currentVersion: '0.1.0',
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async () =>
      jsonResponse(
        releaseBody('0.2.0', [releaseAsset('0.2.0', win, data, { browser_download_url: assetUrl('0.2.0', win) })]),
      ),
  })
  expect(winFound?.name).toBe(win)
})

test('update check ignores older, unstable and incomplete releases', async () => {
  const data = new TextEncoder().encode('archive bytes')
  const name = assetNameFor({ platform: 'darwin', arch: 'arm64' }, '0.2.0')
  const cases: unknown[] = [
    releaseBody('v0.1.0', [releaseAsset('0.2.0', name, data)]),
    releaseBody('v0.2.0', [releaseAsset('0.2.0', name, data)], { prerelease: true }),
    releaseBody('v0.2.0', [releaseAsset('0.2.0', name, data)], { draft: true }),
    releaseBody('v0.2.0-beta.1', [releaseAsset('0.2.0', name, data)]),
    releaseBody('release-0.2.0', [releaseAsset('0.2.0', name, data)]),
    releaseBody('v0.2.0', [releaseAsset('0.2.0', 'AgentShell-0.2.0-win32-x64.zip', data)]),
    releaseBody('v0.2.0', []),
  ]
  for (const body of cases) {
    const result = await checkForUpdate({
      currentVersion: '0.1.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: async () => jsonResponse(body),
    })
    expect(result).toBeNull()
  }
})

test('update check rejects malformed responses and unsafe assets', async () => {
  const data = new TextEncoder().encode('archive bytes')
  const name = assetNameFor({ platform: 'darwin', arch: 'arm64' }, '0.2.0')
  const valid = releaseAsset('0.2.0', name, data)
  const check = (fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
    checkForUpdate({ currentVersion: '0.1.0', platform: 'darwin', arch: 'arm64', fetchImpl })

  await expectUpdateError(() => check(async () => jsonResponse({}, 500)), 'http_error')
  await expectUpdateError(() => check(async () => new Response('not json')), 'invalid_response')
  await expectUpdateError(() => check(async () => jsonResponse({ tag_name: 'v0.2.0' })), 'invalid_response')
  await expectUpdateError(() => check(async () => new Response('x'.repeat(MAX_API_BYTES + 1))), 'response_too_large')
  await expectUpdateError(
    () => check(async () => jsonResponse(releaseBody('v0.2.0', [{ ...valid, digest: null }]))),
    'missing_digest',
  )
  await expectUpdateError(
    () => check(async () => jsonResponse(releaseBody('v0.2.0', [{ ...valid, digest: 'sha256:abc' }]))),
    'missing_digest',
  )
  await expectUpdateError(
    () => check(async () => jsonResponse(releaseBody('v0.2.0', [{ ...valid, size: 0 }]))),
    'invalid_asset',
  )
  await expectUpdateError(
    () => check(async () => jsonResponse(releaseBody('v0.2.0', [{ ...valid, size: MAX_ARCHIVE_BYTES + 1 }]))),
    'invalid_asset',
  )
  await expectUpdateError(
    () => check(async () => jsonResponse(releaseBody('v0.2.0', [valid, valid]))),
    'invalid_release',
  )
  const badUrls = [
    `http://github.com/Neonity2020/agentshell/releases/download/v0.2.0/${name}`,
    `https://evil.invalid/Neonity2020/agentshell/releases/download/v0.2.0/${name}`,
    `https://github.com/other/repo/releases/download/v0.2.0/${name}`,
    `https://github.com/Neonity2020/agentshell/releases/download/v0.2.0/${name}?download=1`,
    'https://github.com/Neonity2020/agentshell/releases/download/v0.2.0/other.zip',
    'not a url',
  ]
  for (const url of badUrls) {
    await expectUpdateError(
      () => check(async () => jsonResponse(releaseBody('v0.2.0', [{ ...valid, browser_download_url: url }]))),
      'invalid_url',
    )
  }
})

test('download verifies size and checksum and leaves no partial files', async () =>
  withTemp(async (root) => {
    const data = new TextEncoder().encode('zip bytes here')
    const update = availableUpdate(data)
    const cacheDir = join(root, 'updates')
    const fetchImpl = async () =>
      new Response(data, { status: 200, headers: { 'content-length': String(data.byteLength) } })
    const verified = await downloadUpdate(update, { cacheDir, fetchImpl })
    expect(verified.zipPath).toBe(join(cacheDir, update.name))
    expect(readFileSync(verified.zipPath).equals(Buffer.from(data))).toBe(true)
    expect(readdirSync(cacheDir)).toEqual([update.name])
    if (process.platform !== 'win32') {
      const mode = (await import('node:fs')).statSync(verified.zipPath).mode & 0o777
      expect(mode).toBe(0o600)
    }
  }))

test('download follows only allowed HTTPS redirects', async () =>
  withTemp(async (root) => {
    const data = new TextEncoder().encode('redirected archive')
    const update = availableUpdate(data)
    const cacheDir = join(root, 'updates')
    const calls: string[] = []
    const fetchImpl = async (input: RequestInfo | URL) => {
      calls.push(String(input))
      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://objects.githubusercontent.com/release?sig=abc' },
        })
      }
      return new Response(data, { status: 200 })
    }
    const verified = await downloadUpdate(update, { cacheDir, fetchImpl })
    expect(verified.zipPath).toBe(join(cacheDir, update.name))
    expect(calls).toEqual([update.url, 'https://objects.githubusercontent.com/release?sig=abc'])

    const rejectedTargets = [
      'https://evil.invalid/release.zip',
      'http://objects.githubusercontent.com/release.zip',
      'https://github.com/other/repo/releases/download/v0.2.0/file.zip',
      'https://github.com:444/Neonity2020/agentshell/releases/download/v0.2.0/file.zip',
    ]
    for (const location of rejectedTargets) {
      const badCache = join(root, `bad-${sha256(location).slice(0, 8)}`)
      await expectUpdateError(
        () =>
          downloadUpdate(update, {
            cacheDir: badCache,
            fetchImpl: async () => new Response(null, { status: 302, headers: { location } }),
          }),
        'invalid_redirect',
      )
    }
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: join(root, 'loops'),
          fetchImpl: async () => new Response(null, { status: 302, headers: { location: update.url } }),
        }),
      'too_many_redirects',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: join(root, 'missing'),
          fetchImpl: async () => new Response(null, { status: 302 }),
        }),
      'invalid_redirect',
    )
  }))

test('download rejects bad metadata, truncation, oversized bodies and mid-stream errors', async () =>
  withTemp(async (root) => {
    const data = new TextEncoder().encode('0123456789')
    const update = availableUpdate(data)
    const badCache = join(root, 'updates')

    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: badCache,
          fetchImpl: async () => new Response(data, { status: 404 }),
        }),
      'http_error',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: badCache,
          fetchImpl: async () => new Response(data, { headers: { 'content-length': '999' } }),
        }),
      'size_mismatch',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: badCache,
          fetchImpl: async () => new Response(data.subarray(0, 4)),
        }),
      'size_mismatch',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: badCache,
          fetchImpl: async () => new Response(new Uint8Array(data.byteLength + 1)),
        }),
      'size_mismatch',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(
          { ...update, sha256: '0'.repeat(64) },
          {
            cacheDir: badCache,
            fetchImpl: async () => new Response(data),
          },
        ),
      'checksum_mismatch',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: badCache,
          fetchImpl: async () => {
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(data.subarray(0, 3))
                controller.error(new Error('connection reset'))
              },
            })
            return new Response(stream)
          },
        }),
      'download_failed',
    )
    await expectUpdateError(
      () =>
        downloadUpdate(update, {
          cacheDir: badCache,
          fetchImpl: async () => {
            throw new Error('offline')
          },
        }),
      'network_error',
    )
    await expectUpdateError(
      () => downloadUpdate({ ...update, url: 'http://github.com/file.zip' }, { cacheDir: badCache }),
      'invalid_url',
    )
    expect(existsSync(badCache) ? readdirSync(badCache) : []).toEqual([])
  }))

test('install target resolution validates packaged executables', () => {
  expect(resolveInstallTarget('darwin', '/Applications/AgentShell.app/Contents/MacOS/AgentShell')).toEqual({
    platform: 'darwin',
    target: '/Applications/AgentShell.app',
    parent: '/Applications',
    executable: 'Contents/MacOS/AgentShell',
  })
  expect(() => resolveInstallTarget('darwin', '/Applications/AgentShell.app/Contents/MacOS/Other')).toThrow(UpdateError)
  expect(() => resolveInstallTarget('darwin', '/tmp/AgentShell')).toThrow(UpdateError)
  expect(resolveInstallTarget('win32', 'C:\\Apps\\AgentShell-win32-x64\\AgentShell.exe')).toEqual({
    platform: 'win32',
    target: 'C:\\Apps\\AgentShell-win32-x64',
    parent: 'C:\\Apps',
    executable: 'AgentShell.exe',
  })
  expect(() => resolveInstallTarget('win32', 'C:\\Apps\\AgentShell-win32-x64\\other.exe')).toThrow(UpdateError)
  expect(() => resolveInstallTarget('linux', '/opt/AgentShell/AgentShell')).toThrow(UpdateError)
})

test('install flow later, confirmation, busy protection and permissions', async () =>
  withTemp(async (root) => {
    const target: UpdateTarget = { platform: 'darwin', arch: 'arm64' }
    const name = assetNameFor(target, '0.2.0')
    const update = {
      ...availableUpdate(new TextEncoder().encode('x')),
      name,
      url: assetUrl('v0.2.0', name),
      zipPath: join(root, 'update.zip'),
    }
    const platform = process.platform === 'win32' ? 'win32' : 'darwin'
    const exePath =
      platform === 'win32'
        ? 'C:\\Apps\\AgentShell-win32-x64\\AgentShell.exe'
        : '/Applications/AgentShell.app/Contents/MacOS/AgentShell'
    const base = {
      update,
      platform,
      exePath,
      oldPid: 4242,
      userData: join(root, 'userData'),
    }

    let prepareCalls = 0
    let idleCalls = 0
    const launchCalls: string[][] = []
    const prepare = async () => {
      prepareCalls++
      const stagingRoot = mkdtempSync(join(root, '.agentshell-update-'))
      const staged = join(stagingRoot, platform === 'darwin' ? 'AgentShell.app' : 'AgentShell-win32-x64')
      mkdirSync(staged)
      return { staged, stagingRoot }
    }
    const resultLater = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'later',
      confirmIdle: async () => {
        idleCalls++
        return true
      },
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare,
      writable: () => true,
    })
    expect(resultLater).toBe('later')
    expect([prepareCalls, idleCalls, launchCalls.length]).toEqual([0, 0, 0])

    const notWritable = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'install',
      confirmIdle: async () => true,
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare,
      writable: () => false,
    })
    expect(notWritable).toBe('not_writable')
    expect([prepareCalls, launchCalls.length]).toEqual([0, 0])

    const notWritableDuringPrepare = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'install',
      confirmIdle: async () => true,
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare: async () => {
        throw new UpdateError('not_writable', 'The installation location is not writable.')
      },
      writable: () => true,
    })
    expect(notWritableDuringPrepare).toBe('not_writable')
    expect(launchCalls.length).toBe(0)

    const busyPrepared = await prepare()
    const busy = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'install',
      confirmIdle: async () => false,
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare: async () => busyPrepared,
      writable: () => true,
    })
    expect(busy).toBe('busy')
    expect(launchCalls.length).toBe(0)
    expect(existsSync(busyPrepared.stagingRoot)).toBe(false)

    const throwingIdle = await prepare()
    const unknownIdle = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'install',
      confirmIdle: async () => {
        throw new Error('offline')
      },
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare: async () => throwingIdle,
      writable: () => true,
    })
    expect(unknownIdle).toBe('busy')
    expect(existsSync(throwingIdle.stagingRoot)).toBe(false)

    let writableCalls = 0
    const revokedPrepared = await prepare()
    const writableRevoked = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'install',
      confirmIdle: async () => true,
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare: async () => revokedPrepared,
      writable: () => ++writableCalls === 1,
    })
    expect(writableRevoked).toBe('not_writable')
    expect(existsSync(revokedPrepared.stagingRoot)).toBe(false)
    expect(launchCalls.length).toBe(0)

    const successPrepared = await prepare()
    const backup = join(root, 'backup')
    const launched = await confirmAndInstallUpdate({
      ...base,
      prompt: async () => 'install',
      confirmIdle: async () => true,
      launchInstaller: async (args) => {
        launchCalls.push(args)
      },
      prepare: async () => successPrepared,
      writable: () => true,
      backupPath: () => backup,
    })
    expect(launched).toBe('launched')
    expect(launchCalls.length).toBe(1)
    expect(existsSync(successPrepared.stagingRoot)).toBe(true)
    const parsed = parseInstallerArgs(launchCalls[0] ?? [])
    expect(parsed).toEqual({
      oldPid: 4242,
      target: platform === 'win32' ? 'C:\\Apps\\AgentShell-win32-x64' : '/Applications/AgentShell.app',
      staged: successPrepared.staged,
      stagingRoot: successPrepared.stagingRoot,
      executable: platform === 'win32' ? 'AgentShell.exe' : 'Contents/MacOS/AgentShell',
      backup,
      userData: join(root, 'userData'),
    })
    rmSync(successPrepared.stagingRoot, { recursive: true, force: true })

    const failingPrepared = await prepare()
    await expect(
      confirmAndInstallUpdate({
        ...base,
        prompt: async () => 'install',
        confirmIdle: async () => true,
        launchInstaller: async () => {
          throw new Error('spawn failed')
        },
        prepare: async () => failingPrepared,
        writable: () => true,
      }),
    ).rejects.toThrow('spawn failed')
    expect(existsSync(failingPrepared.stagingRoot)).toBe(false)
  }))
