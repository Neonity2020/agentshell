import { expect, test } from 'bun:test'
import { diffRows } from '../../src/components/layout/Diff'

test('split diff aligns unequal replacements and keeps file and hunk headers full width', () => {
  const text = [
    '--- a/path',
    '+++ b/path',
    '@@ -1,3 +1,2 @@',
    '-one',
    '-two',
    '+new',
    ' three',
    '@@ -10 +9,2 @@',
    '--- old',
    '+++ new',
    '+extra',
  ].join('\n')
  expect(
    diffRows(text, false)
      .map((row) => row.left)
      .join(''),
  ).toBe(text)
  expect(diffRows(text, true).map(({ left, right }) => [left, right])).toEqual([
    ['--- a/path\n', undefined],
    ['+++ b/path\n', undefined],
    ['@@ -1,3 +1,2 @@\n', undefined],
    ['-one\n', '+new\n'],
    ['-two\n', ''],
    [' three\n', ' three\n'],
    ['@@ -10 +9,2 @@\n', undefined],
    ['--- old\n', '+++ new\n'],
    ['', '+extra'],
  ])
})

test('missing newline metadata stays with its original side', () => {
  const marker = '\\ No newline at end of file\n'
  const text = `@@ -1 +1 @@\n-old\n${marker}+new\n${marker}`
  expect(diffRows(text, true)[1]).toMatchObject({ left: `-old\n${marker}`, right: `+new\n${marker}` })
  expect(diffRows('Binary files differ', true)).toEqual([{ offset: 0, left: 'Binary files differ' }])
})
