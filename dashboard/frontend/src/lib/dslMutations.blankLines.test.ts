import { describe, expect, it } from 'vitest'

import { mutateBuilderRecipeSource } from '@/pages/builderPageRoutingScopeSupport'
import {
  deleteModel,
  deletePlugin,
  deleteProjection,
  deleteProjectionPartition,
  deleteRoute,
  deleteSignal,
} from './dslMutations'

// A DSL string can hold raw line breaks, which are part of its value. Deleting a block must not
// change them, or any other text that is not next to the block.

type Deletion = [name: string, header: string, remove: (source: string) => string]
const deletions: Deletion[] = [
  ['deleteModel', 'MODEL t', (s) => deleteModel(s, 't')],
  ['deleteSignal', 'SIGNAL keyword t', (s) => deleteSignal(s, 'keyword', 't')],
  ['deleteProjectionPartition', 'PROJECTION partition t', (s) => deleteProjectionPartition(s, 't')],
  ...(['partition', 'score', 'mapping'] as const).map(
    (kind): Deletion => [
      `deleteProjection (${kind})`,
      `PROJECTION ${kind} t`,
      (s) => deleteProjection(s, kind, 't'),
    ],
  ),
  ['deletePlugin', 'PLUGIN t system_prompt', (s) => deletePlugin(s, 't', 'system_prompt')],
  ['deleteRoute', 'ROUTE t', (s) => deleteRoute(s, 't')],
]

const strings = [
  'one\ntwo',
  'one\n\ntwo',
  'one\n\n\ntwo',
  `ten${'\n'.repeat(10)}line breaks`,
  'blank\n  \n\t\n\n\n    indented',
  '中文\n\n\n👩‍💻 é',
  'a \\"quote\\"\n\n\nand a backslash \\\\',
  'written \\n\\n\\n, not raw',
  '# no comment\n\n\n}\nMODEL t {}\nROUTE t {\n}\n\n\nSIGNAL keyword t {}',
]
const keep = (name: string) =>
  `SIGNAL keyword ${name} {\n  keywords: [${strings.map((text) => `"${text}"`).join(', ')}]\n}\n` +
  '\n\n\n# blank lines around a comment\n\n\n\n' +
  strings
    .map(
      (text, i) =>
        `ROUTE ${name}_${i} (description = "${text}") {\n  PLUGIN system_prompt { system_prompt: "${text}" }\n}\n`,
    )
    .join('')
const before = keep('a')
const after = keep('b')
const crlf = (source: string) => source.replace(/\n/g, '\r\n')

describe.each(deletions)('%s', (_, header, remove) => {
  const block = `${header} {\n  description: "t\n\n\nt"\n}\n`

  it.each([
    ['first', '', after],
    ['middle', before, after],
    ['last', before, ''],
    ['only', '', ''],
  ])('removes the %s block and nothing else', (_, above, below) => {
    expect(remove(above + block + below)).toBe(above + below)
  })

  it.each([
    [0, 1, 0],
    [1, 0, 1],
    [1, 1, 1],
    [2, 0, 1],
    [4, 3, 1],
  ])('turns %i blank lines above and %i below the block into %i', (above, below, left) => {
    const source = before + '\n'.repeat(above) + block + '\n'.repeat(below) + after
    expect(remove(source)).toBe(before + '\n'.repeat(left) + after)
  })

  it('keeps the comments next to the block', () => {
    const [above, below] = [`${before}# above\n`, `# below\n\n\n\n${after}`]
    expect(remove(above + block + below)).toBe(above + below)
  })

  it('removes a last block without a final line break', () => {
    expect(remove(before + block.trimEnd())).toBe(before)
  })

  it('keeps CRLF line breaks', () => {
    expect(remove(crlf(before + block + after))).toBe(crlf(before + after))
  })

  it('returns a source without the block as it is', () => {
    expect(remove(before + after)).toBe(before + after)
  })
})

// A recipe holds no MODEL blocks.
it.each(deletions.slice(1))('%s keeps the strings of every recipe', (_, header, remove) => {
  const recipe = (name: string, block = '') =>
    `RECIPE ${name} {\n  SIGNAL keyword k {\n    keywords: ["one\n\n\n  two"]\n  }\n${block}}\n`
  const block = `\n\n\n  ${header} {\n  }\n`

  expect(mutateBuilderRecipeSource(recipe('a', block) + recipe('b', block), 'b', remove)).toBe(
    recipe('a', block) + recipe('b'),
  )
})
