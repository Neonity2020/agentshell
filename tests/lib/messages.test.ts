import { expect, test } from 'bun:test'
import { extensionMessages } from '../../src/lib/extension-messages'
import { messages } from '../../src/lib/messages'
import { personaMessages } from '../../src/lib/persona-messages'
import { projectMessages } from '../../src/lib/project-messages'
import { providerMessages } from '../../src/lib/provider-messages'

// Every catalog is typed as Record<Locale, typeof en>, but a function that drops a parameter, or a key reached
// through a cast or a spread, still type-checks. These checks keep both languages saying the same things.
const catalogs: Record<string, Record<string, unknown>> = {
  messages,
  extensionMessages,
  personaMessages,
  projectMessages,
  providerMessages,
}

// Text that is legitimately the same in both languages: product words and protocol names.
const untranslated = new Set(['Bot', 'HTTP', 'stdio'])

function describe(value: unknown, path: string, out: Map<string, string>) {
  if (typeof value === 'function') out.set(path, `function/${value.length}`)
  else if (typeof value === 'object' && value !== null) {
    out.set(path, Array.isArray(value) ? 'array' : 'object')
    for (const [key, child] of Object.entries(value)) describe(child, path ? `${path}.${key}` : key, out)
  } else out.set(path, typeof value)
  return out
}

function leaves(value: unknown, path: string, out: Map<string, string>) {
  if (typeof value === 'string') out.set(path, value)
  else if (typeof value === 'object' && value !== null)
    for (const [key, child] of Object.entries(value)) leaves(child, path ? `${path}.${key}` : key, out)
  return out
}

const sorted = (map: Map<string, string>) => [...map].sort(([a], [b]) => a.localeCompare(b))

test('both languages define the same keys, kinds and function arities', () => {
  for (const [name, catalog] of Object.entries(catalogs)) {
    const en = sorted(describe(catalog.en, '', new Map()))
    const zh = sorted(describe(catalog['zh-CN'], '', new Map()))
    expect(zh, name).toEqual(en)
  }
})

test('no translation is empty and only known names stay untranslated', () => {
  for (const [name, catalog] of Object.entries(catalogs)) {
    const en = leaves(catalog.en, '', new Map())
    const zh = leaves(catalog['zh-CN'], '', new Map())
    for (const [locale, catalog] of [
      ['en', en],
      ['zh-CN', zh],
    ] as const)
      for (const [key, value] of catalog) expect(value.trim().length > 0, `${locale} ${name}.${key}`).toBe(true)
    const identical = [...en].filter(([key, value]) => zh.get(key) === value && !untranslated.has(value))
    expect(
      identical.map(([key, value]) => `${key}: ${value}`),
      `${name} strings that are spelled the same in both languages`,
    ).toEqual([])
  }
})
