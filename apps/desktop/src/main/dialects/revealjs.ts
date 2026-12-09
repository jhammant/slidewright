import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { DeckDoc, lintSlides, type DeckFiles, type ElementInfo } from '@slidewright/core'
import type { Dialect } from '../../shared/dialect'
import shim from './reveal-runtime.js?raw'

const prefix = '<section class="slide" data-id="document">'
const hasClass = (node: ElementInfo, name: string) => node.attrs.class?.split(/\s+/).includes(name)
function* descendants(nodes: ElementInfo[]): Generator<ElementInfo> {
  for (const node of nodes) { yield node; yield* descendants(node.children) }
}

const openingTag = (html: string) => /^<[\w:-]+\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(html)![0]
function attribute(tag: string, name: string) {
  return [...tag.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)]
    .find(a => a[1]!.toLowerCase() === name)
}
// raw includes the leading space and preserves the original author's quoting.
function put(tag: string, name: string, raw: string) {
  const attr = attribute(tag, name)
  return attr ? tag.slice(0, attr.index) + raw + tag.slice(attr.index! + attr[0].length) : tag.slice(0, -1) + raw + '>'
}

// Core's HTML parser retains source offsets even when scripts contain literal HTML.
const documentNodes = (html: string) => [...descendants(DeckDoc.parse(prefix + html + '</section>').elements('document'))]
function revealContainer(nodes: ElementInfo[]) {
  const reveal = nodes.find(n => hasClass(n, 'reveal'))
  return reveal && [...descendants(reveal.children)].find(n => hasClass(n, 'slides'))
}
function inspect(html: string) {
  const nodes = documentNodes(html)
  const container = revealContainer(nodes)
  if (!container) throw new Error('Expected .reveal .slides inside index.html.')
  const offset = (n: ElementInfo) => n.range.start - prefix.length
  const raw = (n: ElementInfo) => html.slice(offset(n), n.range.end - prefix.length)
  const sections = container.children.filter(n => n.tag === 'section')
  const validId = (id: string | undefined): id is string => !!id && /^[a-z][a-z0-9-]*$/.test(id)
  const authoredIds = new Map<string, number>()
  for (const n of sections) {
    const id = n.attrs['data-id']
    if (id) authoredIds.set(id, (authoredIds.get(id) ?? 0) + 1)
  }
  const used = new Set([...authoredIds.keys(), ...sections.map(n => n.attrs['data-slidewright-id'])])
  const assigned = new Set<string>()
  const records = sections.map(n => {
    const original = raw(n)
    const authored = n.attrs['data-id']
    const alias = n.attrs['data-slidewright-id']
    const needsAlias = authored !== undefined && (!validId(authored) || authoredIds.get(authored) !== 1 || !!alias)
    let id = authored
    if (needsAlias) id = validId(alias) && !assigned.has(alias) && !authoredIds.has(alias) ? alias : undefined
    if (!id) {
      const stem = 'slide-' + createHash('sha256').update(original).digest('hex').slice(0, 12)
      id = stem
      for (let i = 2; used.has(id); i++) id = stem + '-' + i
      used.add(id)
    }
    assigned.add(id)
    // Keep the original opening tag verbatim for the inverse mapping.
    const opening = openingTag(original)
    const withId = needsAlias ? (id === alias ? opening : put(opening, 'data-slidewright-id', ' data-slidewright-id="' + id + '"')) :
      authored ? opening : put(opening, 'data-id', ' data-id="' + id + '"')
    let normalized = needsAlias ? put(put(withId, 'data-slidewright-id', ''), 'data-id', ' data-id="' + id + '"') : withId
    if (!hasClass(n, 'slide')) {
      const cls = attribute(opening, 'class')
      const raw = cls?.[2] ?? cls?.[3] ?? cls?.[4]
      normalized = put(normalized, 'class', ' class="slide' + (raw ? ' ' + raw.replaceAll('"', '&quot;') : '') + '"')
    }
    if (n.attrs['data-visibility'] === 'hidden') normalized = put(normalized, 'data-visibility', ' data-hidden')
    return { id, n, start: offset(n), end: n.range.end - prefix.length, original, withId, needsAlias, normalized,
      canonical: normalized + original.slice(opening.length) }
  })
  const byId = new Map(records.map(r => [r.id, r]))
  const source = records.map(r => r.canonical).join('\n')
  function replace(fragment: string, display = false) {
    const doc = DeckDoc.parse(fragment)
    const incoming = doc.slides()
    const kept = new Set(incoming.map(s => s.id))
    const slots = records.filter(r => kept.has(r.id))
    const survivingIds = new Map<string, number>()
    for (const record of slots) {
      const id = record.n.attrs['data-id']
      if (id) survivingIds.set(id, (survivingIds.get(id) ?? 0) + 1)
    }
    const replacements = new Map<string, string>()
    let extra: string[] = []
    let i = 0
    for (const slide of incoming) {
      const record = byId.get(slide.id)
      const canonical = doc.slideHtml(slide.id)
      let section = canonical
      if (!display) {
        const authored = record?.n.attrs['data-id']
        const needsIdentity = validId(authored) && authoredIds.get(authored)! > 1 && survivingIds.get(authored) === 1
        if (record && canonical === record.canonical && record === slots[i] && !needsIdentity) section = record.original
        else {
          const opening = openingTag(canonical)
          let tag = opening
          if (!record || !hasClass(record.n, 'slide')) {
            const origClass = record && attribute(record.withId, 'class')?.[0]
            const sameClass = record && attribute(opening, 'class')?.[0] === attribute(record.normalized, 'class')?.[0]
            const classes = slide.classes.join(' ').replaceAll('&', '&amp;').replaceAll('"', '&quot;')
            tag = put(tag, 'class', sameClass ? origClass || '' : classes ? ' class="' + classes + '"' : '')
          }
          if (slide.hidden) {
            const original = record?.n.attrs['data-visibility'] === 'hidden' && attribute(record.withId, 'data-visibility')?.[0]
            tag = put(put(tag, 'data-visibility', ''), 'data-hidden', original || ' data-visibility="hidden"')
          }
          if (record?.needsAlias) {
            tag = put(tag, 'data-id', attribute(record.withId, 'data-id')![0])
            tag = put(tag, 'data-slidewright-id', attribute(record.withId, 'data-slidewright-id')![0])
          }
          if (record && opening === record.normalized) tag = record.withId
          section = tag + canonical.slice(opening.length)
        }
      }
      extra.push(section)
      if (record) {
        replacements.set(slots[i++]!.id, extra.join('\n'))
        extra = []
      }
    }
    let result = '', last = 0
    for (const record of records) {
      result += html.slice(last, record.start) + (replacements.get(record.id) ?? '')
      last = record.end
    }
    if (!records.length) {
      last = offset(container!) + openingTag(raw(container!)).length
      result = html.slice(0, last)
    }
    return result + (extra.length && slots.length ? '\n' : '') + extra.join('\n') + html.slice(last)
  }
  return { nodes, source, byId, replace, raw, title: nodes.find(n => n.tag === 'title')?.text ?? 'Reveal presentation' }
}

/** Group notes belong to the first vertical slide. Other members' notes remain attached to them. */
function notesTarget(source: string, id: string) {
  const doc = DeckDoc.parse(source)
  const first = doc.elements(id).find(n => n.tag === 'section')
  if (!first) return { doc, id, merge: (edited: string) => edited }
  const raw = source.slice(first.range.start, first.range.end)
  const open = openingTag(raw)
  const end = raw.toLowerCase().lastIndexOf('</section')
  const body = raw.slice(open.length, end)
  const inner = DeckDoc.parse(prefix + body + '</section>')
  return { doc: inner, id: 'document', merge: (edited: string) => source.slice(0, first.range.start + open.length) +
    edited.slice(prefix.length, -'</section>'.length) + source.slice(first.range.start + end) }
}

function fragmentCount(node: ElementInfo) {
  const fragments = [...descendants(node.children)].filter(n => hasClass(n, 'fragment'))
  const indexed = fragments.filter(n => /^\d+$/.test(n.attrs['data-fragment-index'] ?? ''))
  return new Set(indexed.map(n => Number(n.attrs['data-fragment-index']))).size + fragments.length - indexed.length
}

async function portableFiles(files: DeckFiles, parsed: ReturnType<typeof inspect>) {
  const paths = new Set(['index.html'])
  async function add(url: string, from: string) {
    if (!url || /^(?:[a-z][\w+.-]*:|[/#])/i.test(url)) return
    const path = posix.normalize(posix.join(posix.dirname(from), decodeURIComponent(url.split(/[?#]/)[0]!)))
    if (paths.has(path) || path.split('/').some(part => part.startsWith('.')) || !await files.exists(path)) return
    paths.add(path)
    if (/\.css$/i.test(path)) {
      for (const match of (await files.read(path)).matchAll(/url\(\s*["']?([^)"']+?)["']?\s*\)|@import\s+["']([^"']+)["']/gi)) await add(match[1] ?? match[2]!, path)
    }
  }
  for (const node of parsed.nodes) {
    for (const key of ['src','href','poster','data-src','data-background-image','data-background-video']) {
      if (node.attrs[key] && (key !== 'href' || node.tag === 'link')) await add(node.attrs[key]!, 'index.html')
    }
    for (const srcset of (node.attrs.srcset ?? '').split(',')) {
      const url = srcset.trim().split(/\s+/)[0]
      if (url) await add(url, 'index.html')
    }
    const css = node.tag === 'style' ? parsed.raw(node) : node.attrs.style ?? ''
    for (const m of css.matchAll(/url\(["']?([^)"']+)["']?\)/g)) await add(m[1]!, 'index.html')
  }
  return [...paths]
}

function assemblePage(html: string, mode: string, baseUrl: string) {
  const script = '<script data-mode="' + mode + '">' + shim + '\n</script>'
  const print = mode === 'print' ? '<script>if(!location.search.includes("print-pdf"))history.replaceState(null,"",location.pathname+"?print-pdf&mode=print"+location.hash)</script>' : ''
  const head = (baseUrl ? '<base href="' + baseUrl + '">' : '') + print + '<style>html[data-mode="edit"][data-steps="all"] .fragment{opacity:1!important;visibility:visible!important} .reveal aside.notes{display:none}</style>'
  const body = /<head\b/i.test(html) ? html.replace(/<head\b[^>]*>/i, tag => tag + head) : html.replace(/^(\s*(?:<!doctype[^>]*>)?)/i, '$1<head>' + head + '</head>')
  const at = body.toLowerCase().lastIndexOf('</body>')
  return at < 0 ? body + script : body.slice(0, at) + script + body.slice(at)
}

export const revealjs: Dialect = {
  id: 'revealjs', name: 'reveal.js', priority: -1,
  async detect(files) {
    if (!await files.exists('index.html')) return false
    const html = await files.read('index.html')
    return revealContainer(documentNodes(html)) !== undefined
  },
  async open(files) {
    let previousHtml: string | undefined
    let previous: ReturnType<typeof inspect>
    async function inspectFile() {
      const html = await files.read('index.html')
      if (previousHtml !== html) {
        previous = inspect(html)
        previousHtml = html
      }
      return previous
    }
    const parsed = await inspectFile()
    const links = parsed.nodes.flatMap(n => [n.attrs.src, n.tag === 'link' ? n.attrs.href : '', n.attrs.poster,
      n.attrs['data-src'], n.attrs['data-background-image'], n.attrs['data-background-video']]).filter((s): s is string => !!s)
    const origins = links.flatMap(link => {
      try { const url = new URL(link); return url.protocol === 'https:' ? [url.origin] : [] } catch { return [] }
    })
    const standalone = links.every(url => url.startsWith('data:')) && !parsed.nodes.some(n =>
      n.attrs.srcset || /(?:url\(\s*['"]?(?!data:)|@import)/i.test(n.attrs.style ?? (n.tag === 'style' ? parsed.raw(n) : '')))
    const read = async () => (await inspectFile()).source
    const write = async (source: string) => {
      await files.write('index.html', (await inspectFile()).replace(source))
      previousHtml = undefined
    }
    const currentIndex = () => previousHtml === undefined ? inspectFile() : previous
    const size = { width: 960, height: 700 }
    const config = (await files.read('index.html')).match(/Reveal\.initialize\s*\(\s*\{([^}]+)/)?.[1] ?? ''
    for (const dimension of ['width','height'] as const) {
      const value = Number(config.match(new RegExp('\\b' + dimension + '\\s*:\\s*(\\d+)'))?.[1])
      if (value > 0) size[dimension] = value
    }
    return { title: parsed.title, size, slides: { read, write, watch: ['index.html'] },
      resourceOrigins: [...new Set(origins)],
      async setTitle(title) {
        const html = await files.read('index.html')
        const titleNode = documentNodes(html).find(n => n.tag === 'title')
        const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
        if (titleNode) {
          const start = titleNode.range.start - prefix.length
          const end = titleNode.range.end - prefix.length
          const tag = html.slice(start, end)
          const close = tag.toLowerCase().lastIndexOf('</title')
          if (close < 0) throw new Error('The title element needs a closing tag.')
          await files.write('index.html', html.slice(0, start + openingTag(tag).length) + escaped + html.slice(start + close))
        } else {
          const element = '<title>' + escaped + '</title>'
          const head = /<head\b[^>]*>/i.exec(html)
          const at = head ? head.index + head[0].length : /^(?:\s*<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?/i.exec(html)![0].length
          await files.write('index.html', html.slice(0, at) + (head ? element : '<head>' + element + '</head>') + html.slice(at))
        }
      },
      lint: async source => lintSlides(source).filter(i => ['duplicate-key','duplicate-id','invalid-id','invalid-key'].includes(i.code))
        .map(i => ({ ...i, file: 'index.html', line: undefined })),
      ...(standalone && { exportHtml: async (options: { stripNotes: boolean; present?: boolean }) => {
        const doc = DeckDoc.parse(await read())
        const source = doc.slides().filter(s => !s.hidden).map(s => doc.slideHtml(s.id)).join('\n')
        let html = (await inspectFile()).replace(source, true)
        if (options.stripNotes) {
          const notes = documentNodes(html).filter(n => n.tag === 'aside' && hasClass(n, 'notes'))
          for (const note of notes.reverse()) html = html.slice(0, note.range.start - prefix.length) + html.slice(note.range.end - prefix.length)
        }
        return assemblePage(html, options.present === false ? 'print' : 'present', '')
      } }),
      copyFiles: async () => portableFiles(files, await inspectFile()),
      notes: { format: 'html', location: 'aside.notes in index.html',
        read: async (id, source) => {
          const current = await currentIndex()
          const record = current.byId.get(id)
          const target = notesTarget(source === current.source && record ? record.canonical : source, id)
          return target.doc.slide(target.id)?.notes ?? ''
        },
        write: async (id, html) => {
          const target = notesTarget(await read(), id)
          await write(target.merge(target.doc.apply({ type: 'setNotes', id: target.id, html }).doc.source))
        } },
      async stepInfo(id) {
        const group = (await currentIndex()).byId.get(id)?.n
        if (!group) throw new Error('Unknown Reveal slide ' + id)
        const vertical = group.children.filter(n => n.tag === 'section')
        const count = vertical.length ? vertical.reduce((sum, n) => sum + 1 + fragmentCount(n), -1) : fragmentCount(group)
        return { count, editable: false }
      },
      claudeNotes: 'Edit horizontal sections in index.html. Keep Reveal initialization, scripts and vertical stacks intact. Use fragment and data-fragment-index for builds and aside.notes for speaker notes. When editing an anonymous section, add its data-id from the supplied slide context. For sections with a different existing data-id, preserve it and store the editor id in data-slidewright-id.',
      capabilities: { preview: 'reload', move: 'translate', steps: 'readonly',
        description: 'Vertical stacks appear as one slide group. Step through the group to view its members. Reordering moves the whole group. Group notes edit the first member.',
        newSlideTemplates: async () => [{ name: 'New slide', html: '<section class="slide" data-id="slide"><h2>New slide</h2></section>' }] },
      async page(mode, { source, baseUrl }) {
        const doc = DeckDoc.parse(source)
        const visible = mode === 'edit' ? source : doc.slides().filter(s => !s.hidden).map(s => doc.slideHtml(s.id)).join('\n')
        const html = (await inspectFile()).replace(visible, true)
        return assemblePage(html, mode, baseUrl)
      }
    }
  }
}
