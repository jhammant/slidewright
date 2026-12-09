import type { ReactNode } from 'react'

/** Claude replies in light Markdown. Bold, italic and code inside a line become real elements; everything
 * else stays as written. Only React nodes are built: no HTML from a reply is ever injected. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const pattern = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|(?<![*\w])\*([^*\s][^*\n]*)\*(?![*\w])/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push(text.slice(last, match.index))
    const key = match.index
    out.push(match[1] !== undefined ? <strong key={key}>{match[1]}</strong>
      : match[2] !== undefined ? <code key={key}>{match[2]}</code> : <em key={key}>{match[3]}</em>)
    last = match.index + match[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const bullet = /^\s*[-*•]\s+(.*)$/, numbered = /^\s*\d+[.)]\s+(.*)$/, heading = /^#{1,4}\s+(.*)$/

/** A reply as paragraphs, headings and lists. A reply still arriving may end mid-mark; that part shows as typed. */
export function Rich({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let para: string[] = [], items: string[] = [], ordered = false
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join('\n'))}</p>)
    if (items.length) {
      const rows = items.map((item, i) => <li key={i}>{inline(item)}</li>)
      blocks.push(ordered ? <ol key={blocks.length}>{rows}</ol> : <ul key={blocks.length}>{rows}</ul>)
    }
    para = []; items = []
  }
  for (const line of text.split('\n')) {
    const item = bullet.exec(line) ?? numbered.exec(line), title = heading.exec(line)
    if (item) {
      const isOrdered = !bullet.test(line)
      if (para.length || (items.length && ordered !== isOrdered)) flush()
      ordered = isOrdered
      items.push(item[1]!)
    } else if (title) { flush(); blocks.push(<p key={blocks.length}><strong>{inline(title[1]!)}</strong></p>) }
    else if (!line.trim()) flush()
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += ' ' + line.trim()
    else { if (items.length) flush(); para.push(line) }
  }
  flush()
  return <>{blocks}</>
}
