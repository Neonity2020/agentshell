import assert from 'node:assert/strict'
import type { ToolCall, ToolResultPart } from '../src/agent/types'

interface Task {
  prompt: string
  files: Record<string, string>
  steps: Pick<ToolCall, 'name' | 'input'>[][]
  check: (readFile: (path: string) => string, results: ToolResultPart[]) => void
  expectedErrors?: number
}

const read = (path: string) => ({ name: 'read', input: { path } })
const write = (path: string, content: string) => ({ name: 'write', input: { path, content } })
const edit = (path: string, oldText: string, newText: string, replaceAll = false) => ({
  name: 'edit',
  input: { path, oldText, newText, replaceAll },
})
const bash = (command: string, description: string) => ({ name: 'bash', input: { command, description } })

export const tasks: Task[] = [
  {
    prompt: 'Read only the second line of the release notes.',
    files: { 'notes.md': '# Release\r\nFix café names\r\nUpdate tests\r\n' },
    steps: [[{ name: 'read', input: { path: 'notes.md', offset: 2, limit: 1 } }]],
    check(_, results) {
      assert.equal(results[0]?.output.trim(), '2\tFix café names\n[… use offset to read more …]')
    },
  },
  {
    prompt: 'Find the TypeScript test and the source line defining the port.',
    files: { 'src/app.ts': 'export const port = 8080', 'src/app.test.ts': 'test()', 'docs.md': 'port = 9999' },
    steps: [
      [
        { name: 'glob', input: { pattern: '**/*.test.ts' } },
        { name: 'grep', input: { pattern: 'port =', glob: '*.ts' } },
      ],
    ],
    check(_, results) {
      assert.deepEqual(
        results.map((r) => r.output),
        ['src/app.test.ts', 'src/app.ts:1: export const port = 8080'],
      )
    },
  },
  {
    prompt: 'Document the test command in a new contributor guide.',
    files: { 'package.json': '{"scripts":{"test":"bun test"}}' },
    steps: [[read('package.json')], [write('docs/contributing.md', 'Run `bun test` before submitting.\n')]],
    check(file) {
      assert.equal(file('docs/contributing.md'), 'Run `bun test` before submitting.\n')
    },
  },
  {
    prompt: 'Fix subtraction in add() and run its regression test.',
    files: {
      'sum.ts': 'export const add = (a: number, b: number) => a - b\n',
      'sum.test.ts': `import {test, expect} from 'bun:test'
import {add} from './sum'
test('add', () => expect(add(2, 3)).toBe(5))`,
    },
    steps: [[read('sum.ts')], [edit('sum.ts', 'a - b', 'a + b')], [bash('bun test sum.test.ts', 'Run the sum test')]],
    check(file, results) {
      assert.match(file('sum.ts'), /=> a \+ b/)
      assert.match(results.at(-1)?.output ?? '', /1 pass/)
    },
  },
  {
    prompt: 'Rename both uses of the legacy flag without changing the other arguments.',
    files: { 'run.sh': 'build --old --quiet\nserve --old\n' },
    steps: [[read('run.sh')], [edit('run.sh', '--old', '--new', true)]],
    check(file) {
      assert.equal(file('run.sh'), 'build --new --quiet\nserve --new\n')
    },
  },
  {
    prompt: 'Rewrite the configuration as a JSON object after reading it.',
    files: { 'config.json': '["local"]' },
    steps: [[read('config.json')], [write('config.json', '{"mode":"local"}')]],
    check(file) {
      assert.deepEqual(JSON.parse(file('config.json')), { mode: 'local' })
    },
  },
  {
    prompt: 'Create a default license only if one does not already exist.',
    files: { LICENSE: 'Existing license' },
    steps: [[write('LICENSE', 'Default license')], [read('LICENSE')]],
    expectedErrors: 1,
    check(file, results) {
      assert.match(results[0]?.output ?? '', /read it again/)
      assert.equal(file('LICENSE'), 'Existing license')
    },
  },
  {
    prompt: 'Resolve an ambiguous edit by changing only the production setting.',
    files: { 'modes.ini': 'dev=off\nprod=off\n' },
    steps: [[read('modes.ini')], [edit('modes.ini', 'off', 'on')], [edit('modes.ini', 'prod=off', 'prod=on')]],
    expectedErrors: 1,
    check(file, results) {
      assert.match(results[1]?.output ?? '', /2 matches/)
      assert.equal(file('modes.ini'), 'dev=off\nprod=on\n')
    },
  },
  {
    prompt: 'Generate a sorted list of unique labels and read it back.',
    files: { 'labels.txt': 'red\nblue\nred\n' },
    steps: [[bash('LC_ALL=C sort -u labels.txt > unique.txt', 'Sort labels')], [read('unique.txt')]],
    check(file, results) {
      assert.equal(file('unique.txt'), 'blue\nred\n')
      assert.match(results.at(-1)?.output ?? '', /1\tblue\s+2\tred/)
    },
  },
  {
    prompt: 'Recover the hidden middle line from the full output of a long build log.',
    files: { 'build.log': `${'a'.repeat(21000)}\nmissing import\n${'b'.repeat(11000)}` },
    steps: [[read('build.log')], [{ name: 'read', input: { path: 'outputs/call-1.txt', offset: 2, limit: 1 } }]],
    check(_, results) {
      const preview = results[0]?.output ?? ''
      assert.match(preview, /truncated; full output: outputs\/call-1.txt/)
      assert(!preview.includes('missing import'))
      assert.match(results[1]?.output ?? '', /missing import/)
    },
  },
]
