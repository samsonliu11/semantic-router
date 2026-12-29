// Finds the blocks of a DSL program where the Go parser finds them: the tokens are those of
// dslLexer (pkg/dsl/parser.go) and the headers those of the raw*Decl types (pkg/dsl/ast.go).

export type TokenKind = 'number' | 'string' | 'ident' | 'symbol'

export interface Token {
  kind: TokenKind
  text: string
  start: number
  end: number
}

export interface DslBlock {
  keyword: string
  // The type of a signal or plugin, or the kind of a projection.
  type: string | null
  name: string | null
  // Offsets of the keyword and of the block's own braces.
  start: number
  open: number
  close: number
}

// Comment or whitespace, number, start of a string, ident, or any other character. Go's \s is
// narrower than JavaScript's: a non-breaking space, for one, is not whitespace.
const TOKEN = /(#[^\n]*|[\t\n\f\r ]+)|([+-]?\d+(?:\.\d+)?)|(")|([A-Za-z_][\w\-./]*)|[^]/y

/** The first token at or after `from` that is not whitespace or a comment. */
export function nextToken(source: string, from: number): Token | null {
  TOKEN.lastIndex = from
  let match = TOKEN.exec(source)
  while (match?.[1]) match = TOKEN.exec(source)
  if (!match) return null
  const kind = match[2] ? 'number' : match[3] ? 'string' : match[4] ? 'ident' : 'symbol'
  const start = match.index
  const end = kind === 'string' ? stringEnd(source, start) : TOKEN.lastIndex
  return { kind, text: source.slice(start, end), start, end }
}

/**
 * End of the string that opens at `from`. A backslash escapes the next character. As in pkg/dsl's
 * block splitter, an unterminated string runs to the end of the source.
 */
function stringEnd(source: string, from: number): number {
  let i = from + 1
  while (i < source.length && source[i] !== '"') i += source[i] === '\\' ? 2 : 1
  return Math.min(i + 1, source.length)
}

/**
 * Index of the `}` that closes the first `{` at or after `from`, or -1 when that block does not
 * close. As in the DSL lexer (pkg/dsl/parser.go), braces in strings and # line comments are not
 * structural.
 */
function findBlockClose(src: string, from: number): number {
  let depth = 0
  for (let i = from; i < src.length; i++) {
    switch (src[i]) {
      case '"':
        i = stringEnd(src, i) - 1
        break
      case '#':
        while (i < src.length && src[i] !== '\n') i++
        break
      case '{':
        depth++
        break
      case '}':
        depth--
        if (depth === 0) return i
    }
  }
  return -1
}

type HeaderPart = 'type' | 'name' | 'options'

// What each declaration has between its keyword and its opening brace.
const HEADERS = new Map<string, HeaderPart[]>([
  ['ROUTING', []],
  ['ENTRYPOINT', []],
  ['RECIPE', ['name', 'options']],
  ['SIGNAL', ['type', 'name']],
  ['PROJECTION', ['type', 'name']],
  ['ROUTE', ['name', 'options']],
  ['DECISION_TREE', ['name']],
  ['MODEL', ['name']],
  ['PLUGIN', ['name', 'type']],
  ['TEST', ['name']],
])

/**
 * The top-level blocks of a program, in source order. Text that is not a declaration is skipped,
 * so a syntax error does not hide the blocks around it. A block that does not close ends the list.
 */
export function listBlocks(source: string): DslBlock[] {
  const blocks: DslBlock[] = []
  let token = nextToken(source, 0)
  while (token) {
    const header = readHeader(source, token)
    const open = header?.open ?? (token.text === '{' ? token.start : -1)
    let end = token.end
    if (open >= 0) {
      const close = findBlockClose(source, open)
      if (close < 0) break
      if (header) blocks.push({ ...header, close })
      end = close + 1
    }
    token = nextToken(source, end)
  }
  return blocks
}

function readHeader(source: string, keyword: Token): Omit<DslBlock, 'close'> | null {
  const parts = HEADERS.get(keyword.text)
  if (!parts) return null
  let type: string | null = null
  let name: string | null = null
  let token = nextToken(source, keyword.end)
  for (const part of parts) {
    if (part === 'options') {
      if (token?.text === '(') token = tokenAfterOptions(source, token)
      continue
    }
    if (token?.kind === 'ident') {
      if (part === 'type') type = token.text
      else name = token.text
    } else if (token?.kind === 'string' && part === 'name') {
      name = unquoteDslString(token.text)
    } else {
      return null
    }
    token = nextToken(source, token.end)
  }
  if (token?.text !== '{') return null
  return { keyword: keyword.text, type, name, start: keyword.start, open: token.start }
}

// Option values hold no parentheses, so the next one closes the list.
function tokenAfterOptions(source: string, open: Token): Token | null {
  let token = nextToken(source, open.end)
  while (token && token.text !== '(' && token.text !== ')') token = nextToken(source, token.end)
  return token?.text === ')' ? nextToken(source, token.end) : null
}

const HEX = '[0-9a-fA-F]'
// The text of a double-quoted Go string. \u and \U name a Unicode code point, not a surrogate.
const GO_STRING = new RegExp(
  String.raw`^(?:[^\\\n]|\\(?:[abfnrtv\\"]|[0-3][0-7]{2}|x${HEX}{2}|(?:u|U0000)(?![dD][89a-fA-F])${HEX}{4}|U00(?:0[1-9a-fA-F]|10)${HEX}{4}))*$`,
)
const SHORT_ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  '"': '"',
}

/**
 * The value of a string literal as unquote (pkg/dsl/parser.go) reads it: a literal that is not a
 * valid Go string stands for its text as written. Null when \x or octal escapes give bytes that
 * are not UTF-8, which the compiler's JSON cannot represent.
 */
export function unquoteDslString(literal: string): string | null {
  const text = literal.slice(1, -1)
  if (!text.includes('\\') || !GO_STRING.test(text)) return text
  // \x and octal escapes are bytes, so percent-encode everything and decode it as UTF-8.
  const encoded = text.replace(
    /\\x(..)|\\([0-7]{3})|\\u(.{4})|\\U(.{8})|\\(.)|[^\\]+/g,
    (plain, hex?: string, octal?: string, u4?: string, u8?: string, short?: string) => {
      if (hex) return `%${hex}`
      if (octal) return `%${parseInt(octal, 8).toString(16).padStart(2, '0')}`
      const codePoint = u4 ?? u8
      if (codePoint) return encodeURIComponent(String.fromCodePoint(parseInt(codePoint, 16)))
      return encodeURIComponent(short ? SHORT_ESCAPES[short] : plain)
    },
  )
  try {
    return decodeURIComponent(encoded)
  } catch {
    return null
  }
}
