// Reads the Groovy that pipeline files are written in, far enough for the DSL: blocks
// (`stage('Build') { … }`), calls with positional and named arguments (`sh script: 'x', label: 'y'`),
// assignments (`FOO = credentials('id')`), strings, lists and maps. Real code (if, for, def,
// closures with parameters, operators) is not interpreted: such a statement comes back as a node
// named '?' holding its source text, so the caller can keep it verbatim and say so.

export type Value =
  | { str: string; q: 'single' | 'double' }
  | { num: string }
  | { id: string }
  | { call: string; args: Args; body?: Node[] }
  | { list: Value[] }
  | { map: Record<string, Value> }
  /** anything else, as written */
  | { raw: string }

export type Args = { pos: Value[]; named: Record<string, Value> }

export type Node = {
  /** the statement's (dotted) name; '?' when it is code this reader does not follow */
  name: string
  args: Args
  /** `name = value` */
  assign?: Value
  body?: Node[]
  /** 1-based line in the file */
  line: number
  /** the statement's source text, for markers */
  text: string
}

type Tok = { t: 'id' | 'str' | 'num' | 'p' | 'nl'; v: string; q?: 'single' | 'double'; line: number; start: number; end: number }

/** Common leading whitespace off every line, and the first and last line when blank (Groovy's stripIndent). */
export function dedent(s: string): string {
  const lines = s.replace(/^[ \t]*\r?\n/, '').replace(/\r?\n[ \t]*$/, '').split(/\r?\n/)
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length))
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n')
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '\\': '\\', "'": "'", '"': '"', $: '\\$' }

/** kotlin: triple-quoted strings are raw (no escapes), as in Kotlin; the rest reads the same. */
export function tokenize(src: string, kotlin = false): Tok[] {
  const toks: Tok[] = []
  let i = 0
  let line = 1
  const n = src.length
  while (i < n) {
    const c = src[i]
    const start = i
    const startLine = line
    if (c === '\n') {
      toks.push({ t: 'nl', v: '\n', line, start, end: i + 1 })
      line++
      i++
    } else if (c === ' ' || c === '\t' || c === '\r' || c === '\f') i++
    else if (c === '\\' && src[i + 1] === '\n') i += 2, line++ // line continuation
    else if (c === '/' && src[i + 1] === '/') while (i < n && src[i] !== '\n') i++
    else if (c === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2)
      const stop = close < 0 ? n : close + 2
      for (; i < stop; i++) if (src[i] === '\n') line++
    } else if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i)
      const quote = triple ? c.repeat(3) : c
      i += quote.length
      let v = ''
      let depth = 0 // inside ${ … } of a GString, quotes do not end the string
      while (i < n) {
        if (depth === 0 && src.startsWith(quote, i)) break
        const ch = src[i]
        if (ch === '\\' && i + 1 < n && !(kotlin && triple)) {
          const e = src[i + 1]
          // In a GString \$ keeps a literal $; we mark it so the reader can tell it from ${…}.
          v += ESCAPES[e] ?? (e === '\n' ? '' : '\\' + e)
          if (e === '\n') line++
          i += 2
          continue
        }
        if (c === '"' && ch === '$' && src[i + 1] === '{') depth++
        else if (depth > 0 && ch === '}') depth--
        if (ch === '\n') {
          line++
          if (!triple && depth === 0) break // an unclosed one-line string: stop at the line end
        }
        v += ch
        i++
      }
      i = Math.min(n, i + quote.length)
      if (c === "'") v = v.replace(/\\\$/g, '$') // no interpolation in single quotes
      toks.push({ t: 'str', v: triple ? dedent(v) : v, q: c === '"' ? 'double' : 'single', line: startLine, start, end: i })
    } else if (/[A-Za-z_$]/.test(c)) {
      while (i < n && /[\w$]/.test(src[i])) i++
      toks.push({ t: 'id', v: src.slice(start, i), line, start, end: i })
    } else if (/[0-9]/.test(c)) {
      while (i < n && /[\w.]/.test(src[i])) i++
      toks.push({ t: 'num', v: src.slice(start, i), line, start, end: i })
    } else {
      toks.push({ t: 'p', v: c, line, start, end: i + 1 })
      i++
    }
  }
  return toks
}

const STRING_METHODS = new Set(['stripIndent', 'trim', 'stripMargin', 'trimIndent', 'trimMargin'])

/**
 * kotlin: also TeamCity's Kotlin DSL: raw triple-quoted strings, named arguments written `name = x`,
 * and blocks passed in brackets (`BuildType({ … })`).
 */
export function parse(src: string, opts: { kotlin?: boolean } = {}): Node[] {
  const kotlin = opts.kotlin ?? false
  const toks = tokenize(src, kotlin)
  let k = 0
  const peek = (o = 0): Tok | undefined => toks[k + o]
  const is = (v: string, o = 0) => {
    const t = peek(o)
    return !!t && t.t === 'p' && t.v === v
  }
  const skipNl = () => {
    while (peek()?.t === 'nl' || is(';')) k++
  }
  const endOf = (to: number) => toks[to - 1]?.end ?? src.length

  /** Skips one balanced bracket group or token; returns the index after it. */
  function skipBalanced(): void {
    const open = peek()
    if (open?.t === 'p' && '({['.includes(open.v)) {
      const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' }
      const stack = [pairs[open.v]]
      k++
      while (k < toks.length && stack.length) {
        const t = toks[k++]
        if (t.t !== 'p') continue
        if (pairs[t.v]) stack.push(pairs[t.v])
        else if (t.v === stack.at(-1)) stack.pop()
      }
    } else k++
  }

  /** The rest of the statement (to the line end, a `;` or the enclosing `}`), as raw text. */
  function restOfStatement(from: number): Node {
    while (k < toks.length && peek()!.t !== 'nl' && !is(';') && !is('}')) skipBalanced()
    // A statement that opens a block on the next line (`if (x)\n{`) takes the block too.
    return { name: '?', args: { pos: [], named: {} }, line: toks[from].line, text: src.slice(toks[from].start, endOf(k)) }
  }

  function value(stops: string[]): Value {
    const from = k
    const v = primary()
    // An operator after the value (`a + b`, `x ? y : z`): keep the whole expression as raw text.
    const t = peek()
    if (t && t.t !== 'nl' && !(t.t === 'p' && stops.includes(t.v))) {
      while (k < toks.length && peek()!.t !== 'nl' && !(peek()!.t === 'p' && stops.includes(peek()!.v))) skipBalanced()
      return { raw: src.slice(toks[from].start, endOf(k)) }
    }
    return v
  }

  function primary(): Value {
    const t = peek()
    if (!t) return { raw: '' }
    if (t.t === 'str') {
      k++
      // 'text'.stripIndent() and the like
      while (is('.') && peek(1)?.t === 'id' && STRING_METHODS.has(peek(1)!.v) && is('(', 2) && is(')', 3)) {
        const m = peek(1)!.v
        k += 4
        if (m === 'trim') t.v = t.v.trim()
        if (m === 'trimMargin') t.v = t.v.replace(/^[ \t]*\|/gm, '')
      }
      return { str: t.v, q: t.q! }
    }
    if (t.t === 'num') return k++, { num: t.v }
    if (t.t === 'id') {
      let name = t.v
      k++
      while (is('.') && peek(1)?.t === 'id') {
        name += '.' + peek(1)!.v
        k += 2
      }
      if (is('(')) {
        const args = argList(')')
        const body = is('{') ? block() : undefined
        return { call: name, args, ...(body ? { body } : {}) }
      }
      if (is('{')) return { call: name, args: { pos: [], named: {} }, body: block() }
      return { id: name }
    }
    if (is('[')) {
      k++
      const list: Value[] = []
      const map: Record<string, Value> = {}
      let isMap = false
      while (k < toks.length && !is(']')) {
        skipNl()
        if (is(']')) break
        if (is(':') && is(']', 1)) {
          isMap = true // [:] is an empty map
          k++
          continue
        }
        if ((peek()?.t === 'id' || peek()?.t === 'str') && is(':', 1)) {
          isMap = true
          const key = peek()!.v
          k += 2
          map[key] = value([',', ']'])
        } else list.push(value([',', ']']))
        skipNl()
        if (is(',')) k++
      }
      k++
      return isMap ? { map } : { list }
    }
    const from = k
    skipBalanced()
    return { raw: src.slice(toks[from].start, endOf(k)) }
  }

  /** `( … )` with positional and `name: value` arguments; k is at the opening bracket. */
  function argList(close: string): Args {
    const args: Args = { pos: [], named: {} }
    k++
    while (k < toks.length && !is(close)) {
      skipNl()
      if (is(close)) break
      if (((peek()?.t === 'id' || peek()?.t === 'str') && is(':', 1)) || (kotlin && peek()?.t === 'id' && is('=', 1) && !is('=', 2))) {
        const key = peek()!.v
        k += 2
        args.named[key] = value([',', close])
      } else args.pos.push(value([',', close]))
      skipNl()
      if (is(',')) k++
      else if (!is(close)) skipBalanced() // something unexpected: step over it
    }
    k++
    return args
  }

  /** Arguments without brackets, to the end of the line: `sh 'make'`, `sh script: 'x', label: 'y'`. */
  function bareArgs(): Args {
    const args: Args = { pos: [], named: {} }
    for (;;) {
      if ((peek()?.t === 'id' || peek()?.t === 'str') && is(':', 1)) {
        const key = peek()!.v
        k += 2
        args.named[key] = value([',', ';', '}'])
      } else args.pos.push(value([',', ';', '}', '{']))
      if (!is(',')) break
      k++
      skipNl()
    }
    return args
  }

  /** At a `{`: whether it opens `{ a, b -> …` */
  function closureParams(): boolean {
    let j = k + 1
    while (toks[j]?.t === 'id' || (toks[j]?.t === 'p' && toks[j].v === ',')) j++
    return j > k + 1 && toks[j]?.v === '-' && toks[j + 1]?.v === '>'
  }

  function block(): Node[] {
    k++ // {
    const nodes = statements()
    k++ // }
    return nodes
  }

  function statements(): Node[] {
    const nodes: Node[] = []
    for (;;) {
      skipNl()
      const t = peek()
      if (!t || is('}')) return nodes
      const from = k
      nodes.push(statement() ?? (k = from, restOfStatement(from)))
    }
  }

  /** One DSL statement, or undefined when it is code (k is then reset by the caller). */
  function statement(): Node | undefined {
    const from = k
    const t = peek()!
    if (t.t !== 'id' || CODE.has(t.v) || (kotlin && KOTLIN_CODE.has(t.v))) return undefined
    // Kotlin: `object Build : BuildType({ … })` becomes a node named 'object': args [Build], named type.
    if (kotlin && t.v === 'object' && peek(1)?.t === 'id' && is(':', 2) && peek(3)?.t === 'id' && is('(', 4) && is('{', 5)) {
      const node: Node = { name: 'object', args: { pos: [{ id: peek(1)!.v }], named: { type: { id: peek(3)!.v } } }, line: t.line, text: '' }
      k += 5
      node.body = block()
      if (is(')')) k++
      node.text = src.slice(toks[from].start, endOf(k))
      return node
    }
    let name = t.v
    k++
    while (is('.') && peek(1)?.t === 'id') {
      name += '.' + peek(1)!.v
      k += 2
    }
    const node: Node = { name, args: { pos: [], named: {} }, line: t.line, text: '' }
    if (is('=') && !is('=', 1)) {
      k++
      node.assign = value([';', '}'])
    } else {
      if (is('(')) node.args = argList(')')
      else if (peek() && peek()!.t !== 'nl' && !is('{') && !is('}') && !is(';')) node.args = bareArgs()
      // A block may follow on the same line, or on the next one (`stage('x')\n{`).
      if (peek()?.t === 'nl') {
        let j = k
        while (toks[j]?.t === 'nl') j++
        if (toks[j]?.t === 'p' && toks[j].v === '{') k = j
      }
      if (is('{')) {
        if (closureParams()) return undefined // `{ x -> … }`: code, not DSL
        node.body = block()
      }
    }
    // Anything left on the line means this was not a plain statement.
    if (peek() && peek()!.t !== 'nl' && !is(';') && !is('}')) return undefined
    node.text = src.slice(toks[from].start, endOf(k))
    return node
  }

  return statements()
}

/** Groovy keywords that start code, not DSL. */
const CODE = new Set(['if', 'else', 'for', 'while', 'switch', 'try', 'catch', 'finally', 'def', 'return', 'import', 'throw', 'void', 'String', 'int', 'boolean'])

/** Kotlin keywords that start code, in the Kotlin DSL. */
const KOTLIN_CODE = new Set(['val', 'var', 'fun', 'class', 'package', 'for', 'while', 'return'])

/** A string value's text, or undefined when the value is not a plain string. */
export const str = (v: Value | undefined): string | undefined => (v && 'str' in v ? v.str : undefined)
