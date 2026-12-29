import { describe, expect, it } from 'vitest'

import { listBlocks, unquoteDslString } from './dslBlocks'

// The expected values are those of the DSL parser (pkg/dsl/parser.go and ast.go).
const headers = (source: string) =>
  listBlocks(source).map(({ keyword, type, name }) => [keyword, type, name])

describe('unquoteDslString', () => {
  it.each([
    ['no escape', '"a b"', 'a b'],
    ['a quote and a backslash', String.raw`"say \"hi\" \\"`, 'say "hi" \\'],
    ['the short escapes', String.raw`"\a\b\f\n\r\t\v"`, '\x07\b\f\n\r\t\v'],
    [String.raw`\x of ASCII`, String.raw`"\x41\x7a"`, 'Az'],
    [String.raw`\x bytes of one character`, String.raw`"\xc3\xa9"`, 'é'],
    ['octal bytes of one character', String.raw`"\303\251"`, 'é'],
    [String.raw`\u`, String.raw`"a\u00a0b\u200D"`, 'a\u00a0b\u200d'],
    [String.raw`\U`, String.raw`"\U0001f469\u200d\U0001F4BB"`, '\u{1f469}\u200d\u{1f4bb}'],
    ['a character that is written as it is', String.raw`"\u0061 💻 é %41"`, 'a 💻 é %41'],
    ['the largest code point', String.raw`"\U0010FFFF"`, '\u{10ffff}'],
  ])('reads %s', (_, literal, value) => {
    expect(unquoteDslString(literal)).toBe(value)
  })

  it.each([
    ['an unknown escape', String.raw`"a\qb\n"`],
    ['an escaped single quote', String.raw`"it\'s"`],
    ['a short \\x', String.raw`"\x4"`],
    ['a short \\u', String.raw`"\u00a"`],
    ['an octal escape above \\377', String.raw`"\400"`],
    ['a surrogate', String.raw`"\ud83d\udcbb"`],
    ['a code point above U+10FFFF', String.raw`"\U00110000"`],
    ['a line break next to an escape', '"a\n\\u0041"'],
  ])('keeps the text of a literal with %s, which is not a Go string', (_, literal) => {
    expect(unquoteDslString(literal)).toBe(literal.slice(1, -1))
  })

  it('has no value for bytes that are not UTF-8', () => {
    expect(unquoteDslString(String.raw`"\xff"`)).toBeNull()
    expect(unquoteDslString(String.raw`"\xe2\x82"`)).toBeNull()
  })
})

describe('listBlocks', () => {
  it('reads the header of every declaration', () => {
    const source = `ROUTING { strategy: "priority" }
ENTRYPOINT { model_names: ["m"] recipe: "office" }
RECIPE office (description = "Staff (all)") { ROUTE inner {} }
SIGNAL keyword k {}
PROJECTION score p {}
ROUTE r (description = "a", on_unknown = "no_match") {}
DECISION_TREE t { IF domain("x") { NAME a } ELSE { NAME b } }
MODEL "qwen 3" {}
PLUGIN cache response_cache {}
TEST t { "ROUTE q {" -> r }
`
    expect(headers(source)).toEqual([
      ['ROUTING', null, null],
      ['ENTRYPOINT', null, null],
      ['RECIPE', null, 'office'],
      ['SIGNAL', 'keyword', 'k'],
      ['PROJECTION', 'score', 'p'],
      ['ROUTE', null, 'r'],
      ['DECISION_TREE', null, 't'],
      ['MODEL', null, 'qwen 3'],
      ['PLUGIN', 'response_cache', 'cache'],
      ['TEST', null, 't'],
    ])
  })

  it('gives the offsets of a block and its own braces', () => {
    const source = '  ROUTE r (description = "{") {\n  PLUGIN p { a: "}" }\n} # }'
    expect(listBlocks(source)).toEqual([
      {
        keyword: 'ROUTE',
        type: null,
        name: 'r',
        start: 2,
        open: source.indexOf('{\n'),
        close: source.indexOf('} # }'),
      },
    ])
  })

  it.each([
    ['no space around a quoted name', 'ROUTE"r"{}'],
    ['tabs, form feeds and CRLF', 'ROUTE\t\f\r\n r\r\n{}'],
    ['comments between the tokens', 'ROUTE # MODEL m {\n r # }\n { # {\n}'],
    ['a comment and a brace in the options', 'ROUTE r ( # )\n description = { a: ")" } ) {}'],
    ['another block on the same line', 'MODEL m {} ROUTE r {}'],
  ])('reads a header with %s', (_, source) => {
    expect(headers(source).pop()).toEqual(['ROUTE', null, 'r'])
  })

  it('takes a keyword in the place of a type or name for what it is', () => {
    expect(headers('PLUGIN ROUTE r {} SIGNAL ROUTE MODEL {} MODEL RECIPE {}')).toEqual([
      ['PLUGIN', 'r', 'ROUTE'],
      ['SIGNAL', 'ROUTE', 'MODEL'],
      ['MODEL', null, 'RECIPE'],
    ])
  })

  it.each([
    ['a comment', '# ROUTE r {}\n'],
    ['a string that spans lines', 'SIGNAL keyword k {\n  note: "\nROUTE r {\n}\n"\n}\n'],
    ['a string with an escaped quote', 'SIGNAL keyword k { note: "\\"\nROUTE r {}\n" }'],
    ['a nested block', 'RECIPE office {\nROUTE r {}\n}\n'],
    ['a longer identifier', 'ROUTE-r {} ROUTES r {} MY_ROUTE r {}'],
    ['a header with a number for a name', 'ROUTE 1r {}'],
    ['a header with a non-breaking space for whitespace', 'ROUTE\u00a0r {}'],
    ['a header without a name', 'ROUTE {}'],
    ['a block that does not close', 'ROUTE r {\n  PRIORITY 1\n'],
  ])('does not find a route in %s', (_, source) => {
    expect(headers(source).filter(([keyword]) => keyword === 'ROUTE')).toEqual([])
  })

  it('reads past a string of many megabytes', () => {
    const source = `ROUTE a (description = "${'x'.repeat(2 ** 24)}") {}\nROUTE b {}`
    expect(headers(source)).toEqual([
      ['ROUTE', null, 'a'],
      ['ROUTE', null, 'b'],
    ])
  })

  it('finds the blocks around a syntax error', () => {
    const source = 'MODEL a {}\n} ROUTE ( { MODEL b {} }\n\u00a0! SIGNAL k {}\nMODEL c {}\n'
    expect(headers(source)).toEqual([
      ['MODEL', null, 'a'],
      ['MODEL', null, 'c'],
    ])
  })
})
