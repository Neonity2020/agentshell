import { createBundledHighlighter, createSingletonShorthands } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

const typescript = () => import('shiki/langs/typescript.mjs')
const javascript = () => import('shiki/langs/javascript.mjs')
const shellscript = () => import('shiki/langs/shellscript.mjs')
const python = () => import('shiki/langs/python.mjs')
const langs = {
  typescript,
  ts: typescript,
  javascript,
  js: javascript,
  python,
  py: python,
  shellscript,
  sh: shellscript,
  bash: shellscript,
  tsx: () => import('shiki/langs/tsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
}
const { codeToTokensBase } = createSingletonShorthands(
  createBundledHighlighter({
    engine: () => createJavaScriptRegexEngine(),
    themes: {
      'github-dark': () => import('shiki/themes/github-dark.mjs'),
      'github-light': () => import('shiki/themes/github-light.mjs'),
    },
    langs,
  }),
)

function supported(lang: string): lang is keyof typeof langs {
  return Object.hasOwn(langs, lang)
}

export function highlight(code: string, lang: string, theme: 'dark' | 'light') {
  if (supported(lang)) return codeToTokensBase(code, { lang, theme: `github-${theme}` })
}
