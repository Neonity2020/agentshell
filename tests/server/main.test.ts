import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../../package.json'
import { PROJECT_ROOT } from '../../src/server/config'
import { READY_PREFIX } from '../../src/server/ready'

interface Ready {
  url: string
  port: number
  pid: number
  version: string
}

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
  const token = 'integration-token-0123456789abcdef'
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
    const line = await firstLine(proc.stdout, 20_000)
    expect(line.startsWith(READY_PREFIX)).toBe(true)
    const ready = JSON.parse(line.slice(READY_PREFIX.length)) as Ready
    expect(ready.pid).toBe(proc.pid)
    expect(ready.version).toBe(pkg.version)
    expect(ready.url).toBe(`http://127.0.0.1:${ready.port}/?token=${token}`)

    const statePath = join(home, 'server.json')
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({
      port: ready.port,
      token,
      pid: proc.pid,
      version: pkg.version,
    })
    expect((await stat(statePath)).mode & 0o777).toBe(0o600)
    expect((await stat(home)).mode & 0o777).toBe(0o700)

    const ping = await fetch(`http://127.0.0.1:${ready.port}/api/ping`)
    expect(await ping.json()).toEqual({ ok: true, version: pkg.version })
    expect((await fetch(`http://127.0.0.1:${ready.port}/api/sessions`)).status).toBe(401)
  } finally {
    proc.kill('SIGTERM')
    await proc.exited
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
