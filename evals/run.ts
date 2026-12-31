import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { calculateCostUsd } from '../src/agent/pricing'
import { fixture } from '../tests/agent/fixture'
import { tasks } from './tasks'

let passed = 0
let totalSteps = 0
let totalCost = 0
let totalMs = 0
console.log('Offline engine evals · scripted provider · no model charges')
for (const task of tasks) {
  let steps = 0
  let ms = 0
  let failure = ''
  try {
    using f = fixture([...task.steps.map((toolCalls) => ({ toolCalls })), { text: 'Done.' }])
    f.input.userText = task.prompt
    for (const [name, contents] of Object.entries(task.files)) {
      const path = join(f.cwd, name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, contents)
    }
    const start = performance.now()
    try {
      const end = await f.run()
      assert(end?.type === 'turn_end' && end.status === 'done', 'Turn did not finish')
      totalCost += calculateCostUsd(f.input.model, end.usage)
      assert.equal(end.failures, task.expectedErrors ?? 0, 'Unexpected tool failures')
      const requests = f.provider.requests
      assert.equal(requests.length, task.steps.length + 1, 'Missing model step')
      const results = requests.at(-1)?.messages.flatMap((m) => m.parts.filter((p) => p.type === 'tool_result')) ?? []
      assert.deepEqual(
        results.map((r) => r.name),
        task.steps.flat().map((call) => call.name),
        'Missing tool results',
      )
      task.check((name) => readFileSync(join(f.cwd, name), 'utf8'), results)
    } finally {
      steps = f.provider.requests.length
      ms = performance.now() - start
    }
  } catch (error) {
    failure = error instanceof Error ? error.message.split('\n')[0] || 'Assertion failed' : 'Task failed'
  }
  if (!failure) passed++
  totalSteps += steps
  totalMs += ms
  console.log(`${failure ? 'FAIL' : 'PASS'}  ${steps} steps  ${ms.toFixed(1)} ms  ${task.prompt}`)
  if (failure) console.error(`  ${failure}`)
}

const n = tasks.length
console.log(`Passed ${passed}/${n} (${((passed / n) * 100).toFixed(1)}%)`)
console.log(
  `Average ${(totalSteps / n).toFixed(1)} steps · $${(totalCost / n).toFixed(2)} · ${(totalMs / n).toFixed(1)} ms`,
)
if (passed !== n) process.exitCode = 1
