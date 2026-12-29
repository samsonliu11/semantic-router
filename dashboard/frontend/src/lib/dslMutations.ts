/**
 * DSL Text-Level Mutations
 *
 * Pure functions that operate on DSL source text to add, update, and delete
 * entities (models, signals, routes, plugins). These work by finding
 * the relevant block in the DSL text by the rules of the DSL parser (dslBlocks.ts),
 * then performing surgical string replacements.
 *
 * After each mutation, the caller should call parseAST() to refresh the AST.
 */

import type { BoolExprNode, DSLFieldObject, DSLFieldValue } from '@/types/dsl'

import { listBlocks, type DslBlock } from './dslBlocks'
import { keepRouteSettingsOutsideForm } from './dslRouteBlock'

// ---------- Block finding ----------

interface BlockSpan {
  start: number  // char index of block start, including its indentation
  open: number   // char index of its opening brace
  end: number    // char index after closing brace + newline
  body: string   // the full block text
}

// The block with the indentation before it and the line breaks after it.
function blockSpan(src: string, block: DslBlock): BlockSpan {
  let start = block.start
  while (src[start - 1] === ' ' || src[start - 1] === '\t') start--
  // Another block can end on the same line.
  if (start > 0 && src[start - 1] !== '\n') start = block.start
  let end = block.close + 1
  while (end < src.length && (src[end] === '\n' || src[end] === '\r')) {
    end++
  }
  return { start, open: block.open, end, body: src.slice(start, end) }
}

/**
 * Find a top-level DSL block by construct + name.
 * E.g., findBlock(src, 'SIGNAL', 'keyword', 'urgent_request')
 *       findBlock(src, 'ROUTE', null, 'math_decision')
 */
export function findBlock(
  src: string,
  construct: 'MODEL' | 'SIGNAL' | 'ROUTE' | 'PLUGIN' | 'PROJECTION',
  subType: string | null,
  name: string,
): BlockSpan | null {
  const block = listBlocks(src).find(
    (candidate) =>
      candidate.keyword === construct && candidate.type === subType && candidate.name === name,
  )
  return block ? blockSpan(src, block) : null
}

// The removed span ends with its line breaks, so only those before it can add up to blank lines.
function removeBlock(src: string, block: BlockSpan): string {
  return src.slice(0, block.start).replace(/(\r?\n){3,}$/, '$1$1') + src.slice(block.end)
}

/**
 * Insert a block after the last block of the first construct that the source has, or return null
 * when it has none of them.
 */
function insertAfterLastBlock(src: string, constructs: string[], newBlock: string): string | null {
  const blocks = listBlocks(src)
  for (const construct of constructs) {
    const last = blocks.filter((block) => block.keyword === construct).pop()
    if (last) {
      const { end } = blockSpan(src, last)
      return src.slice(0, end) + '\n' + newBlock + src.slice(end)
    }
  }
  return null
}

function insertAtTop(src: string, newBlock: string): string {
  const firstNonCommentLine = findFirstNonCommentLine(src)
  const comments = src.slice(0, firstNonCommentLine)
  // A recipe body can end in a comment that has no line break of its own.
  const separator = comments && !comments.endsWith('\n') ? '\n' : ''
  return comments + separator + newBlock + '\n' + src.slice(firstNonCommentLine)
}

// ---------- Model mutations ----------

/**
 * Update a top-level MODEL declaration's fields.
 */
export function updateModel(
  src: string,
  name: string,
  fields: DSLFieldObject,
): string {
  const block = findBlock(src, 'MODEL', null, name)
  if (!block) return src

  const body = serializeFields(fields)
  const newBlock = `MODEL ${formatDslName(name)} {\n${body}\n}\n`
  return src.slice(0, block.start) + newBlock + src.slice(block.end)
}

/**
 * Add a new top-level MODEL declaration.
 */
export function addModel(
  src: string,
  name: string,
  fields: DSLFieldObject,
): string {
  const body = serializeFields(fields)
  const newBlock = `MODEL ${formatDslName(name)} {\n${body}\n}\n`

  return insertAfterLastBlock(src, ['MODEL', 'SIGNAL'], newBlock) ?? insertAtTop(src, newBlock)
}

/**
 * Delete a top-level MODEL declaration.
 */
export function deleteModel(src: string, name: string): string {
  const block = findBlock(src, 'MODEL', null, name)
  if (!block) return src
  return removeBlock(src, block)
}

// ---------- Signal mutations ----------

// JSON string escapes are a subset of the Go escapes the DSL parser unquotes.
export function quoteDSLString(value: string): string {
  return JSON.stringify(value)
}

/**
 * Serialize a signal's fields to DSL block body text.
 * Supports recursive indentation to match Go decompiler output format.
 */
export function serializeFields(fields: DSLFieldObject, indent = '  ', opts?: { blankLineBefore?: boolean }): string {
  const lines: string[] = []
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined && v !== null) as Array<[string, DSLFieldValue]>
  for (const [key, value] of entries) {
    const serialized = serializeValue(value, indent)
    // Add blank line before nested object blocks (matches Go decompiler)
    if (opts?.blankLineBefore && typeof value === 'object' && !Array.isArray(value) && value !== null) {
      lines.push('')
    }
    lines.push(`${indent}${key}: ${serialized}`)
  }
  return lines.join('\n')
}

/**
 * Count the number of leaf (non-object) fields in an object, recursively.
 */
function countLeafFields(obj: DSLFieldObject): number {
  let count = 0
  for (const v of Object.values(obj)) {
    if (v === undefined || v === null) continue
    if (isDSLFieldObject(v)) {
      count += countLeafFields(v)
    } else {
      count++
    }
  }
  return count
}

function serializeValue(value: DSLFieldValue, currentIndent = '  '): string {
  if (typeof value === 'string') return quoteDSLString(value)
  if (typeof value === 'number') return formatDslNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const simple = value.every(v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    if (simple) {
      return `[${value.map(v => serializeValue(v, currentIndent)).join(', ')}]`
    }
    const childIndent = currentIndent + '  '
    const items = value.map(v => `${childIndent}${serializeValue(v, childIndent)}`).join(',\n')
    return `[\n${items}\n${currentIndent}]`
  }
  if (isDSLFieldObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null) as Array<[string, DSLFieldValue]>
    if (entries.length === 0) return '{}'
    // Inline small flat objects (≤3 leaf fields, all primitive) — matches Go decompiler style
    const leafCount = countLeafFields(value)
    const allPrimitive = entries.every(([, v]) => typeof v !== 'object' || v === null)
    if (allPrimitive && leafCount <= 3) {
      const parts = entries.map(([k, v]) => `${k}: ${serializeValue(v, currentIndent)}`)
      return `{ ${parts.join(', ')} }`
    }
    // Multi-line nested object
    const childIndent = currentIndent + '  '
    const inner = serializeFields(value, childIndent)
    if (!inner.trim()) return '{}'
    return `{\n${inner}\n${currentIndent}}`
  }
  return String(value)
}

/**
 * Update a signal's fields in DSL source.
 * Replaces the entire block body with new field values.
 */
export function updateSignal(
  src: string,
  signalType: string,
  name: string,
  fields: DSLFieldObject,
): string {
  const block = findBlock(src, 'SIGNAL', signalType, name)
  if (!block) return src

  const body = serializeFields(fields)
  const newBlock = `SIGNAL ${signalType} ${formatDslName(name)} {\n${body}\n}\n`

  return src.slice(0, block.start) + newBlock + src.slice(block.end)
}

/**
 * Add a new signal to the DSL source.
 * Inserts after the last existing SIGNAL block, or at the top if none exist.
 */
export function addSignal(
  src: string,
  signalType: string,
  name: string,
  fields: DSLFieldObject,
): string {
  const body = serializeFields(fields)
  const newBlock = `SIGNAL ${signalType} ${formatDslName(name)} {\n${body}\n}\n`

  return insertAfterLastBlock(src, ['SIGNAL'], newBlock) ?? insertAtTop(src, newBlock)
}

/**
 * Delete a signal from the DSL source.
 */
export function deleteSignal(src: string, signalType: string, name: string): string {
  const block = findBlock(src, 'SIGNAL', signalType, name)
  if (!block) return src
  return removeBlock(src, block)
}

function buildNamedBlock(
  header: string,
  fields: DSLFieldObject,
): string {
  const body = serializeFields(fields)
  return `${header} {\n${body}\n}\n`
}

export function updateProjectionPartition(
  src: string,
  name: string,
  fields: DSLFieldObject,
): string {
  const block = findBlock(src, 'PROJECTION', 'partition', name)
  if (!block) return src
  const newBlock = buildNamedBlock(`PROJECTION partition ${formatDslName(name)}`, fields)
  return src.slice(0, block.start) + newBlock + src.slice(block.end)
}

export function addProjectionPartition(
  src: string,
  name: string,
  fields: DSLFieldObject,
): string {
  const newBlock = buildNamedBlock(`PROJECTION partition ${formatDslName(name)}`, fields)
  return insertAfterLastBlock(src, ['PROJECTION', 'SIGNAL'], newBlock) ?? insertAtTop(src, newBlock)
}

export function deleteProjectionPartition(src: string, name: string): string {
  const block = findBlock(src, 'PROJECTION', 'partition', name)
  if (!block) return src
  return removeBlock(src, block)
}

export function updateProjection(
  src: string,
  kind: 'partition' | 'score' | 'mapping',
  name: string,
  fields: DSLFieldObject,
): string {
  const block = findBlock(src, 'PROJECTION', kind, name)
  if (!block) return src
  const newBlock = buildNamedBlock(`PROJECTION ${kind} ${formatDslName(name)}`, fields)
  return src.slice(0, block.start) + newBlock + src.slice(block.end)
}

export function addProjection(
  src: string,
  kind: 'partition' | 'score' | 'mapping',
  name: string,
  fields: DSLFieldObject,
): string {
  const newBlock = buildNamedBlock(`PROJECTION ${kind} ${formatDslName(name)}`, fields)
  return insertAfterLastBlock(src, ['PROJECTION', 'SIGNAL'], newBlock) ?? insertAtTop(src, newBlock)
}

export function deleteProjection(
  src: string,
  kind: 'partition' | 'score' | 'mapping',
  name: string,
): string {
  const block = findBlock(src, 'PROJECTION', kind, name)
  if (!block) return src
  return removeBlock(src, block)
}

/**
 * Update a plugin declaration's fields.
 */
export function updatePlugin(
  src: string,
  name: string,
  pluginType: string,
  fields: DSLFieldObject,
): string {
  const block = findBlock(src, 'PLUGIN', pluginType, name)
  if (!block) return src

  const body = serializeFields(fields)
  const newBlock = `PLUGIN ${formatDslName(name)} ${pluginType} {\n${body}\n}\n`
  return src.slice(0, block.start) + newBlock + src.slice(block.end)
}

/**
 * Add a new plugin declaration.
 */
export function addPlugin(
  src: string,
  name: string,
  pluginType: string,
  fields: DSLFieldObject,
): string {
  const body = serializeFields(fields)
  const newBlock = `PLUGIN ${formatDslName(name)} ${pluginType} {\n${body}\n}\n`

  return insertAfterLastBlock(src, ['PLUGIN', 'SIGNAL'], newBlock) ?? src + '\n' + newBlock
}

/**
 * Delete a plugin declaration.
 */
export function deletePlugin(src: string, name: string, pluginType: string): string {
  const block = findBlock(src, 'PLUGIN', pluginType, name)
  if (!block) return src
  return removeBlock(src, block)
}

/**
 * Delete a route declaration.
 */
export function deleteRoute(src: string, name: string): string {
  const block = findBlock(src, 'ROUTE', null, name)
  if (!block) return src
  return removeBlock(src, block)
}

// ---------- Route mutations ----------

export interface RouteModelInput {
  model: string
  reasoning?: boolean
  effort?: string
  mode?: string
  lora?: string
  paramSize?: string
  weight?: number
  reasoningFamily?: string
}

export interface RouteAlgoInput {
  algoType: string
  fields: DSLFieldObject
}

export interface RoutePluginInput {
  name: string
  fields?: DSLFieldObject
}

export interface RouteInput {
  description?: string
  priority: number
  when?: string            // raw WHEN expression text, e.g. "domain(\"math\") AND complexity(\"hard\")"
  models: RouteModelInput[]
  algorithm?: RouteAlgoInput
  plugins: RoutePluginInput[]
}

/** One model of a MODEL statement. The saved route and the route preview both write it. */
export function serializeModelRef(m: RouteModelInput): string {
  const attrs: string[] = []
  if (m.mode) attrs.push(`mode = ${quoteDSLString(m.mode)}`)
  if (m.reasoning !== undefined) attrs.push(`reasoning = ${m.reasoning}`)
  if (m.effort) attrs.push(`effort = ${quoteDSLString(m.effort)}`)
  if (m.lora) attrs.push(`lora = ${quoteDSLString(m.lora)}`)
  if (m.paramSize) attrs.push(`param_size = ${quoteDSLString(m.paramSize)}`)
  if (m.weight !== undefined) attrs.push(`weight = ${formatDslNumber(m.weight)}`)
  if (m.reasoningFamily) attrs.push(`reasoning_family = ${quoteDSLString(m.reasoningFamily)}`)
  const attrStr = attrs.length > 0 ? ` (${attrs.join(', ')})` : ''
  return `${quoteDSLString(m.model)}${attrStr}`
}

function serializeRouteBody(input: RouteInput): string {
  const lines: string[] = []

  // Priority
  lines.push(`  PRIORITY ${input.priority}`)
  lines.push('')

  // WHEN
  if (input.when && input.when.trim()) {
    lines.push(`  WHEN ${input.when.trim()}`)
    lines.push('')
  }

  // Models
  if (input.models.length > 0) {
    const modelParts = input.models.map(serializeModelRef)
    if (modelParts.length === 1) {
      lines.push(`  MODEL ${modelParts[0]}`)
    } else {
      lines.push(`  MODEL ${modelParts.join(',\n        ')}`)
    }
    lines.push('')
  }

  // Algorithm
  if (input.algorithm && input.algorithm.algoType) {
    const algoFields = serializeFields(input.algorithm.fields, '    ')
    if (algoFields.trim()) {
      lines.push(`  ALGORITHM ${input.algorithm.algoType} {`)
      lines.push(algoFields)
      lines.push(`  }`)
    } else {
      lines.push(`  ALGORITHM ${input.algorithm.algoType} {}`)
    }
    lines.push('')
  }

  // Plugins
  for (const p of input.plugins) {
    if (p.fields && Object.keys(p.fields).length > 0) {
      const pluginFields = serializeFields(p.fields, '    ')
      lines.push(`  PLUGIN ${formatDslName(p.name)} {`)
      lines.push(pluginFields)
      lines.push(`  }`)
    } else {
      lines.push(`  PLUGIN ${formatDslName(p.name)}`)
    }
  }

  return lines.join('\n')
}

/**
 * Update a route's content in DSL source.
 */
export function updateRoute(
  src: string,
  name: string,
  input: RouteInput,
): string {
  const block = findBlock(src, 'ROUTE', null, name)
  if (!block) return src

  const descPart = input.description ? ` (description = ${quoteDSLString(input.description)})` : ''
  const body = serializeRouteBody(input)
  const newBlock = `ROUTE ${formatDslName(name)}${descPart} {\n${body}\n}\n`
  const savedBlock = keepRouteSettingsOutsideForm(block.body, newBlock)
  return src.slice(0, block.start) + savedBlock + src.slice(block.end)
}

/**
 * Add a new route to the DSL source.
 * Inserts after the last existing ROUTE block, or after signals if none exist.
 */
export function addRoute(
  src: string,
  name: string,
  input: RouteInput,
): string {
  const descPart = input.description ? ` (description = ${quoteDSLString(input.description)})` : ''
  const body = serializeRouteBody(input)
  const newBlock = `ROUTE ${formatDslName(name)}${descPart} {\n${body}\n}\n`

  return insertAfterLastBlock(src, ['ROUTE', 'SIGNAL'], newBlock) ?? src + '\n' + newBlock
}

/**
 * Serialize a BoolExprNode back to DSL text.
 */
export function serializeBoolExpr(expr: BoolExprNode | null): string {
  if (!expr) return ''
  const type = expr.type
  switch (type) {
    case 'signal_ref':
      return formatSignalRef(expr.signalType, expr.signalName, expr.fields)
    case 'and':
      return `${serializeBoolExpr(expr.left)} AND ${serializeBoolExpr(expr.right)}`
    case 'or':
      return `(${serializeBoolExpr(expr.left)} OR ${serializeBoolExpr(expr.right)})`
    case 'not': {
      const operand = serializeBoolExpr(expr.expr)
      // NOT binds tighter than AND, so an AND operand keeps its parentheses.
      return expr.expr.type === 'and' ? `NOT (${operand})` : `NOT ${operand}`
    }
    default:
      return ''
  }
}

// The compiler AST and the visual rule tree use the same inline DSL syntax.
export function formatSignalRef(
  signalType: string,
  signalName: string,
  fields: Record<string, unknown> = {},
): string {
  return `${signalType}(${[quoteDSLString(signalName), ...inlineFieldEntries(fields)].join(', ')})`
}

function inlineFieldEntries(fields: object): string[] {
  return Object.entries(fields).flatMap(([key, value]) =>
    value === undefined || value === null ? [] : [`${key}: ${serializeInlineValue(value)}`],
  )
}

function serializeInlineValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(serializeInlineValue).join(', ')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${inlineFieldEntries(value).join(', ')}}`
  }
  if (typeof value === 'number') return formatDslNumber(value)
  return typeof value === 'string' ? quoteDSLString(value) : String(value)
}

// The DSL lexer has no exponent form (1e-7 is written as 0.0000001) and reads a
// number without a point as int64, so whole numbers beyond that range keep ".0".
function formatDslNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new TypeError(`Cannot serialize a non-finite DSL number: ${value}`)
  }
  const [mantissa, exponent] = String(value).split('e')
  const floatSuffix = Math.abs(value) >= 2 ** 63 ? '.0' : ''
  if (exponent === undefined) return mantissa + floatSuffix
  const sign = value < 0 ? '-' : ''
  const digits = mantissa.replace(/[-.]/g, '')
  const integerDigits = Number(exponent) + 1
  return integerDigits > 0
    ? sign + digits.padEnd(integerDigits, '0') + floatSuffix
    : `${sign}0.${'0'.repeat(-integerDigits)}${digits}`
}

function isDSLFieldObject(value: DSLFieldValue): value is DSLFieldObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Rename an entity (signal, plugin, backend).
 * Finds the block and replaces the old name with the new name in the header.
 */
export function renameSignal(
  src: string,
  signalType: string,
  oldName: string,
  newName: string,
): string {
  const block = findBlock(src, 'SIGNAL', signalType, oldName)
  if (!block) return src

  return `${src.slice(0, block.start)}SIGNAL ${signalType} ${formatDslName(newName)} ${src.slice(block.open)}`
}

// ---------- Helpers ----------

// Bare names must match the DSL lexer's Ident token; anything else is quoted.
export function formatDslName(name: string): string {
  return /^[A-Za-z_][\w\-./]*$/.test(name) ? name : quoteDSLString(name)
}

function findFirstNonCommentLine(src: string): number {
  const lines = src.split('\n')
  let offset = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      offset += line.length + 1
    } else {
      break
    }
  }
  return offset
}

export type {
  AlgorithmType,
  FieldSchema,
  SignalType,
} from './dslSchemas'
export {
  ALGORITHM_DESCRIPTIONS,
  ALGORITHM_TYPES,
  BACKEND_TYPES,
  getAlgorithmFieldSchema,
  getPluginFieldSchema,
  getSignalFieldSchema,
  PLUGIN_DESCRIPTIONS,
  PLUGIN_TYPES,
  SIGNAL_TYPES,
} from './dslSchemas'
