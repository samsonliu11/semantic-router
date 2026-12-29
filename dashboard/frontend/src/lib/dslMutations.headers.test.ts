import { describe, expect, it } from 'vitest'

import { mutateBuilderRecipeSource } from '@/pages/builderPageRoutingScopeSupport'
import {
  addModel,
  addPlugin,
  addProjection,
  addRoute,
  addSignal,
  deleteModel,
  deletePlugin,
  deleteProjection,
  deleteProjectionPartition,
  deleteRoute,
  deleteSignal,
  renameSignal,
  updateModel,
  updatePlugin,
  updateProjection,
  updateProjectionPartition,
  updateRoute,
  updateSignal,
} from './dslMutations'

const routeInput = { priority: 777, models: [{ model: 'm' }], plugins: [] }
const edit = (source: string, name: string, recipe: string | null = null) =>
  mutateBuilderRecipeSource(source, recipe, (program) => updateRoute(program, name, routeInput))
const remove = (source: string, name: string, recipe: string | null = null) =>
  mutateBuilderRecipeSource(source, recipe, (program) => deleteRoute(program, name))
const indented = (text: string) => text.replace(/^(?=.)/gm, '  ')

const route = 'ROUTE r {\n  PRIORITY 1\n  MODEL "m"\n}\n'
const savedRoute = (name = 'r') => `ROUTE ${name} {\n  PRIORITY 777\n\n  MODEL "m"\n\n}\n`
// A string that holds what looks like the block of a route.
const signal = 'SIGNAL keyword notes {\n  operator: "OR"\n  keywords: ["see\nROUTE r {\n}"]\n}\n'

describe('finding a route header', () => {
  it('finds a plain header', () => {
    expect(edit(route, 'r')).toBe(savedRoute())
    expect(remove(route, 'r')).toBe('')
  })

  it('finds an indented header', () => {
    const source = `${indented(signal)}\n${indented(route)}`

    expect(edit(source, 'r')).toBe(`${indented(signal)}\n${savedRoute()}`)
    expect(remove(source, 'r')).toBe(`${indented(signal)}\n`)
  })

  it.each([
    ['a non-breaking space, as exported from YAML', String.raw`"a\u00a0b"`, 'a\u00a0b'],
    ['a combined emoji', String.raw`"\U0001f469\u200d💻"`, '\u{1f469}\u200d\u{1f4bb}'],
    ['UTF-8 bytes', String.raw`"\xc3\251"`, 'é'],
    ['escaped quotes and backslashes', String.raw`"say \"{\" \\"`, 'say "{" \\'],
    ['an escape that Go does not have', String.raw`"a\qb"`, String.raw`a\qb`],
    ['quotes that it does not need', '"r"', 'r'],
  ])('finds a name with %s', (_, written, name) => {
    const source = route.replace('ROUTE r', `ROUTE ${written}`)

    expect(edit(source, name)).toContain('PRIORITY 777')
    expect(remove(source, name)).toBe('')
  })

  it('does not take a line of a string or a comment for the header', () => {
    const before = `${signal}\n# ROUTE r {\n`

    expect(edit(before + route, 'r')).toBe(before + savedRoute())
    expect(remove(before + route, 'r')).toBe(before)
    expect(edit(before, 'r')).toBe(before)
    expect(remove(before, 'r')).toBe(before)
  })

  it('tells similar names apart', () => {
    const names = ['r-1', 'r.1', '"r 1"', 'R', '"r\\n"', 'r']
    const block = (name: string) => route.replace('ROUTE r', `ROUTE ${name}`)
    const source = names.map(block).join('')

    expect(edit(source, 'r')).toBe(names.slice(0, -1).map(block).join('') + savedRoute())
    expect(remove(source, 'r-1')).toBe(names.slice(1).map(block).join(''))
    expect(edit(source, 'r 2')).toBe(source)
  })

  it('does not take the route of a recipe for one of the default routing', () => {
    const recipe = `RECIPE office {\n${route}}\n`

    expect(edit(recipe, 'r')).toBe(recipe)
    expect(edit(recipe + route, 'r')).toBe(recipe + savedRoute())
  })

  it('keeps the rest of the source as written', () => {
    // The blank lines in the string are part of its value.
    const before = `\tMODEL "m" { note: "a\n\n\n\nb" }  # {\r\n\r\n${signal}\n\n\n`
    const after = `# after }\n\n\n\n${indented(signal.replace('notes', 'more'))}`

    expect(edit(before + route + after, 'r')).toBe(before + savedRoute() + after)
    expect(remove(before + route + after, 'r')).toBe(before.replace(/\n+$/, '\n\n') + after)
  })
})

describe('finding a route header in a recipe', () => {
  const recipe = (body: string, header = 'RECIPE office {') => `${header}\n${body}}\n`
  const header = 'RECIPE "off\\u0069ce" (description = "Staff (all) {") { # staff }'

  it('finds a route below a comment after the recipe header', () => {
    const source = `${signal}${recipe(indented(route), header)}${route}`

    expect(edit(source, 'r', 'office')).toBe(
      `${signal}${recipe(indented(savedRoute()), header)}${route}`,
    )
  })

  it.each([
    ['spaces', '    '],
    ['a tab', '\t'],
  ])('keeps the rest of a recipe that is indented with %s', (_, indent) => {
    const inner = (text: string) => text.replace(/^(?=.)/gm, indent)
    const before = `\n${indent}${indent}# ROUTE r {\n${indent}SIGNAL keyword k {\n${indent}${indent}note: "\n\n\nROUTE r {\n  "\n${indent}}\n  \n`
    const after = `\n${inner('MODEL "x" {}')}\n\n`

    expect(edit(recipe(before + inner(route) + after), 'r', 'office')).toBe(
      recipe(before + inner(savedRoute()) + after.slice(1)),
    )
    expect(remove(recipe(before + inner(route) + after), 'r', 'office')).toBe(
      recipe(before + after.slice(1)),
    )
  })

  it('keeps CRLF line endings outside the edited route', () => {
    const before = recipe(`${indented(signal)}\n`, header)
      .slice(0, -2)
      .replace(/\n/g, '\r\n')
    const source = `${before}${indented(route).replace(/\n/g, '\r\n')}  }\r\n`

    expect(edit(source, 'r', 'office')).toBe(
      `${before}${indented(savedRoute()).slice(0, -1)}\r\n  }\r\n`,
    )
  })

  it('edits a recipe whose name is still empty, not the default routing', () => {
    const source = `${recipe(indented(route), 'RECIPE "" {')}${route}`

    expect(edit(source, 'r', '')).toBe(`${recipe(indented(savedRoute()), 'RECIPE "" {')}${route}`)
  })

  it('does not touch the source when there is nothing to edit', () => {
    const source = recipe(route, 'RECIPE office { # staff')

    expect(edit(source, 'other', 'office')).toBe(source)
    expect(edit(source, 'r', 'staff')).toBe(source)
  })

  it('adds a signal to a recipe that has only a comment', () => {
    const source = recipe('  # signals go here\n')
    const saved = mutateBuilderRecipeSource(source, 'office', (program) =>
      addSignal(program, 'keyword', 'k', { operator: 'OR' }),
    )

    expect(saved).toBe(
      recipe('  # signals go here\n  SIGNAL keyword k {\n    operator: "OR"\n  }\n'),
    )
  })
})

describe('finding the header of each Builder entity', () => {
  type Mutation = (source: string) => string
  const fields = { saved: true }
  const name = 'a\u00a0b'
  const entities: Array<[string, string, Mutation, Mutation, Mutation]> = [
    [
      'MODEL',
      'MODEL %',
      (s) => updateModel(s, name, fields),
      (s) => deleteModel(s, name),
      (s) => addModel(s, 'n', fields),
    ],
    [
      'SIGNAL',
      'SIGNAL keyword %',
      (s) => updateSignal(s, 'keyword', name, fields),
      (s) => deleteSignal(s, 'keyword', name),
      (s) => addSignal(s, 'keyword', 'n', fields),
    ],
    [
      'PROJECTION partition',
      'PROJECTION partition %',
      (s) => updateProjectionPartition(s, name, fields),
      (s) => deleteProjectionPartition(s, name),
      (s) => addProjection(s, 'partition', 'n', fields),
    ],
    ...(['score', 'mapping'] as const).map(
      (kind): [string, string, Mutation, Mutation, Mutation] => [
        `PROJECTION ${kind}`,
        `PROJECTION ${kind} %`,
        (s) => updateProjection(s, kind, name, fields),
        (s) => deleteProjection(s, kind, name),
        (s) => addProjection(s, kind, 'n', fields),
      ],
    ),
    [
      'PLUGIN',
      'PLUGIN % cache',
      (s) => updatePlugin(s, name, 'cache', fields),
      (s) => deletePlugin(s, name, 'cache'),
      (s) => addPlugin(s, 'n', 'cache', fields),
    ],
  ]

  it.each(entities)('%s', (_, header, update, remove, add) => {
    const written = header.replace('%', String.raw`"a\u00a0b"`)
    const block = `  ${written} { # }\n    note: "x"\n  }\n`
    // The same header in a string of the block before it, and in a comment after it.
    const before = `ROUTE x (description = "\n${header.replace('%', '"a\u00a0b"')} {\n}") {\n}\n`
    const after = `# ${written} {\n`
    const saved = (written: string) => `${header.replace('%', written)} {\n  saved: true\n}\n`

    expect(update(before + block + after)).toBe(before + saved('"a\u00a0b"') + after)
    expect(remove(before + block + after)).toBe(before + after)
    expect(add(before + block + after)).toBe(`${before}${block}\n${saved('n')}${after}`)
  })

  it('adds a route after the last route, not after text in a string', () => {
    const source = `${indented(route)}${signal}`

    expect(addRoute(source, 'n', routeInput)).toBe(
      `${indented(route)}\n${savedRoute('n')}${signal}`,
    )
  })

  it('renames a signal whose names need quotes', () => {
    const source = 'SIGNAL keyword "a b" {\n  note: "a b"\n}\n'

    expect(renameSignal(source, 'keyword', 'a b', 'c d')).toBe(source.replace('"a b"', '"c d"'))
  })
})
