import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../../package.json'
import { PROJECT_ROOT } from '../../src/server/config'
import { parseReady } from '../../src/server/ready'
import { fixture } from '../agent/fixture'

async function firstLine(stream: ReadableStream<Uint8Array>, timeoutMs: number): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const read = async () => {
    let text = ''
    while (!text.includes('\n')) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    return text.split('\n')[0] ?? ''
  }
  const deadline = async () => {
    await Bun.sleep(timeoutMs)
    throw new Error(`the server printed no READY line within ${timeoutMs}ms`)
  }
  return Promise.race([read(), deadline()])
}

// The contract every launcher relies on (Spec §4.2): one READY line on stdout, server.json under the home,
// and a server that answers on the published port. stderr is inherited so a startup error shows in the test output.
test('the server announces itself and writes server.json', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agentshell-home-'))
  const token = crypto.randomUUID()
  const proc = Bun.spawn(['bun', 'run', 'src/server/main.ts'], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      AGENTSHELL_HOME: home,
      AGENTSHELL_PORT: '0',
      AGENTSHELL_TOKEN: token,
      AGENTSHELL_STATIC_DIR: '-',
    },
    stdout: 'pipe',
    stderr: 'inherit',
  })
  try {
    const ready = parseReady(await firstLine(proc.stdout, 20_000))
    if (!ready) throw new Error('Invalid READY line.')
    expect(ready.pid).toBe(proc.pid)
    expect(ready.version).toBe(pkg.version)
    expect(ready.url === `http://127.0.0.1:${ready.port}/?token=${token}`).toBe(true)

    const statePath = join(home, 'server.json')
    const { token: stored, ...metadata } = JSON.parse(await readFile(statePath, 'utf8'))
    expect(stored === token).toBe(true)
    expect(metadata).toMatchObject({ port: ready.port, pid: proc.pid, version: pkg.version })
    if (process.platform !== 'win32') {
      expect((await stat(statePath)).mode & 0o777).toBe(0o600)
      expect((await stat(home)).mode & 0o777).toBe(0o700)
    }

    const ping = await fetch(`http://127.0.0.1:${ready.port}/api/ping`)
    expect(await ping.json()).toEqual({ ok: true, version: pkg.version })
    expect((await fetch(`http://127.0.0.1:${ready.port}/api/sessions`)).status).toBe(401)
  } finally {
    proc.kill('SIGTERM')
    await proc.exited
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)

function background(home: string, port = 0, staticDir = '-') {
  return Bun.spawn([process.execPath, 'src/server/main.ts', '--background', '--port', String(port)], {
    cwd: PROJECT_ROOT,
    env: { PATH: process.env.PATH, AGENTSHELL_HOME: home, AGENTSHELL_STATIC_DIR: staticDir },
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

test('concurrent background launchers return the same detached server and recover a stale record', async () => {
  using f = fixture()
  const record = join(f.home, 'server.json')
  const lock = join(f.home, 'startup.lock')
  await writeFile(record, '{', { mode: 0o600 })
  const servers = new Set<number>()
  async function launch() {
    const proc = background(f.home)
    const stdout = await new Response(proc.stdout).text()
    const ready = parseReady(stdout.trim())
    if (!ready) throw new Error('Missing READY line.')
    servers.add(ready.pid)
    expect(await proc.exited).toBe(0)
    expect(stdout.trim().split('\n').length).toBe(1)
    expect((await new Response(proc.stderr).text()).length).toBe(0)
    expect(ready.pid).not.toBe(proc.pid)
    return ready
  }
  try {
    const [first, second] = await Promise.all([launch(), launch()])
    expect(first.pid).toBe(second.pid)
    expect(first.url === second.url).toBe(true)
    expect(existsSync(lock)).toBe(false)
    const { origin, searchParams } = new URL(first.url)
    const headers = { authorization: `Bearer ${searchParams.get('token')}`, 'content-type': 'application/json' }
    const created = await fetch(`${origin}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cwd: f.cwd }),
    })
    expect(created.status).toBe(201)
    const { session } = JSON.parse(await created.text())
    const sessionLock = join(f.home, 'sessions', session.id, '.state', 'server.lock')
    expect(existsSync(sessionLock)).toBe(true)
    process.kill(first.pid, 'SIGTERM')
    servers.delete(first.pid)
    if (process.platform !== 'win32') {
      for (let i = 0; i < 100 && existsSync(sessionLock); i++) await Bun.sleep(20)
      expect(existsSync(sessionLock)).toBe(false)
    }
    const restarted = await launch()
    expect(restarted.pid).not.toBe(first.pid)
    expect(restarted.url !== first.url).toBe(true)
    if (process.platform !== 'win32') expect((await stat(record)).mode & 0o777).toBe(0o600)
  } finally {
    for (const pid of servers) process.kill(pid, 'SIGTERM')
  }
}, 30_000)

test('a desktop launch skips an API-only server and then reuses the server with the UI', async () => {
  using f = fixture()
  await writeFile(join(f.cwd, 'index.html'), '<title>AgentShell</title>')
  const servers = new Set<number>()
  async function launch(staticDir?: string) {
    const proc = background(f.home, 0, staticDir)
    const ready = parseReady((await new Response(proc.stdout).text()).trim())
    if (!ready) throw new Error('Missing READY line.')
    servers.add(ready.pid)
    return { pid: ready.pid, origin: new URL(ready.url).origin }
  }
  try {
    const api = await launch()
    const web = await launch(f.cwd)
    expect(web.pid).not.toBe(api.pid)
    expect((await fetch(`${api.origin}/api/ping`)).status).toBe(200)
    expect(await (await fetch(web.origin)).text()).toBe('<title>AgentShell</title>')
    expect(await launch(f.cwd)).toEqual(web)
  } finally {
    for (const pid of servers) process.kill(pid, 'SIGTERM')
  }
}, 30_000)

test('an older background server retires and releases its session locks when a newer version takes over', async () => {
  using f = fixture()
  const servers = new Set<number>()
  let newer: ReturnType<typeof Bun.serve> | undefined
  try {
    const launcher = background(f.home)
    const ready = parseReady((await new Response(launcher.stdout).text()).trim())
    if (!ready) throw new Error('Missing READY line.')
    servers.add(ready.pid)
    expect(await launcher.exited).toBe(0)
    const { origin, searchParams } = new URL(ready.url)
    const headers = { authorization: `Bearer ${searchParams.get('token')}`, 'content-type': 'application/json' }
    const created = await fetch(`${origin}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cwd: f.cwd }),
    })
    expect(created.status).toBe(201)
    const { session } = JSON.parse(await created.text())
    const sessionLock = join(f.home, 'sessions', session.id, '.state', 'server.lock')

    // No upgrade has ever shipped 999.0.0; the old server only trusts the published record after a matching ping.
    newer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === '/api/ping'
          ? Response.json({ ok: true, version: '999.0.0' })
          : new Response('', { status: 404 }),
    })
    const record = join(f.home, 'server.json')
    await writeFile(
      record,
      JSON.stringify({ pid: process.pid, port: newer.port, version: '999.0.0', token: 'b'.repeat(32), startedAt: 1 }),
      { mode: 0o600 },
    )
    await chmod(record, 0o600)

    const alive = () => {
      try {
        process.kill(ready.pid, 0)
        return true
      } catch {
        return false
      }
    }
    for (let i = 0; i < 200 && alive(); i++) await Bun.sleep(25)
    expect(alive()).toBe(false)
    servers.delete(ready.pid)
    if (process.platform !== 'win32') expect(existsSync(sessionLock)).toBe(false)
  } finally {
    await newer?.stop(true)
    for (const pid of servers) process.kill(pid, 'SIGTERM')
  }
}, 30_000)

test('failed background bind exits without a READY line or startup lock', async () => {
  using f = fixture()
  const busy = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  try {
    const proc = background(f.home, busy.port)
    expect(await proc.exited).toBe(1)
    expect((await new Response(proc.stdout).text()).length).toBe(0)
    expect(await new Response(proc.stderr).text()).toContain('Could not start')
    expect(existsSync(join(f.home, 'startup.lock'))).toBe(false)
    expect(existsSync(join(f.home, 'server.json'))).toBe(false)
  } finally {
    await busy.stop(true)
  }
}, 30_000)

test('reuse requires a private record and direct, credential-free probes for the same version', async () => {
  using f = fixture()
  const path = join(f.home, 'server.json')
  const probes: string[] = []
  let sentAuth = false
  let redirectPath = '/api/ping'
  const live = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      probes.push(`${req.method} ${url.pathname}`)
      sentAuth ||= req.headers.has('authorization') || !!url.search
      return url.pathname === redirectPath
        ? Response.redirect(new URL('/other', url))
        : Response.json({ ok: true, version: pkg.version })
    },
  })
  try {
    const record = { pid: process.pid, port: live.port, token: crypto.randomUUID(), startedAt: Date.now() }
    // Windows has no POSIX mode bits, so a regular server.json is private regardless of chmod.
    const cases =
      process.platform === 'win32'
        ? [
            { version: 'old', mode: 0o600 },
            { version: pkg.version, mode: 0o600 },
          ]
        : [
            { version: pkg.version, mode: 0o644 },
            { version: 'old', mode: 0o600 },
            { version: pkg.version, mode: 0o600 },
          ]
    for (const { version, mode } of cases) {
      const data = JSON.stringify({ ...record, version })
      await writeFile(path, data, { mode: 0o600 })
      await chmod(path, mode)
      const proc = background(f.home, live.port)
      expect(await proc.exited).toBe(1)
      expect((await new Response(proc.stdout).text()).length).toBe(0)
      expect((await readFile(path, 'utf8')) === data).toBe(true)
    }
    expect(probes).toEqual(['GET /api/ping'])
    await writeFile(join(f.cwd, 'index.html'), '<title>AgentShell</title>')
    for (redirectPath of ['/', '']) {
      probes.length = 0
      const proc = background(f.home, live.port, f.cwd)
      expect(await proc.exited).toBe(1)
      expect((await new Response(proc.stdout).text()).length).toBe(0)
      expect(probes).toEqual(['GET /api/ping', 'HEAD /'])
    }
    expect(sentAuth).toBe(false)
  } finally {
    await live.stop(true)
  }
}, 30_000)
