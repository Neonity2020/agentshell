import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../../package.json'
import {
  agentSettings,
  ConfigError,
  contextWindowFor,
  loadConfig,
  PROJECT_ROOT,
  readAgentConfig,
} from '../../src/server/config'
import { formatReady, parseReady } from '../../src/server/ready'

describe('loadConfig', () => {
  test('defaults: loopback, any free port, a fresh 256-bit token, dist as the web root', () => {
    const config = loadConfig({ AGENTSHELL_HOME: '/tmp/agentshell-home' }, [])
    expect(config.host).toBe('127.0.0.1')
    expect(config.port).toBe(0)
    expect(config.background).toBe(false)
    expect(loadConfig({}, ['--background', '--port', '0']).background).toBe(true)
    expect(/^[0-9a-f]{64}$/.test(config.token)).toBe(true)
    expect(config.version).toBe(pkg.version)
    expect(config.staticDir).toBe(join(PROJECT_ROOT, 'dist'))
    expect(config.extraOrigins).toEqual([])
  })

  test('--port beats AGENTSHELL_PORT; a bad port is refused', () => {
    expect(loadConfig({ AGENTSHELL_PORT: '1111' }, ['--port', '2222']).port).toBe(2222)
    expect(loadConfig({ AGENTSHELL_PORT: '1111' }, []).port).toBe(1111)
    expect(() => loadConfig({}, ['--port', 'nope'])).toThrow(ConfigError)
    expect(() => loadConfig({}, ['--port', '70000'])).toThrow(ConfigError)
    expect(() => loadConfig({}, ['--port'])).toThrow(ConfigError)
    expect(() => loadConfig({ AGENTSHELL_PORT: '-1' }, [])).toThrow(ConfigError)
  })

  test('a non-loopback host is refused: the token model is only safe there', () => {
    expect(() => loadConfig({ AGENTSHELL_HOST: '0.0.0.0' }, [])).toThrow(ConfigError)
    expect(loadConfig({ AGENTSHELL_HOST: 'localhost' }, []).host).toBe('localhost')
    expect(loadConfig({ AGENTSHELL_HOST: '::1' }, []).host).toBe('::1')
  })

  test('a token from the environment must not be trivially guessable', () => {
    expect(() => loadConfig({ AGENTSHELL_TOKEN: 'short' }, [])).toThrow(ConfigError)
    const token = crypto.randomUUID()
    expect(loadConfig({ AGENTSHELL_TOKEN: token }, []).token === token).toBe(true)
  })

  test('the web root can be replaced or turned off; extra origins are a comma-separated list', () => {
    expect(loadConfig({ AGENTSHELL_STATIC_DIR: '-' }, []).staticDir).toBeNull()
    expect(loadConfig({ AGENTSHELL_STATIC_DIR: '/tmp/web' }, []).staticDir).toBe('/tmp/web')
    expect(loadConfig({ AGENTSHELL_STATIC_DIR: 'build/web' }, []).staticDir).toBe(join(PROJECT_ROOT, 'build/web'))
    expect(
      loadConfig({ AGENTSHELL_EXTRA_ORIGINS: 'http://localhost:5173, http://127.0.0.1:5173 ,' }, []).extraOrigins,
    ).toEqual(['http://localhost:5173', 'http://127.0.0.1:5173'])
  })
})

test('agent defaults use DeepSeek Flash with a 1M window without polluting providers', () => {
  const config = agentSettings('/tmp/agentshell-missing-home')
  expect(config.defaultModel).toEqual({ provider: 'deepseek', id: 'deepseek-flash' })
  expect(config.providers).toEqual({})
  expect(config.models).toContainEqual({ provider: 'deepseek', id: 'deepseek-flash', contextWindow: 1_000_000 })
  expect(contextWindowFor(config, config.defaultModel)).toBe(1_000_000)
  expect(config.maxCostUsd).toBeUndefined()
})

test('maxCostUsd comes from config.json and must be a positive finite number', () => {
  const home = mkdtempSync(join(tmpdir(), 'agentshell-config-'))
  const write = (value: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify({ maxCostUsd: value }))
  try {
    write(1.5)
    expect(agentSettings(home).maxCostUsd).toBe(1.5)
    for (const bad of [0, -1, '2', null, true, Number.POSITIVE_INFINITY]) {
      write(bad)
      expect(() => readAgentConfig(home)).toThrow(ConfigError)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('runLimits is a strict object of bounded positive integers or null opt-outs', () => {
  const home = mkdtempSync(join(tmpdir(), 'agentshell-limits-'))
  const write = (runLimits: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify({ runLimits }))
  try {
    const valid = { maxDurationSec: 120, maxFailures: null, maxRepeatedToolCalls: 3 }
    write(valid)
    expect(agentSettings(home).runLimits).toEqual(valid)
    for (const bad of [
      null,
      [],
      { typo: 1 },
      { maxDurationSec: 86401 },
      { maxDurationSec: 0.5 },
      { maxFailures: 0 },
      { maxFailures: '5' },
      { maxFailures: 10001 },
      { maxRepeatedToolCalls: -1 },
      { maxRepeatedToolCalls: 1001 },
    ]) {
      write(bad)
      expect(() => readAgentConfig(home)).toThrow(ConfigError)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

describe('READY line', () => {
  const token = crypto.randomUUID()
  const info = { origin: 'http://127.0.0.1:53123', token, port: 53123, pid: 1234, version: pkg.version }
  test('is one line of JSON after a fixed prefix, with the token in the URL once', () => {
    const line = formatReady(info)
    const expected = { url: `${info.origin}/?token=${token}`, port: 53123, pid: 1234, version: pkg.version }
    expect(line === `AGENTSHELL_READY ${JSON.stringify(expected)}`).toBe(true)
    expect(line.includes('\n')).toBe(false)
  })

  test('brackets an IPv6 loopback host', () => {
    const line = formatReady({ ...info, origin: 'http://[::1]:53123' })
    expect(parseReady(line)?.url === `http://[::1]:53123/?token=${token}`).toBe(true)
  })

  test('round-trips through parseReady, with the token reachable from the URL', () => {
    const ready = parseReady(formatReady(info))
    if (!ready) throw new Error('Invalid READY line.')
    const { url, ...metadata } = ready
    expect(metadata).toEqual({ port: 53123, pid: 1234, version: pkg.version })
    expect(new URL(url).searchParams.get('token') === token).toBe(true)
  })

  test('is told apart from any other line a launcher may read', () => {
    expect(parseReady('[agentshell] listening on http://127.0.0.1:53123')).toBeNull()
    expect(parseReady('AGENTSHELL_READY not json')).toBeNull()
    expect(parseReady('AGENTSHELL_READY {}')).toBeNull()
    expect(parseReady(formatReady({ ...info, token: 'short' }))).toBeNull()
    expect(parseReady('')).toBeNull()
  })

  test('launchers reject a remote origin or inconsistent port and preserve escaped token characters', () => {
    const token = `${crypto.randomUUID()}+&=%`
    const line = formatReady({ origin: 'http://127.0.0.1:53123', token, port: 53123, pid: 1, version: pkg.version })
    expect(new URL(parseReady(line)?.url ?? '').searchParams.get('token') === token).toBe(true)
    expect(parseReady(line.replace('127.0.0.1', 'example.org')) === null).toBe(true)
    expect(parseReady(line.replace(':53123/', ':53124/')) === null).toBe(true)
  })
})
