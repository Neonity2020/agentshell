import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { chmod, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ServerConfig } from '../../src/server/config'
import { launchBackground, watchIdle, watchSuperseded } from '../../src/server/daemon'
import { acquireLock, releaseLock } from '../../src/server/fs'
import { parseReady } from '../../src/server/ready'
import { fixture } from '../agent/fixture'

const token = 'a'.repeat(32)
const readyModule = resolve(import.meta.dir, '..', '..', 'src', 'server', 'ready.ts')
const deadPid = await (async () => {
  const probe = Bun.spawn([process.execPath, '-e', 'process.exit(0)'], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  await probe.exited
  return probe.pid
})()

type ChildMode = 'ready' | 'silent' | 'garbage' | 'foreign-pid'

// Stand-ins for `src/server/main.ts --background`; the real entry is exercised in main.test.ts.
// They live in the temporary home because Bun.spawn snapshots the environment at process start, so a mode flag
// cannot travel through process.env.
function childScript(root: string, mode: ChildMode) {
  const path = join(root, `daemon-child-${mode}.ts`)
  const announce = (pid: string) =>
    `process.send?.(formatReady({ origin: 'http://127.0.0.1:43117', token: '${'x'.repeat(16)}', port: 43117, pid: ${pid}, version: '0.1.0' }))`
  const behaviour: Record<ChildMode, string> = {
    ready: announce('process.pid'),
    'foreign-pid': announce('process.pid + 1'),
    garbage: "process.send?.('starting up, please wait')",
    silent: 'process.exit(0)',
  }
  writeFileSync(
    path,
    [
      `import { formatReady } from ${JSON.stringify(readyModule)}`,
      behaviour[mode],
      "process.on('disconnect', () => process.exit(0))",
      'setTimeout(() => process.exit(0), 10_000)',
      '',
    ].join('\n'),
  )
  return path
}

function config(home: string, overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    background: true,
    home,
    host: '127.0.0.1',
    port: 0,
    token,
    version: '9.9.9',
    staticDir: null,
    extraOrigins: [],
    ...overrides,
  }
}

async function writeRecord(home: string, data: string) {
  const path = join(home, 'server.json')
  await writeFile(path, data, { mode: 0o600 })
  await chmod(path, 0o600)
  return path
}

function stop(ready: ReturnType<typeof parseReady>) {
  if (ready && ready.pid !== process.pid) {
    try {
      process.kill(ready.pid)
    } catch {}
  }
}

test('a live server from a private record is reused without spawning a child', async () => {
  using f = fixture()
  const probes: string[] = []
  const live = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      probes.push(`${request.method} ${url.pathname}`)
      return url.pathname === '/api/ping'
        ? Response.json({ ok: true, version: '9.9.9' })
        : new Response('', { status: 404 })
    },
  })
  try {
    const port = live.port
    await writeRecord(f.home, JSON.stringify({ pid: process.pid, port, version: '9.9.9', token, startedAt: 1 }))
    const ready = parseReady(await launchBackground(config(f.home), childScript(f.root, 'ready')))
    // Our own pid proves the record was reused instead of spawning the stand-in child.
    expect(ready?.pid).toBe(process.pid)
    expect(ready?.port).toBe(port)
    expect(ready?.url).toBe(`http://127.0.0.1:${port}/?token=${token}`)
    expect(probes).toEqual(['GET /api/ping'])
  } finally {
    await live.stop(true)
  }
})

test('an unusable record falls through to a fresh background server', async () => {
  using f = fixture()
  await writeFile(join(f.cwd, 'index.html'), '<title>AgentShell</title>')
  let ping = () => Response.json({ ok: true, version: '9.9.9' })
  let page = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
  const live = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      return url.pathname === '/api/ping' ? ping() : page()
    },
  })
  const port = live.port
  const usable = { pid: process.pid, port, version: '9.9.9', token, startedAt: 1 }
  let staticDir: string | null = null
  const cases: { name: string; record: string; staticDir?: string; probe?: () => void }[] = [
    { name: 'another version', record: JSON.stringify({ ...usable, version: '0.0.1' }) },
    { name: 'a dead pid', record: JSON.stringify({ ...usable, pid: deadPid }) },
    { name: 'a short token', record: JSON.stringify({ ...usable, token: 'too-short' }) },
    { name: 'a truncated record', record: '{' },
    {
      name: 'a ping that disagrees',
      record: JSON.stringify(usable),
      probe: () => {
        ping = () => Response.json({ ok: true, version: '9.9.8' })
      },
    },
    {
      name: 'a page that is not HTML',
      record: JSON.stringify(usable),
      staticDir: f.cwd,
      probe: () => {
        ping = () => Response.json({ ok: true, version: '9.9.9' })
        page = () => new Response('not html', { headers: { 'content-type': 'text/plain' } })
      },
    },
  ]
  try {
    for (const item of cases) {
      staticDir = item.staticDir ?? null
      item.probe?.()
      await writeRecord(f.home, item.record)
      const ready = parseReady(await launchBackground(config(f.home, { staticDir }), childScript(f.root, 'ready')))
      expect(ready?.version).toBe('0.1.0')
      expect(ready?.pid).not.toBe(process.pid)
      stop(ready)
    }
  } finally {
    await live.stop(true)
  }
})

test('a child that never announces its own READY line fails the launch', async () => {
  using f = fixture()
  // silent: exits without a line; garbage: not a READY line; foreign-pid: a READY line for another process.
  for (const mode of ['silent', 'garbage', 'foreign-pid'] as const) {
    await expect(launchBackground(config(f.home), childScript(f.root, mode))).rejects.toThrow(
      'Background server did not become ready.',
    )
  }
  const ready = parseReady(await launchBackground(config(f.home), childScript(f.root, 'ready')))
  expect(ready?.version).toBe('0.1.0')
  expect(ready?.port).toBe(43117)
  stop(ready)
})

test('a busy startup lock makes the second launcher wait for its holder', async () => {
  using f = fixture()
  const path = join(f.home, 'startup.lock')
  const held = acquireLock(path)
  const pending = launchBackground(config(f.home), childScript(f.root, 'ready'))
  try {
    await Bun.sleep(120)
    releaseLock(path, held)
    const ready = parseReady(await pending)
    expect(ready?.pid).not.toBe(process.pid)
    stop(ready)
  } finally {
    releaseLock(path, held)
  }
})

test('idle shutdown waits out the timeout, resets on activity and restarts on resume', async () => {
  let clock = 0
  let active = true
  let shutdowns = 0
  const resume = watchIdle(
    () => active,
    () => shutdowns++,
    10,
    () => clock,
  )
  await Bun.sleep(40)
  expect(shutdowns).toBe(0)

  active = false
  clock = 100
  await Bun.sleep(40)
  expect(shutdowns).toBe(0)

  clock = 105
  await Bun.sleep(40)
  expect(shutdowns).toBe(0)

  // Without the reset the window would already have elapsed.
  resume()
  clock = 110
  await Bun.sleep(40)
  expect(shutdowns).toBe(0)

  clock = 120
  await Bun.sleep(40)
  expect(shutdowns).toBe(1)

  clock = 10_000
  await Bun.sleep(40)
  expect(shutdowns).toBe(1)
})

test('a superseded version retires only once idle and only when the new record really serves', async () => {
  using f = fixture()
  let version = '0.0.1'
  const live = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => Response.json({ ok: true, version }),
  })
  const record = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({ pid: process.pid, port: live.port, version: '0.0.1', token, startedAt: 1, ...overrides })
  const waitFor = async (predicate: () => boolean) => {
    for (let i = 0; i < 100 && !predicate(); i++) await Bun.sleep(10)
  }
  try {
    // Same version (the API-only twin) and our own record never trigger retirement.
    await writeRecord(f.home, record({ version: '9.9.9' }))
    let shutdowns = 0
    const sameVersion = watchSuperseded(
      f.home,
      '9.9.9',
      deadPid,
      () => false,
      () => shutdowns++,
      10,
    )
    const ownRecord = watchSuperseded(
      f.home,
      '9.9.9',
      process.pid,
      () => false,
      () => shutdowns++,
      10,
    )
    await Bun.sleep(60)
    expect(shutdowns).toBe(0)
    sameVersion()
    ownRecord()

    // A ping that disagrees with the record does not prove another server took over.
    await writeRecord(f.home, record())
    version = '0.0.2'
    const disagreeing = watchSuperseded(
      f.home,
      '9.9.9',
      deadPid,
      () => false,
      () => shutdowns++,
      10,
    )
    await Bun.sleep(60)
    expect(shutdowns).toBe(0)
    disagreeing()

    // A running turn delays retirement until it finishes.
    version = '0.0.1'
    let active = true
    const retiring = watchSuperseded(
      f.home,
      '9.9.9',
      deadPid,
      () => active,
      () => shutdowns++,
      10,
    )
    await Bun.sleep(60)
    expect(shutdowns).toBe(0)
    active = false
    await waitFor(() => shutdowns === 1)
    expect(shutdowns).toBe(1)
    retiring()
    await Bun.sleep(40)
    expect(shutdowns).toBe(1)
  } finally {
    await live.stop(true)
  }
})
