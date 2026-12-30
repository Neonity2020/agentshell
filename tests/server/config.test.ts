import { describe, expect, test } from 'bun:test'
import pkg from '../../package.json'
import { ConfigError, loadConfig, PROJECT_ROOT } from '../../src/server/config'
import { formatReady, parseReady } from '../../src/server/ready'

describe('loadConfig', () => {
  test('defaults: loopback, any free port, a fresh 256-bit token, dist as the web root', () => {
    const config = loadConfig({ AGENTSHELL_HOME: '/tmp/agentshell-home' }, [])
    expect(config.host).toBe('127.0.0.1')
    expect(config.port).toBe(0)
    expect(config.token).toMatch(/^[0-9a-f]{64}$/)
    expect(config.version).toBe(pkg.version)
    expect(config.staticDir).toBe(`${PROJECT_ROOT}/dist`)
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
    expect(loadConfig({ AGENTSHELL_TOKEN: '0123456789abcdef0123456789' }, []).token).toBe('0123456789abcdef0123456789')
  })

  test('the web root can be replaced or turned off; extra origins are a comma-separated list', () => {
    expect(loadConfig({ AGENTSHELL_STATIC_DIR: '-' }, []).staticDir).toBeNull()
    expect(loadConfig({ AGENTSHELL_STATIC_DIR: '/tmp/web' }, []).staticDir).toBe('/tmp/web')
    expect(loadConfig({ AGENTSHELL_STATIC_DIR: 'build/web' }, []).staticDir).toBe(`${PROJECT_ROOT}/build/web`)
    expect(
      loadConfig({ AGENTSHELL_EXTRA_ORIGINS: 'http://localhost:5173, http://127.0.0.1:5173 ,' }, []).extraOrigins,
    ).toEqual(['http://localhost:5173', 'http://127.0.0.1:5173'])
  })
})

describe('READY line', () => {
  test('is one line of JSON after a fixed prefix, with the token in the URL once', () => {
    const line = formatReady({
      origin: 'http://127.0.0.1:53123',
      token: 'abc',
      port: 53123,
      pid: 1234,
      version: '0.1.0',
    })
    expect(line).toBe(
      'AGENTSHELL_READY {"url":"http://127.0.0.1:53123/?token=abc","port":53123,"pid":1234,"version":"0.1.0"}',
    )
    expect(line.includes('\n')).toBe(false)
  })

  test('brackets an IPv6 loopback host', () => {
    const line = formatReady({ origin: 'http://[::1]:53123', token: 'abc', port: 53123, pid: 1, version: '0.1.0' })
    expect(JSON.parse(line.slice('AGENTSHELL_READY '.length)).url).toBe('http://[::1]:53123/?token=abc')
  })

  test('round-trips through parseReady, with the token reachable from the URL', () => {
    const line = formatReady({
      origin: 'http://127.0.0.1:53123',
      token: 'abc',
      port: 53123,
      pid: 1234,
      version: '0.1.0',
    })
    const ready = parseReady(line)
    expect(ready).toEqual({
      url: 'http://127.0.0.1:53123/?token=abc',
      port: 53123,
      pid: 1234,
      version: '0.1.0',
    })
    expect(new URL(ready?.url ?? '').searchParams.get('token')).toBe('abc')
  })

  test('is told apart from any other line a launcher may read', () => {
    expect(parseReady('[agentshell] listening on http://127.0.0.1:53123')).toBeNull()
    expect(parseReady('AGENTSHELL_READY not json')).toBeNull()
    expect(parseReady('')).toBeNull()
  })
})
