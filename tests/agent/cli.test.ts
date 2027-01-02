import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hub } from '../../src/server/hub'
import { SettingsStore } from '../../src/server/settings'
import { emptyPersona, transcriptSchema } from '../../src/shared/protocol'
import { fixture } from './fixture'

const driver = `
  import {runCli} from './src/cli'
  import {scriptedProvider} from './tests/fake-provider'
  const provider=scriptedProvider(JSON.parse(process.env.SCRIPT))
  process.exitCode=await runCli(process.argv.slice(1),provider)
`
function cli(f: ReturnType<typeof fixture>, args: string[], steps: unknown[], stdin = '', approval = 'ask') {
  const proc = Bun.spawn([process.execPath, '-e', driver, '--', '--cwd', f.cwd, ...args], {
    cwd: join(import.meta.dir, '../..'),
    stdin: Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, AGENTSHELL_HOME: f.home, AGENTSHELL_APPROVAL: approval, SCRIPT: JSON.stringify(steps) },
  })
  return Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
}

function sessionDir(home: string) {
  const parent = join(home, 'sessions')
  const ids = readdirSync(parent).filter((id) => /^\d{8}-\d{6}-[a-f0-9]{6}$/.test(id))
  expect(ids).toHaveLength(1)
  return join(parent, ids[0] ?? '')
}

const write = { name: 'write', input: { path: 'result', content: 'written' } }
test('CLI without --cwd uses the default or named bot, never the launch directory', async () => {
  for (const args of [[], ['--bot', '助手']]) {
    using f = fixture()
    const bot = args[1] ?? 'Default'
    const script = JSON.stringify([{ toolCalls: [write] }, { text: 'done' }])
    const proc = Bun.spawn([process.execPath, '-e', driver, '--', ...args, '-p', 'write a file'], {
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, AGENTSHELL_HOME: f.home, AGENTSHELL_APPROVAL: 'auto', SCRIPT: script },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const cwd = join(f.home, 'bots', bot)
    expect(await proc.exited).toBe(0)
    expect(await new Response(proc.stdout).text()).toBe('done\n')
    expect(await new Response(proc.stderr).text()).toContain(cwd)
    expect(readFileSync(join(cwd, 'result'), 'utf8')).toBe('written')
    expect(JSON.parse(readFileSync(join(sessionDir(f.home), 'session.json'), 'utf8'))).toMatchObject({ bot, cwd })
  }
}, 30_000)

test('CLI uses the named bot persona without printing its instructions', async () => {
  using f = fixture()
  const role = 'Careful translator'
  await new SettingsStore(f.home).setPersona('译者', { ...emptyPersona, role })
  const check = `${driver}
    if (!provider.requests[0]?.system.includes(process.env.ROLE)) process.exitCode = 2
  `
  const proc = Bun.spawn([process.execPath, '-e', check, '--', '--bot', '译者', '-p', 'hello'], {
    cwd: join(import.meta.dir, '../..'),
    env: { ...process.env, AGENTSHELL_HOME: f.home, SCRIPT: JSON.stringify([{ text: '你好' }]), ROLE: role },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(await proc.exited).toBe(0)
  expect(await new Response(proc.stdout).text()).toBe('你好\n')
  expect(await new Response(proc.stderr).text()).not.toContain(role)
}, 30_000)

test('CLI resolves Anthropic service roots with and without /v1 using an offline transport', async () => {
  using f = fixture()
  const preload = join(f.root, 'transport.js')
  writeFileSync(
    preload,
    `
    delete process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_AUTH_TOKEN = crypto.randomUUID()
    globalThis.fetch = async (url, init) => {
      const bearer = new Headers(init.headers).get('authorization')
      if (bearer !== 'Bearer ' + process.env.ANTHROPIC_AUTH_TOKEN) throw new Error('Missing authorization')
      if (String(url) !== 'https://example.invalid/service/v1/messages') throw new Error('Unexpected URL')
      return new Response('{}', {status: 403})
    }
  `,
  )
  for (const suffix of ['/', '/v1/']) {
    const proc = Bun.spawn(
      [
        process.execPath,
        'run',
        '--preload',
        preload,
        'src/cli.ts',
        '-p',
        'test',
        '--cwd',
        f.cwd,
        '--model',
        'anthropic/claude-sonnet-4-6',
      ],
      {
        cwd: join(import.meta.dir, '../..'),
        env: {
          ...process.env,
          AGENTSHELL_HOME: f.home,
          ANTHROPIC_BASE_URL: `https://example.invalid/service${suffix}`,
        },
        stderr: 'pipe',
        stdin: 'ignore',
      },
    )
    expect(await new Response(proc.stderr).text()).toContain('HTTP 403')
    expect(await proc.exited).toBe(1)
  }
}, 30_000)

test('CLI defaults to deepseek/deepseek-flash over Anthropic Messages and redacts DEEPSEEK_API_KEY', async () => {
  using f = fixture()
  const secret = crypto.randomUUID()
  const preload = join(f.root, 'deepseek-transport.js')
  writeFileSync(
    preload,
    `
    globalThis.fetch = async (url, init) => {
      if (String(url) !== 'https://api.deepseek.com/anthropic/v1/messages') throw new Error('Unexpected URL: ' + url)
      if (new Headers(init.headers).get('x-api-key') !== process.env.DEEPSEEK_API_KEY) throw new Error('Missing key')
      const body = JSON.parse(String(init.body))
      if (body.model !== 'deepseek-flash') throw new Error('Unexpected model: ' + body.model)
      const events = [
        { type: 'message_start', message: { id: 'm1', role: 'assistant', type: 'message', content: [], model: 'deepseek-flash', usage: { input_tokens: 3, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok ' + process.env.DEEPSEEK_API_KEY } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
        { type: 'message_stop' },
      ]
      return new Response(events.map((e) => 'event: ' + e.type + '\\ndata: ' + JSON.stringify(e) + '\\n\\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
  `,
  )
  const proc = Bun.spawn([process.execPath, 'run', '--preload', preload, 'src/cli.ts', '-p', 'hi', '--cwd', f.cwd], {
    cwd: join(import.meta.dir, '../..'),
    env: { ...process.env, AGENTSHELL_HOME: f.home, DEEPSEEK_API_KEY: secret },
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
  })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  expect(await proc.exited).toBe(0)
  expect(out).toBe('ok [redacted]\n')
  expect(err).toContain('[model] deepseek/deepseek-flash')
  const journal = readFileSync(join(sessionDir(f.home), 'journal.jsonl'), 'utf8')
  for (const text of [out, err, journal]) expect(text.includes(secret)).toBe(false)
}, 30_000)

test('headless CLI prints only final answer to stdout and journals complete facts without provider metadata', async () => {
  using f = fixture()
  const [code, out, err] = await cli(
    f,
    ['-p', 'please', '--model', 'fake/custom'],
    [
      { text: 'working', reasoning: 'think', providerData: { demo: { nested: 'opaque' } }, toolCalls: [write] },
      { text: 'Done.' },
    ],
    '',
    'auto',
  )
  expect(code).toBe(0)
  expect(out).toBe('Done.\n')
  expect(err).toContain('[model] fake/custom')
  expect(err).toContain('[ok] write')
  expect(readFileSync(join(f.cwd, 'result'), 'utf8')).toBe('written')
  const dir = sessionDir(f.home)
  expect(existsSync(join(sessionDir(f.home), '.state', 'server.lock'))).toBe(false)
  const transcript = transcriptSchema.parse(JSON.parse(readFileSync(join(dir, 'transcript.json'), 'utf8')))
  expect(transcript).toHaveLength(4)
  expect(transcript[1]?.parts[0]).toMatchObject({ providerData: { demo: { nested: 'opaque' } } })
  const journal = readFileSync(join(dir, 'journal.jsonl'), 'utf8')
  expect(journal).not.toContain('opaque')
  expect(journal).not.toContain('<context>')
  expect(
    journal
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).kind),
  ).toEqual([
    'user',
    'model_call',
    'reasoning',
    'assistant',
    'tool_call',
    'tool_result',
    'model_call',
    'assistant',
    'changes',
    'turn_end',
  ])
  expect(JSON.parse(readFileSync(join(dir, '.state', 'meta.json'), 'utf8'))).toMatchObject({ turn: 1, status: 'done' })
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const [session] = hub.list({ limit: 1, archived: '0' })
    if (!session) throw new Error('Missing CLI session.')
    const { projects } = hub.catalog({ limit: 0, archived: '0' })
    expect(projects).toHaveLength(1)
    expect(projects[0]).toMatchObject({ id: session.projectId, cwd: f.cwd })
    const opened = hub.open(session.id)
    expect(opened.state).toMatchObject({ turn: 1, undoAvailable: true, model: { provider: 'fake', id: 'custom' } })
    expect(opened.history.at(-1)).toMatchObject({ type: 'turn_end', status: 'done' })
    expect(JSON.stringify(opened.history)).not.toContain('opaque')
  } finally {
    await hub.close()
  }
}, 30_000)

test('noninteractive approval defaults to denial, even if stdin contains yes', async () => {
  using f = fixture()
  const [code, out, err] = await cli(f, ['-p', 'task'], [{ toolCalls: [write] }, { text: 'denied' }], 'yes\n')
  expect(code).toBe(0)
  expect(out).toBe('denied\n')
  expect(err).toContain('[denied]')
  expect(existsSync(join(f.cwd, 'result'))).toBe(false)
}, 30_000)

test('the final CLI reply and journal redact credentials from every configured provider and URL tickets', async () => {
  using f = fixture()
  const name = 'AGENTSHELL_CLI_TEST_CREDENTIAL'
  const original = process.env[name]
  const value = crypto.randomUUID()
  const ticket = crypto.randomUUID()
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ providers: { other: { apiKeyEnv: name } } }))
  try {
    process.env[name] = value
    const text = `result ${value} /file?ticket=${ticket}&page=2`
    const [code, out, err] = await cli(f, ['-p', 'task'], [{ text }])
    expect(code).toBe(0)
    const journal = readFileSync(join(sessionDir(f.home), 'journal.jsonl'), 'utf8')
    for (const output of [out, err, journal]) expect(output.includes(value) || output.includes(ticket)).toBe(false)
    expect(out).toBe('result [redacted] /file?ticket=[redacted]&page=2\n')
  } finally {
    if (original === undefined) delete process.env[name]
    else process.env[name] = original
  }
}, 30_000)

test('REPL reuses its session and read registry across two turns', async () => {
  using f = fixture()
  writeFileSync(join(f.cwd, 'result'), 'old')
  const [code, out] = await cli(
    f,
    [],
    [
      { toolCalls: [{ name: 'read', input: { path: 'result' } }] },
      { text: 'read' },
      { toolCalls: [write] },
      { text: 'updated' },
    ],
    'first\nsecond\n',
    'auto',
  )
  expect(code).toBe(0)
  expect(out).toBe('read\nupdated\n')
  expect(readFileSync(join(f.cwd, 'result'), 'utf8')).toBe('written')
  const dir = sessionDir(f.home)
  expect(JSON.parse(readFileSync(join(dir, '.state', 'meta.json'), 'utf8')).turn).toBe(2)
  expect(transcriptSchema.parse(JSON.parse(readFileSync(join(dir, 'transcript.json'), 'utf8')))).toHaveLength(8)
}, 30_000)

test('CLI applies config runLimits and exits 1 with a paired transcript at a governed stop', async () => {
  using f = fixture()
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ runLimits: { maxRepeatedToolCalls: 1 } }))
  const call = { name: 'glob', input: { pattern: '*.txt' } }
  const [code, out, err] = await cli(f, ['-p', 'task'], [{ toolCalls: [call, call, write] }], '', 'auto')
  expect(code).toBe(1)
  expect(out).toBe('')
  expect(err).toContain('maxRepeatedToolCalls=1')
  expect(existsSync(join(f.cwd, 'result'))).toBe(false)
  const dir = sessionDir(f.home)
  const transcript = transcriptSchema.parse(JSON.parse(readFileSync(join(dir, 'transcript.json'), 'utf8')))
  expect(transcript.at(-1)?.parts).toMatchObject([
    { status: 'ok' },
    { status: 'interrupted' },
    { status: 'interrupted' },
  ])
}, 30_000)

test('bad CLI settings and model errors exit 1 without stdout', async () => {
  using f = fixture()
  expect((await cli(f, ['-p', 'hi', '--model', 'oops'], []))[0]).toBe(1)
  const [code, out, err] = await cli(f, ['-p', 'hi'], [])
  expect(code).toBe(1)
  expect(out).toBe('')
  expect(err).toContain('[error]')
  writeFileSync(join(f.home, 'config.json'), '{"approvalMode":"sometimes"}')
  expect((await cli(f, ['-p', 'hi'], [{ text: 'no' }]))[0]).toBe(1)
}, 30_000)

// Windows has no SIGINT delivery for child processes; interactive Ctrl+C is covered manually, while loop/controller
// tests cover the interrupt path itself.
if (process.platform !== 'win32')
  test('SIGINT exits 130 and leaves a paired transcript during a running tool', async () => {
    using f = fixture()
    writeFileSync(join(f.home, 'config.json'), JSON.stringify({ workspaceShell: { [f.cwd]: 'full' } }))
    const proc = Bun.spawn([process.execPath, '-e', driver, '--', '-p', 'task', '--cwd', f.cwd], {
      cwd: join(import.meta.dir, '../..'),
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        AGENTSHELL_HOME: f.home,
        AGENTSHELL_APPROVAL: 'auto',
        SCRIPT: JSON.stringify([
          { toolCalls: [{ name: 'bash', input: { command: 'sleep 10', description: 'Wait' } }] },
        ]),
      },
    })
    let log = ''
    for await (const chunk of proc.stderr.pipeThrough(new TextDecoderStream())) {
      log += chunk
      if (log.includes('[tool] Wait')) {
        proc.kill('SIGINT')
        break
      }
    }
    expect(await proc.exited).toBe(130)
    expect(existsSync(join(sessionDir(f.home), '.state', 'server.lock'))).toBe(false)
    const transcript = transcriptSchema.parse(
      JSON.parse(readFileSync(join(sessionDir(f.home), 'transcript.json'), 'utf8')),
    )
    expect(transcript.at(-1)?.parts[0]).toMatchObject({ type: 'tool_result', status: 'interrupted' })
  })
test('without git the CLI still completes the turn and explains why snapshots are unavailable', async () => {
  using f = fixture()
  const proc = Bun.spawn([process.execPath, '-e', driver, '--', '-p', 'task', '--cwd', f.cwd], {
    cwd: join(import.meta.dir, '../..'),
    env: {
      ...process.env,
      PATH: f.cwd,
      AGENTSHELL_HOME: f.home,
      // Standard Git for Windows installs are discovered without PATH, so disable discovery explicitly.
      AGENTSHELL_GIT: '-',
      SCRIPT: JSON.stringify([{ text: 'ok' }]),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(await proc.exited).toBe(0)
  expect(await new Response(proc.stdout).text()).toBe('ok\n')
  expect(await new Response(proc.stderr).text()).toContain('Snapshots disabled')
  expect(existsSync(join(sessionDir(f.home), 'snapshots.json'))).toBe(false)
}, 30_000)

test('CLI uses private auth.json for an offline provider and keeps credentials out of responses and storage', async () => {
  using f = fixture()
  const model = { provider: 'custom', id: 'main' }
  const envName = 'AGENTSHELL_TEST_CUSTOM_KEY'
  writeFileSync(
    join(f.home, 'config.json'),
    JSON.stringify({
      defaultModel: model,
      compactionModel: { provider: 'custom', id: 'summary' },
      contextWindow: 1,
      providers: { custom: { compatible: 'openai', apiKeyEnv: envName, baseURL: 'https://example.invalid/v1' } },
    }),
  )
  const secret = crypto.randomUUID()
  const auth = join(f.home, 'auth.json')
  writeFileSync(auth, JSON.stringify({ custom: secret }), { mode: 0o600 })
  const preload = join(f.root, 'offline.ts')
  writeFileSync(
    preload,
    `
    import {readFileSync} from 'node:fs'
    const local=JSON.parse(readFileSync(process.env.AGENTSHELL_HOME+'/auth.json','utf8')).custom
    const key=process.env.${envName} || local
    let count=0
    globalThis.fetch=async(url,init)=>{
      if(new Headers(init.headers).get('authorization')!=='Bearer '+key) throw new Error('Invalid provider key')
      const model=JSON.parse(init.body).model
      if(model!==['main','main','summary','main'][count++]) throw new Error('Unexpected model')
      const delta={role:'assistant',content:model+' '+local+' '+key}
      const msg={choices:[{index:0,delta,finish_reason:'stop'}]}
      return new Response('data: '+JSON.stringify(msg)+'\\n\\ndata: [DONE]\\n\\n',{headers:{'content-type':'text/event-stream'}})
    }
  `,
  )
  for (const override of ['', crypto.randomUUID()]) {
    const proc = Bun.spawn([process.execPath, 'run', '--preload', preload, 'src/cli.ts', '--cwd', f.cwd], {
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, AGENTSHELL_HOME: f.home, [envName]: override },
      stdin: Buffer.from('first\nsecond\nthird\n'),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const out = await new Response(proc.stdout).text()
    const err = await new Response(proc.stderr).text()
    expect(await proc.exited).toBe(0)
    expect((out + err).includes(secret) || Boolean(override && (out + err).includes(override))).toBe(false)
    expect(out).toBe('main [redacted] [redacted]\n'.repeat(3))
    for (const id of readdirSync(join(f.home, 'sessions')).filter((name) => name !== 'example')) {
      const file = readFileSync(join(f.home, 'sessions', id, 'journal.jsonl'), 'utf8')
      expect(file.includes(secret) || Boolean(override && file.includes(override))).toBe(false)
      expect(file.includes('"kind":"compaction"')).toBe(true)
      const summaries = file
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.purpose === 'compaction')
      expect(summaries).toMatchObject([{ model: { provider: 'custom', id: 'summary' }, status: 'ok' }])
    }
  }
}, 30_000)

if (process.platform !== 'win32')
  test('CLI deadline cancels a running shell and reports a governed error instead of SIGINT', async () => {
    using f = fixture()
    writeFileSync(
      join(f.home, 'config.json'),
      JSON.stringify({
        workspaceShell: { [f.cwd]: 'full' },
        runLimits: { maxDurationSec: 1 },
      }),
    )
    const [code, out, err] = await cli(
      f,
      ['-p', 'task'],
      [
        {
          toolCalls: [
            { name: 'bash', input: { command: 'sleep 8; echo unexpected > never.txt', description: 'Wait' } },
          ],
        },
      ],
      '',
      'auto',
    )
    expect(code).toBe(1)
    expect(out).toBe('')
    expect(err).toContain('[tool] Wait')
    expect(err).toContain('maxDurationSec=1')
    expect(existsSync(join(f.cwd, 'never.txt'))).toBe(false)
  }, 30_000)
