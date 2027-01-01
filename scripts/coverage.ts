// Runs the test suite with an lcov profile and fails when a layer drops below its floor (Spec §14.4).
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const report = join(root, 'coverage', 'lcov.info')

interface Gate {
  name: string
  prefix: string
  lines?: number
  functions?: number
  /** Platforms where the layer is gated; omitted means every platform. */
  platforms?: readonly string[]
}

interface Totals {
  lines: number
  covered: number
  functions: number
  coveredFunctions: number
}

// The floors sit a few points below the measured tree: a small refactor passes, a new untested module does not.
const gates: Gate[] = [
  { name: 'all files', prefix: '', lines: 0.75, functions: 0.75 },
  { name: 'src/agent', prefix: 'src/agent/', lines: 0.85 },
  { name: 'src/server', prefix: 'src/server/', lines: 0.9 },
  // Desktop update extraction only runs on macOS and Windows, so the Linux job skips the real-zip test and cannot
  // reach the same desktop coverage. The layer stays gated where its code can execute.
  { name: 'desktop', prefix: 'desktop/', lines: 0.85, platforms: ['darwin', 'win32'] },
]

function normalize(path: string) {
  const posix = path.replaceAll('\\', '/')
  const base = root.replaceAll('\\', '/')
  // lcov paths are absolute on some platforms and relative on others; both must land on repo-relative ones.
  return posix.toLowerCase().startsWith(base.toLowerCase()) ? posix.slice(base.length + 1) : posix
}

function parseLcov(info: string) {
  const files = new Map<string, Totals>()
  let current: Totals | undefined
  for (const raw of info.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('SF:')) {
      current = { lines: 0, covered: 0, functions: 0, coveredFunctions: 0 }
      files.set(normalize(line.slice(3)), current)
    } else if (!current) continue
    else if (line.startsWith('DA:')) {
      const hits = Number(line.slice(3).split(',')[1])
      current.lines += 1
      if (hits > 0) current.covered += 1
    } else if (line.startsWith('FNF:')) current.functions = Number(line.slice(4))
    else if (line.startsWith('FNH:')) current.coveredFunctions = Number(line.slice(4))
  }
  return files
}

function sum(files: Map<string, Totals>, prefix: string): Totals {
  const total: Totals = { lines: 0, covered: 0, functions: 0, coveredFunctions: 0 }
  for (const [path, entry] of files) {
    if (!path.startsWith(prefix)) continue
    total.lines += entry.lines
    total.covered += entry.covered
    total.functions += entry.functions
    total.coveredFunctions += entry.coveredFunctions
  }
  return total
}

const percent = (covered: number, total: number) => (total === 0 ? 100 : (covered / total) * 100)

const tests = spawnSync(
  process.execPath,
  ['test', '--coverage', '--coverage-reporter=lcov', '--coverage-dir=coverage', ...process.argv.slice(2)],
  { cwd: root, stdio: 'inherit' },
)
if (tests.status !== 0) process.exit(tests.status ?? 1)

const files = parseLcov(readFileSync(report, 'utf8'))
let failed = false
for (const gate of gates) {
  if (gate.platforms && !gate.platforms.includes(process.platform)) {
    console.log(`skip ${gate.name.padEnd(12)} not gated on ${process.platform}`)
    continue
  }
  const totals = sum(files, gate.prefix)
  const lines = percent(totals.covered, totals.lines)
  const functions = percent(totals.coveredFunctions, totals.functions)
  const short =
    (gate.lines !== undefined && lines < gate.lines * 100) ||
    (gate.functions !== undefined && functions < gate.functions * 100)
  failed ||= short
  const floor = (value: number | undefined) => (value === undefined ? '' : ` >= ${(value * 100).toFixed(0)}%`)
  console.log(
    `${short ? 'FAIL' : 'ok  '} ${gate.name.padEnd(12)} lines ${lines.toFixed(2)}%${floor(gate.lines)}  functions ${functions.toFixed(2)}%${floor(gate.functions)}`,
  )
}
if (failed) {
  console.error('Coverage dropped below its floor. Add tests or update the gates in scripts/coverage.ts.')
  process.exit(1)
}
