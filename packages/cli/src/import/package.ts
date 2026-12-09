import { Unzip, UnzipInflate, unzipSync } from 'fflate'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { posix } from 'node:path'
import type { ImportIssue } from './deck'

export const maxPackageBytes = 128 * 1024 * 1024
const maxEntries = 4096
const invalid = 'This file is not a PowerPoint package.'

function unpack(bytes: Uint8Array, report: ImportIssue[]) {
  if (bytes.length > maxPackageBytes) throw new Error('PowerPoint package exceeds the size limit.')
  const sizes = new Map<string, number>()
  let total = 0
  let problem = ''
  try {
    // Inspect the entire directory before allocating decompressed buffers. Count stored
    // entries by their actual byte length as well as the length declared in the header.
    unzipSync(bytes, { filter(entry) {
      const { name } = entry
      if (/^(?:\/|[a-z]:)|[\\\x00-\x1f]/i.test(name) || name.split('/').includes('..') || sizes.has(name)) {
        problem = 'Unsafe or duplicate PowerPoint package path.'
      }
      sizes.set(name, entry.originalSize)
      total += Math.max(entry.originalSize, entry.size)
      if (total > maxPackageBytes || sizes.size > maxEntries) problem = 'PowerPoint package exceeds the size or entry limit.'
      if (problem) throw new Error(problem)
      return false
    } })
    const files: Record<string, Uint8Array> = Object.create(null)
    const seen = new Set<string>()
    let expanded = 0
    const stream = new Unzip(file => {
      const size = sizes.get(file.name)
      if (size === undefined || seen.has(file.name)) throw new Error(invalid)
      seen.add(file.name)
      if (file.compression !== 0 && file.compression !== 8) {
        report.push({ message: 'Skipped unsupported compression in ' + file.name })
        return
      }
      const out = new Uint8Array(size)
      let offset = 0
      let damaged = false
      file.ondata = (error, chunk, final) => {
        if (problem) throw new Error(problem)
        if (chunk) expanded += chunk.length
        if (expanded > maxPackageBytes || (chunk && offset + chunk.length > size)) {
          problem = 'PowerPoint package exceeds its declared size or expansion limit.'
          throw new Error(problem)
        }
        if (damaged) return
        if (error || (final && offset + chunk.length !== size)) {
          damaged = true
          report.push({ message: 'Skipped damaged part ' + file.name })
          return
        }
        out.set(chunk, offset)
        offset += chunk.length
        if (final) files[file.name] = out
      }
      file.start()
    })
    stream.register(UnzipInflate)
    // Small compressed chunks bound transient inflater memory even when an entry
    // declares a much smaller length than its actual output.
    for (let at = 0; at < bytes.length; at += 4096) {
      stream.push(bytes.subarray(at, at + 4096), at + 4096 >= bytes.length)
    }
    return files
  } catch { throw new Error(problem || invalid) }
}

export interface Xml { tag: string; attrs: Record<string, string>; children: Xml[]; value: string }
export interface Ordered { [key: string]: unknown; ':@'?: Record<string, string>; '#text'?: string }
const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '',
  parseTagValue: false, trimValues: false, ignoreDeclaration: true, ignorePiTags: true })

export function xmlRoot(bytes: Uint8Array) {
  const encoding = bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(encoding).decode(bytes)
  if (/<!DOCTYPE/i.test(text) || XMLValidator.validate(text) !== true) throw new Error('Invalid XML')
  const record = (parser.parse(text) as Ordered[]).find(item => !Object.hasOwn(item, '#text'))
  if (!record) throw new Error('Missing XML root')
  return record
}
function element(record: Ordered): Xml {
  const name = Object.keys(record).find(key => key !== ':@')!
  const content = record[name] as Ordered[]
  return { tag: name.split(':').at(-1)!, attrs: record[':@'] ?? {}, value: content.map(item => item['#text'] ?? '').join(''),
    children: content.filter(item => !Object.hasOwn(item, '#text')).map(element) }
}
export const child = (node: Xml | undefined, tag: string) => node?.children.find(el => el.tag === tag)
export const children = (node: Xml | undefined, tag: string) => node?.children.filter(el => el.tag === tag) ?? []
export function descendant(node: Xml | undefined, tag: string): Xml | undefined {
  if (!node || node.tag === tag) return node
  for (const el of node.children) {
    const found = descendant(el, tag)
    if (found) return found
  }
}
export function relationshipId(node: Xml) {
  return Object.entries(node.attrs).find(([key]) => key.endsWith(':id'))?.[1] ?? ''
}

export class PresentationPackage {
  private files: Record<string, Uint8Array>
  private documents = new Map<string, Xml | null>()
  private hyperlinks = new Map<string, Map<string, string>>()
  private relationships = new Map<string, Map<string, { type: string; path: string }>>()
  constructor(bytes: Uint8Array, private report: ImportIssue[]) { this.files = unpack(bytes, report) }
  bytes(path: string) { return this.files[path] }
  xml(path: string, slide?: number) {
    if (!path) return
    if (!this.documents.has(path)) {
      let root: Xml | null = null
      try {
        const bytes = this.files[path]
        if (!bytes) throw new Error()
        root = element(xmlRoot(bytes))
      } catch { this.report.push({ slide, message: 'Skipped missing or damaged part ' + path }) }
      this.documents.set(path, root)
    }
    return this.documents.get(path) ?? undefined
  }
  rels(part: string, slide?: number) {
    let rels = this.relationships.get(part)
    if (!rels) {
      rels = new Map()
      const links = new Map<string, string>()
      this.hyperlinks.set(part, links)
      const file = posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels')
      for (const rel of children(this.files[file] ? this.xml(file, slide) : undefined, 'Relationship')) {
        const { Target, Type, Id, TargetMode } = rel.attrs
        if (!Target || !Type || !Id) continue
        if (TargetMode === 'External') {
          if (Type.endsWith('/hyperlink') && /^(https?:\/\/|mailto:|tel:)/i.test(Target)) links.set(Id, Target)
          continue
        }
        let target: string
        try { target = decodeURIComponent(Target) } catch { continue }
        const path = target.startsWith('/') ? posix.normalize(target).slice(1) : posix.join(posix.dirname(part), target)
        if (!path.startsWith('../') && !/[\\:\x00]/.test(path)) rels.set(Id, { type: Type.split('/').at(-1)!, path })
      }
      this.relationships.set(part, rels)
    }
    return rels
  }
  related(part: string, type: string, slide?: number) {
    return [...this.rels(part, slide).values()].find(rel => rel.type === type)?.path ?? ''
  }
  hyperlink(part: string, id: string) {
    this.rels(part)
    return this.hyperlinks.get(part)?.get(id)
  }
  has(path: string) { return Object.hasOwn(this.files, path) }
  presentation() {
    const path = this.related('', 'officeDocument') || 'ppt/presentation.xml'
    const root = this.xml(path)
    if (root?.tag !== 'presentation') throw new Error(invalid)
    return { root, path }
  }
}
