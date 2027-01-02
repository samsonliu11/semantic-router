import { describe, expect, it } from 'vitest'

import {
  addPlugin,
  addRoute,
  addSignal,
  deletePlugin,
  deleteRoute,
  deleteSignal,
  updateRoute,
  updateSignal,
} from '@/lib/dslMutations'
import { mutateBuilderRecipeSource } from './builderPageRoutingScopeSupport'

const crlf = (source: string) => source.replace(/\n/g, '\r\n')
const routeInput = { priority: 7, models: [{ model: 'm' }], plugins: [] }

// The blocks an edit targets, and the signal k that no edit here targets.
const keywordSignal = (text: string) =>
  `  SIGNAL keyword k {\r\n    operator: "OR"\r\n    keywords: ["${text}"]\r\n  }\r\n`
const targets = crlf(`
  # limits
  SIGNAL context c {
    min_tokens: "1K"
  }

  PLUGIN p system_prompt {
    enabled: true
  }

  ROUTE r {
    PRIORITY 1
    MODEL "m"
  }
`)
const recipe = (name: string, text: string) =>
  `RECIPE ${name} {\r\n${keywordSignal(text)}${targets}}\r\n`

const edits: Array<[string, (program: string) => string, string]> = [
  ['adding a signal', (p) => addSignal(p, 'context', 'n', { min_tokens: '2K' }), 'context n {'],
  ['updating a signal', (p) => updateSignal(p, 'context', 'c', { min_tokens: '2K' }), '"2K"'],
  ['deleting a signal', (p) => deleteSignal(p, 'context', 'c'), ''],
  ['adding a plugin', (p) => addPlugin(p, 'n', 'system_prompt', {}), 'PLUGIN n system_prompt'],
  ['deleting a plugin', (p) => deletePlugin(p, 'p', 'system_prompt'), ''],
  ['adding a route', (p) => addRoute(p, 'n', routeInput), 'ROUTE n {'],
  ['updating a route', (p) => updateRoute(p, 'r', routeInput), 'PRIORITY 7'],
  ['deleting a route', (p) => deleteRoute(p, 'r'), ''],
]

const strings: Array<[string, string]> = [
  ['a CRLF line break', 'first\r\nsecond'],
  ['a backslash before a CRLF line break', 'first \\\r\nsecond'],
  ['an escaped backslash before a CRLF line break', 'c:\\\\\r\nsecond'],
  ['blank and indented lines', 'first\r\n\r\n\r\n  \r\n\tsecond\r\n'],
  ['both kinds of line break', 'first\nsecond\r\nthird'],
  ['text like a block, a comment and a quote', 'a\r\nROUTE r {\r\n# \\"}\r\n中文 👩‍💻'],
]

describe.each(strings)('a string of another block with %s', (_, text) => {
  it.each(edits)('is kept when %s', (_edit, mutation, written) => {
    const source = recipe('office', text) + recipe('other', text)
    const edited = mutateBuilderRecipeSource(source, 'office', mutation)

    expect(edited).not.toBe(source)
    expect(edited).toContain(written)
    expect(edited.startsWith(`RECIPE office {\r\n${keywordSignal(text)}`)).toBe(true)
    expect(edited.endsWith(recipe('other', text))).toBe(true)
  })
})

describe('the line breaks of a recipe', () => {
  const unchanged = (program: string) => program

  it.each([
    ['CRLF', recipe('office', 'a\r\n\r\nb')],
    ['CRLF, with a comment after the header', recipe('office', 'a').replace('{', '{ # staff')],
    ['LF', recipe('office', 'a\r\n\r\nb').replace(/\r/g, '')],
    ['mixed', recipe('office', 'a\r\nb').replace('"OR"\r\n', '"OR"\n')],
    ['CRLF, without a last line break', recipe('office', 'a\r\nb').trimEnd()],
  ])('stay as written: %s', (_, source) => {
    expect(mutateBuilderRecipeSource(source, 'office', unchanged)).toBe(source)
  })

  it('stay as written outside the edited block, over several edits', () => {
    const source = recipe('office', 'a\r\n\r\nb')
    const save = (current: string, priority: number) =>
      mutateBuilderRecipeSource(current, 'office', (program) =>
        updateRoute(program, 'r', { ...routeInput, priority }),
      )
    const edited = [2, 3, 4].reduce(save, source)
    const route = edited.indexOf('ROUTE r {')

    expect(edited.slice(0, route)).toBe(source.slice(0, source.indexOf('ROUTE r {')))
    expect(edited).toBe(save(source, 4))
  })
})
