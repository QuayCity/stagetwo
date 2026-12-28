// Writes YAML for the pipeline files. Only our own data goes through it, so it is small: keys in
// the order given, block scalars for text with line breaks, quotes only where YAML would read the
// value as something else. A key '#' on an object is written as comment lines above it.

export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml | undefined }

/** Characters a plain scalar may not start with. */
const INDICATOR = /^[-?:,[\]{}#&*!|>'"%@`\s]/
const RESERVED = /^(?:true|false|yes|no|on|off|y|n|null|~)$/i
const NUMBER = /^[-+]?(?:\d[\d_]*(?:\.\d*)?(?:e[-+]?\d+)?|\.\d+|0x[\da-f]+|0o[0-7]+|\.inf|\.nan)$/i

export function scalar(s: string): string {
  const plain = s !== '' && !INDICATOR.test(s) && !/\s$|[\n\r\t]|: | #|:$/.test(s) && !RESERVED.test(s) && !NUMBER.test(s)
  if (plain) return s
  return `'${s.replace(/'/g, "''")}'`
}

const key = (k: string) => (/^[A-Za-z_][\w.-]*$/.test(k) ? k : scalar(k))

function comment(text: string, pad: string): string {
  return text.split('\n').map((l) => `${pad}#${l ? ' ' + l : ''}\n`).join('')
}

function block(s: string, pad: string): string {
  const chomp = s.endsWith('\n') ? '' : '-'
  // An indentation indicator is needed when the text itself starts with spaces.
  const indicator = /^[ \t]/.test(s) ? '2' : ''
  return `|${indicator}${chomp}\n` + s.replace(/\n$/, '').split('\n').map((l) => (l ? pad + l : '')).join('\n') + '\n'
}

function value(v: Yaml, pad: string): string {
  if (typeof v === 'string') return v.includes('\n') ? ' ' + block(v, pad) : ` ${scalar(v)}\n`
  if (typeof v === 'number' || typeof v === 'boolean') return ` ${v}\n`
  if (v === null) return '\n' // `push:` alone
  if (Array.isArray(v)) return v.length ? '\n' + list(v, pad) : ' []\n'
  const keys = Object.keys(v).filter((k) => k !== '#' && v[k] !== undefined)
  return keys.length ? '\n' + map(v, pad) : ' {}\n'
}

function list(items: Yaml[], pad: string): string {
  let out = ''
  for (const item of items) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const note = item['#']
      if (typeof note === 'string') out += comment(note, pad)
      const body = map(item, pad + '  ')
      out += body ? `${pad}- ${body.slice(pad.length + 2)}` : `${pad}- {}\n`
    } else out += `${pad}-${value(item, pad + '  ')}`
  }
  return out
}

function map(m: { [key: string]: Yaml | undefined }, pad: string): string {
  let out = ''
  for (const [k, v] of Object.entries(m)) {
    if (k === '#' || v === undefined) continue
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof v['#'] === 'string') out += comment(v['#'], pad)
    out += `${pad}${key(k)}:${value(v, pad + '  ')}`
  }
  return out
}

/** A whole document; `header` becomes comment lines at the top. */
export function yaml(doc: { [key: string]: Yaml | undefined }, header?: string): string {
  return (header ? comment(header, '') : '') + map(doc, '')
}
