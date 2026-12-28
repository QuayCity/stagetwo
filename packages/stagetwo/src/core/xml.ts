// Enough XML for the settings files the readers meet: TeamCity's build types and Jenkins' config.xml.

export type El = { name: string; attrs: Record<string, string>; children: El[]; text: string; line: number }

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? m),
  )

/**
 * Elements, attributes, text, entities, CDATA.
 * ponytail: no namespaces or DTDs; neither TeamCity nor Jenkins writes them in these files.
 */
export function readXml(text: string): El | undefined {
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g
  const root: El = { name: '', attrs: {}, children: [], text: '', line: 1 }
  const stack = [root]
  let last = 0
  let line = 1
  for (const m of text.matchAll(re)) {
    const top = stack.at(-1)!
    top.text += decode(text.slice(last, m.index))
    line += (text.slice(last, m.index + m[0].length).match(/\n/g) ?? []).length
    last = m.index + m[0].length
    if (m[1] !== undefined) top.text += m[1]
    if (!m[3]) continue
    if (m[2]) {
      if (stack.length > 1) stack.pop()
      continue
    }
    const attrs: Record<string, string> = {}
    for (const a of m[4].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3])
    const el: El = { name: m[3], attrs, children: [], text: '', line: line - (m[0].match(/\n/g) ?? []).length }
    top.children.push(el)
    if (!m[5]) stack.push(el)
  }
  return root.children[0]
}

export const kids = (e: El | undefined, name: string) => e?.children.filter((c) => c.name === name) ?? []
export const kid = (e: El | undefined, name: string) => kids(e, name)[0]

/** Text for an XML attribute or element. */
export const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;')
