import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, rm } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { watch, type FSWatcher } from 'chokidar'
import { blockFiles, blockNames, DeckDoc, excludeFromRoute, rewritePastedFragment, onRoute, lintDeck, lintSlideSource, parseManifest, updateManifest, updateRoute, type DeckFiles, type DeckRoute, type ElementInfo, type ElementRef, type Op } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import type { Dialect, DialectDeck } from '../shared/dialect'
import { slidewright } from './dialects/slidewright'
import { revealjs } from './dialects/revealjs'
import { detectDialect, validateDeck, validateRoutes } from './dialects/loader'
import { memoryFiles } from './dialects/files'
import { validateDeckStyles } from '../shared/deck-styles'
import { blockFile } from '../shared/blocks'
import type { DeckState, RouteEdit } from '../shared/ipc'
import { noRoutes, routesAvailable } from '../shared/routes'
import { pasteOps } from '../shared/arrange-operations'
import { copySlides, pasteAssets, rollbackAssets, type CopiedSlides } from './slide-clipboard'
import { copyAsset } from './assets'
import type { GeometryCommit } from '../shared/agent-protocol'
import { geometryOps, insertionPoint, keyed } from '../shared/element-ops'
import { atomicWrite, confined, missing } from './files'
import { DeckVersions } from './features/history/deck'
import { restoreSlideOps } from './features/history/slides'

interface Options {
  dialects?: Dialect[]
  pendingSave?: (sessionId: string, pending: boolean) => void
  runtimeVersion?: string
  templates: string
  changed?: (state: DeckState) => void
  error?: (error: Error) => void
  debounce?: number
}


type Files = Map<string, Buffer>
type Entry = { label: string; files: Files; refresh: boolean }
const equal = (a?: Buffer, b?: Buffer) => a === b || Boolean(a && b && a.equals(b))

export class DeckSession {
  readonly id = randomUUID()
  dialect!: Dialect
  deck!: DialectDeck
  doc!: DeckDoc
  private watcher?: FSWatcher
  private bytes: Files = new Map()
  private original: Files = new Map()
  private originalDoc!: DeckDoc
  private saved: Files = new Map()
  private validJson = ''
  private history: Entry[] = []
  private future: Entry[] = []
  private backedUp = false
  private timer?: ReturnType<typeof setTimeout>
  private queue: Promise<unknown> = Promise.resolve()
  private previousHtml: Record<string, string> = Object.create(null)
  private templates: { id: string; title: string; classes: string[]; html: string }[] = []
  private thumbnailKeys = new Map<string, string>()
  private thumbBase = ''
  private approvedResources: string[] = []
  private revision = 0
  private reload = 0
  private closed = false
  state!: DeckState

  readonly versions: DeckVersions
  private constructor(readonly dir: string, private options: Options) {
    this.versions = new DeckVersions(this, error => this.report(error))
  }
  private transactionFiles(files: Files) {
    return memoryFiles(files, { files: nodeFiles(this.dir), tracked: path => this.saved.has(path) || this.bytes.has(path) })
  }
  get files() { return this.transactionFiles(this.bytes) }
  get previewFiles(): DeckFiles {
    const files = this.files
    return this.dialect.id === 'slidewright' ? { ...files,
      read: path => path === 'deck.json' ? Promise.resolve(this.validJson) : files.read(path) } : files
  }
  async openCopy(files: DeckFiles, path: string) { return validateDeck(await this.dialect.open(files, { path })) }
  static async open(dir: string, options: Options) {
    const path = await realpath(dir)
    let opened: DeckSession | undefined
    await detectDialect(options.dialects ?? [slidewright(options.templates), revealjs], nodeFiles(path), path, options.error,
      async (dialect, deck) => {
        const session = new DeckSession(path, options)
        session.dialect = dialect
        try { await session.start(deck) }
        catch (error) { await session.watcher?.close(); throw error }
        opened = session
      })
    return opened!
  }

  private async start(deck: DialectDeck) {
    const disk = nodeFiles(this.dir)
    const owned = async (deck: DialectDeck) => new Set([...deck.slides.watch, ...(deck.stylesheet ? [deck.stylesheet] : []), ...await deck.copyFiles?.() ?? []])
    const initial = await owned(deck)
    const targets = this.dialect.id === 'slidewright' ? this.dir : [...initial].map(path => join(this.dir, path))
    // Buffer events during the initial read. Watch individual files for foreign decks, which can live inside a project tree.
    const pending = new Set<string>()
    let ready = false
    const listen = async (polling: boolean) => {
      const watcher = this.watcher = watch(targets, {
        ignoreInitial: true, followSymlinks: false, usePolling: polling, interval: 180,
        ignored: path => relative(this.dir, path).split(sep).some(part => part.startsWith('.'))
      })
      watcher.on('all', (event, path) => {
        if (!['add', 'unlink', 'change'].includes(event)) return
        const file = relative(this.dir, path).split(sep).join('/')
        if (!ready) pending.add(file)
        else if (!this.closed) void this.run(() => this.external(file)).catch(this.report)
      })
      await new Promise<void>((resolve, reject) => {
        watcher.on('error', error => { if (ready) this.report(error); else reject(error) })
        watcher.once('ready', resolve)
      })
    }
    try { await listen(process.platform === 'darwin') } catch (error) {
      if (!['EMFILE', 'ENOSPC', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await this.watcher?.close()
      await listen(true)
    }
    const files = await owned(await this.openCopy(disk, this.dir))
    if (this.dialect.id !== 'slidewright') this.watcher?.add([...files].map(path => join(this.dir, path)))
    for (const path of files) {
      if (await disk.exists(path)) this.bytes.set(path, Buffer.from(await disk.readBytes(path)))
    }
    this.original = new Map(deck.slides.watch.filter(p => this.bytes.has(p)).map(p => [p, this.bytes.get(p)!]))
    this.saved = new Map(this.bytes)
    await this.publish(true)
    await this.versions.start()
    ready = true
    for (const path of pending) await this.run(() => this.external(path))
  }

  private report = (error: unknown) => this.options.error?.(error instanceof Error ? error : new Error(String(error)))

  private run<T>(work: () => Promise<T>) {
    if (this.closed) return Promise.reject<T>(new Error('Deck session has closed'))
    const result = this.queue.then(work)
    this.queue = result.catch(() => {})
    return result
  }

  private async backup() {
    if (this.backedUp) return
    const path = '.slidewright/backup/' + new Date().toISOString().replace(/:/g, '-') + '-' + this.id

    for (const [name, bytes] of this.original) await atomicWrite(this.dir, path + '/' + name, bytes)
    this.backedUp = true
  }

  private async publish(refresh: boolean) {
    let deck: DialectDeck
    let validJson = this.validJson
    const files = this.files
    try {
      deck = await this.openCopy(files, this.dir)
      if (this.dialect.id === 'slidewright') validJson = await files.read('deck.json')
    } catch (error) {
      if (this.dialect.id !== 'slidewright' || !this.validJson) throw error
      deck = await this.openCopy(this.previewFiles, this.dir)
    }
    const stylesheet = this.dialect.id !== 'slidewright' || validJson === this.bytes.get('deck.json')?.toString()
      ? deck.stylesheet : undefined
    const source = await deck.slides.read()
    const doc = DeckDoc.parse(source)
    const slides = doc.slides()
    const editableSteps: string[] = []
    for (const slide of slides) {
      if (deck.notes) slide.notes = await deck.notes.read(slide.id, source)
      else slide.notes = ''
      const info = await deck.stepInfo?.(slide.id)
      if (info) {
        if (!Number.isSafeInteger(info.count) || info.count < 0 || typeof info.editable !== 'boolean') throw new Error('Invalid stepInfo for ' + slide.id)
        slide.stepCount = info.editable ? Math.max(slide.stepCount, info.count) : info.count
      }
      else if (deck.capabilities.steps === 'readonly') slide.stepCount = this.state?.slides.find(s => s.id === slide.id)?.stepCount ?? 0
      if (info?.editable ?? (deck.capabilities.steps === 'attributes')) editableSteps.push(slide.id)
    }
    const order = slides.map(s => s.id)
    const html = Object.fromEntries(order.map(id => [id, doc.slideHtml(id)]))
    const patch = Object.fromEntries(order.filter(id => (refresh && deck.previewHtml) || html[id] !== this.previousHtml[id]).map(id => [id, html[id]!]))
    const preview = this.previewPatch(patch, deck)
    const issues = this.dialect.id === 'slidewright' && await files.read('deck.json') !== validJson
      ? await lintDeck(files) : await deck.lint?.(source) ?? []
    if (refresh || !this.state) {
      this.templates = (await deck.capabilities.newSlideTemplates?.() ?? []).map(({ name, html }, i) => {
        const slide = DeckDoc.parse(html).slides()[0]
        if (!slide) throw new Error('Expected a slide section in template ' + name)
        return { id: slide.id || 'template-' + (i + 1), title: name, classes: slide.classes, html }
      })
      const hash = createHash('sha256').update(this.options.runtimeVersion ?? '1').update(this.dialect.id)
      for (const [path, bytes] of [...this.bytes].sort(([a],[b]) => a.localeCompare(b))) {
        if (path !== deck.slides.watch[0] || deck.capabilities.preview === 'reload') hash.update(path).update(bytes)
      }
      this.thumbBase = hash.digest('hex')
    }
    if (refresh || deck.capabilities.preview === 'reload') this.reload++
    this.validJson = validJson
    this.originalDoc ??= doc
    this.deck = deck
    this.doc = doc
    this.previousHtml = html
    const { newSlideTemplates, ...caps } = deck.capabilities
    const manifest = deck.manifest ?? { format: this.dialect.id, title: deck.title, size: deck.size }
    const routes = deck.routes && validateRoutes(await deck.routes.read())
    this.keyThumbnails(slides)
    this.state = {
      folder: this.dir, id: this.id, revision: ++this.revision, reload: this.reload,
      manifest: routes ? { ...manifest, routes } : manifest,
      dialect: { ...caps, ...(routes && { routes: true }), id: this.dialect.id, name: this.dialect.name, editableSteps, rename: !!deck.setTitle, copy: !!deck.copyFiles,
        exportHtml: !!deck.exportHtml, templates: !!newSlideTemplates && (this.templates.length > 0 || this.dialect.id === 'slidewright'),
        notes: deck.notes?.format, notesLocation: deck.notes?.location ?? (deck.notes ? deck.slides.watch.join(', ') : undefined),
        writeNotes: !!deck.notes?.write, positioned: this.positioned() },
      stylesheet: stylesheet ? { path: stylesheet, source: this.bytes.get(stylesheet)?.toString() ?? null } : undefined,
      slides, undo: this.history.at(-1)?.label ?? null, redo: this.future.at(-1)?.label ?? null,
      issues, thumbs: Object.fromEntries(Object.entries(this.state?.thumbs ?? {}).filter(([id]) => this.thumbnailKeys.has(id))),
      templates: this.templates.map(({ id, title, classes }) => ({ id, title, classes })),
      patch: { order, html: patch }, preview
    }
    try { this.options.changed?.(this.state) } catch (error) { this.report(error) }
  }

  private positioned() {
    const result: string[] = []
    if (this.deck.capabilities.move !== 'left-top') return result
    for (const slide of this.originalDoc.slides()) {
      const visit = (el: ElementInfo) => {
        if (['left','top','width','height'].some(k => el.style[k])) {
          result.push(slide.id + '/' + el.ref.path!.join('.'))
          if (el.k) result.push(slide.id + '/' + el.k)
        }
        el.children.forEach(visit)
      }
      this.originalDoc.elements(slide.id).forEach(visit)
    }
    return result
  }
  private previewPatch(html: Record<string, string>, deck = this.deck) {
    return Object.fromEntries(Object.entries(html).map(([id, value]) => [id, deck.previewHtml?.(value) ?? value]))
  }

  fullState(): DeckState { return { ...this.state, preview: this.previewPatch(this.previousHtml), patch: { ...this.state.patch, html: this.previousHtml } } }

  runtimeSteps(reload: number, id: string, count: number) {
    if (this.closed || this.reload !== reload || this.deck.stepInfo || this.deck.capabilities.steps !== 'readonly' ||
        !Number.isSafeInteger(count) || count < 0) return
    const slide = this.state.slides.find(s => s.id === id)
    if (!slide || slide.stepCount === count) return
    this.state = { ...this.state, revision: ++this.revision, preview: {}, patch: { order: this.state.patch.order, html: {} },
      slides: this.state.slides.map(s => s === slide ? { ...s, stepCount: count } : s) }
    try { this.options.changed?.(this.state) } catch (error) { this.report(error) }
  }

  private keyThumbnails(slides: DeckState['slides']) {
    let folio = 0
    this.thumbnailKeys = new Map(slides.map(slide => [slide.id, createHash('sha256').update(this.thumbBase)
      .update(JSON.stringify([slide.index, slide.hidden ? null : ++folio, this.approvedResources]))
      .update(this.previousHtml[slide.id]!).digest('hex')]))
  }

  /** The sites this open deck may load from. A slide looks different without them, so its thumbnail is another one. */
  approveResources(origins: string[]) {
    this.approvedResources = [...origins].sort()
    this.keyThumbnails(this.state.slides)
  }

  thumbnailKey(id: string) { return this.thumbnailKeys.get(id) }

  thumbnailReady(id: string, version: string) {
    if (this.closed || !this.doc.slide(id) || this.thumbnailKey(id) !== version) return
    this.state = { ...this.state, revision: ++this.revision, thumbs: { ...this.state.thumbs, [id]: version },
      preview: {}, patch: { order: this.state.patch.order, html: {} } }
    try { this.options.changed?.(this.state) } catch (error) { this.report(error) }
  }

  private schedule() {
    clearTimeout(this.timer)
    if (this.closed) return
    this.options.pendingSave?.(this.id, true)
    this.timer = setTimeout(() => { void this.flush().catch(this.report) }, this.options.debounce ?? 200)
  }


  private async change(files: Files, label: string, refresh: boolean, reason?: 'claude' | 'external') {
    if (![...new Set([...files.keys(), ...this.bytes.keys()])].some(p => !equal(files.get(p), this.bytes.get(p)))) return
    if (reason === 'external') await this.versions.beforeExternal()
    if (reason === 'claude') await this.versions.take(reason)
    await this.backup()
    const previous = this.bytes
    this.history.push({ label, refresh, files: previous })
    const future = this.future
    this.future = []
    this.bytes = files
    try { await this.publish(refresh) }
    catch (error) { this.bytes = previous; this.history.pop(); this.future = future; throw error }
    this.versions.changed()
    this.schedule()
  }

  private async editFiles(label: string, edit: (deck: DialectDeck) => Promise<void>, refresh = false, files = this.snapshot()) {
    const staged = this.transactionFiles(files)
    const partialManifest = this.dialect.id === 'slidewright' && await staged.read('deck.json') !== this.validJson
    const deck = await this.openCopy(partialManifest ? { ...staged,
      read: path => path === 'deck.json' ? Promise.resolve(this.validJson) : staged.read(path) } : staged, this.dir)
    await edit(deck)
    await this.change(files, label, refresh || deck.slides.watch.slice(1).some(p => !equal(files.get(p), this.bytes.get(p))))
  }

  apply(ops: Op | Op[], label: string) {
    return this.run(() => this.applyNow(ops, label))
  }

  private async applyNow(ops: Op | Op[], label: string, files = this.snapshot(), refresh = false) {
    const list = Array.isArray(ops) ? ops : [ops]
    const created: string[] = []
    await this.editFiles(label, async deck => {
      let doc = this.doc
      let previous = doc.source
      for (const op of list) {
        if (op.type === 'setNotes') {
          if (!deck.notes?.write) throw new Error('These speaker notes are read-only.')
          if (previous !== doc.source) await deck.slides.write(doc.source)
          await deck.notes.write(op.id, op.html)
          previous = await deck.slides.read()
          doc = DeckDoc.parse(previous)
          continue
        }
        const stepSlide = op.type === 'setStep' || (op.type === 'setAttr' && ['data-s','data-s-end','data-fx'].includes(op.name.toLowerCase())) ? op.ref.slide : op.type === 'reorderSteps' ? op.slide : undefined
        if (stepSlide && (this.doc.slide(stepSlide) ? !this.state.dialect!.editableSteps.includes(stepSlide) : deck.capabilities.steps === 'readonly')) throw new Error('This slide has scripted steps.')
        if (op.type === 'setStep' && op.step === 0 && deck.capabilities.stepsValidFrom === 0) {
          if (op.stepEnd != null && (!Number.isSafeInteger(op.stepEnd) || op.stepEnd <= 0)) throw new Error('Expected a positive end step.')
          for (const [name, value] of [['data-s', '0'], ['data-s-end', op.stepEnd == null ? null : String(op.stepEnd)], ['data-fx', op.fx ?? null]] as const)
            doc = doc.apply({ type: 'setAttr', ref: op.ref, name, value }).doc
          continue
        }
        const result = doc.apply(op)
        doc = result.doc
        if (result.created?.slideId) created.push(result.created.slideId)
      }
      if (doc.source !== previous) await deck.slides.write(doc.source)
    }, refresh, files)
    return created
  }

  /** Markup edits and blocks/<name>.js|css changes in one history entry. A null value removes the file. */
  applyBlockFiles(ops: Op[], label: string, changes: Record<string, string | null>) {
    return this.run(async () => {
      const paths = Object.keys(changes)
      if (this.dialect.id !== 'slidewright' || paths.some(path => !blockFile.test(path))) throw new Error('Only block files can change here.')
      for (const path of paths) await this.external(path, true)
      const files = this.snapshot()
      for (const [path, text] of Object.entries(changes)) {
        if (text === null) files.delete(path)
        else files.set(path, Buffer.from(text))
      }
      await this.applyNow(ops, label, files, paths.length > 0)
    })
  }

  /** Block files that would be left without a slide using them after these ops. */
  unusedBlockFiles(ops: Op[]) {
    let doc = this.doc
    for (const op of ops) if (op.type !== 'setNotes') doc = doc.apply(op).doc
    const remaining = new Set(blockNames(doc.source))
    return blockNames(this.doc.source).filter(name => !remaining.has(name))
      .flatMap(name => Object.values(blockFiles(name))).filter(path => this.bytes.has(path))
  }

  blockSource(name: string) {
    const { script, style } = blockFiles(name)
    return { script: this.bytes.get(script)?.toString() ?? '', style: this.bytes.get(style)?.toString() ?? '' }
  }

  /** Insert a web page embed and list its origin in deck.json, as one undo. */
  insertEmbed(slide: string, src: string, origin: string) {
    return this.run(async () => {
      if (this.dialect.id !== 'slidewright') throw new Error('Web page embeds need a Slidewright deck.')
      await this.external('deck.json', true)
      const files = this.snapshot()
      const json = files.get('deck.json')!.toString()
      const listed = parseManifest(json).embeds ?? []
      if (!listed.includes(origin)) files.set('deck.json', Buffer.from(updateManifest(json, { embeds: [...listed, origin] })))
      const { parent, index } = insertionPoint(slide, this.doc.elements(slide))
      const ref = { slide, path: [...parent.path!, index] }
      const attr = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      const width = Math.round(this.deck.size.width * .6), height = Math.round(width * 9 / 16)
      const html = '<iframe data-embed src="' + attr(src) + '" title="Web page from ' + attr(new URL(origin).host) +
        '" sandbox="allow-scripts allow-same-origin" allow="" referrerpolicy="no-referrer" style="width: ' + width + 'px; height: ' + height + 'px; border: 0"></iframe>'
      await this.applyNow([{ type: 'insertElement', parent, index, html }, { type: 'ensureKey', ref }], 'Insert web page', files, true)
      return this.doc.element(ref)!.ref
    })
  }

  applyDeckStyles(path: string, original: string | null, css: string) {
    return this.run(async () => {
      if (!path || path !== this.state.stylesheet?.path) throw new Error('This deck has no editable stylesheet.')
      const problem = validateDeckStyles(css)
      if (problem) throw new Error(problem)
      for (const file of new Set([...this.deck.slides.watch, path])) await this.external(file, true)
      if (path !== this.state.stylesheet?.path || (this.bytes.get(path)?.toString() ?? null) !== original)
        throw new Error('The stylesheet changed after this draft was started.')
      if (css === original) return
      await this.change(this.snapshot().set(path, Buffer.from(css)), 'Edit deck styles', true)
      await this.versions.take('styles').catch(this.report)
    })
  }

  applySlideSource(slide: string, original: string, html: string) {
    return this.run(async () => {
      if (this.doc.slideHtml(slide) !== original) throw new Error('The slide changed after this draft was started.')
      const errors = lintSlideSource(html, slide).filter(issue => issue.severity === 'error')
      if (errors.length) throw new Error(errors.map(issue => issue.message).join('\n'))
      await this.applyNow({ type: 'replaceSlide', id: slide, html }, 'Edit slide source')
    })
  }

  commitGeometry(input: GeometryCommit | GeometryCommit[], label?: string) {
    return this.run(async () => {
      const commits = Array.isArray(input) ? input : [input]
      const changes = commits.map(commit => {
        const el = this.doc.element(commit.ref)
        if (!el?.ref.path?.length) throw new Error('The selected element has changed')
        if (commits.length > 1 && commit.type === 'moveCommit' && commit.duplicate) {
          throw new Error('Duplicate the selection as an element batch')
        }
        return geometryOps({ ...commit, ref: el.ref }, el, this.deck.capabilities.move)
      })
      const first = changes[0]
      if (!first) throw new Error('Choose an element to move')
      await this.applyNow(changes.flatMap(change => change.ops), label ?? first.label)
      return this.doc.element(first.target)!.ref
    })
  }

  importAsset(slide: string, target: ElementRef | null, filename: string, bytes: Buffer) {
    return this.run(async () => {
      if (!this.doc.slide(slide)) throw new Error('The slide has been removed')
      const el = target && this.doc.element(target)
      if (target && (!el || target.slide !== slide)) throw new Error('The selected element has changed')
      await this.backup()
      const path = await copyAsset(this.dir, filename, bytes, el?.tag === 'video', this.bytes)
      let doc = this.doc
      let ref: ElementRef
      try {
        let ops: Op[]
        if (el) {
          ref = el.ref
          ops = keyed(el.tag === 'img' || el.tag === 'video' ? { type: 'setAttr', ref, name: 'src', value: path }
            : { type: 'setStyle', ref, props: { 'background-image': 'url(' + path + ')' } })
          if (el.tag === 'img') {
            // A responsive candidate takes precedence over src in the player.
            const parent = doc.element({ slide, path: ref.path!.slice(0, -1) })
            const candidates = parent?.tag === 'picture' ? [...parent.children.filter(child => child.tag === 'source'), el] : [el]
            for (const candidate of candidates) {
              if (candidate.attrs.srcset !== undefined) {
                ops.push(...keyed({ type: 'setAttr', ref: candidate.ref, name: 'srcset', value: null }))
              }
            }
          }
        } else {
          const { parent, index } = insertionPoint(slide, doc.elements(slide))
          ref = { slide, path: [...parent.path!, index] }
          ops = [{ type: 'insertElement', parent, index, html: '<img src="' + path + '" alt="">' }, { type: 'ensureKey', ref }]
        }
        for (const op of ops) doc = doc.apply(op).doc
        await this.editFiles(el ? 'Replace ' + (el.k ?? el.tag) : 'Insert image', deck => deck.slides.write(doc.source), false,
          this.snapshot().set(path, bytes))
        this.saved.set(path, bytes)
      } catch (error) {
        await rm(await confined(this.dir, path))
        throw error
      }
      return doc.element(ref)!.ref
    })
  }


  saveVersion(name?: string) {
    return this.run(async () => { await this.versions.take('manual', name) })
  }

  restoreVersion(id: string, slide?: string) {
    return this.run(async () => {
      await this.savePending()
      const target = await this.versions.prepareRestore(id)
      // Reconcile disk writes still waiting for the watcher before making the safety version.
      const owned = new Set([...this.bytes.keys(), ...await this.deck.copyFiles?.() ?? []])
      for (const path of owned) if (!path.split('/').some(p => p.startsWith('.'))) await this.external(path, true)
      await this.versions.take('restore')
      if (slide === undefined) {
        await this.change(await this.versions.restoredFiles(target), 'Restore version', true)
      } else {
        const ops = restoreSlideOps(target.doc, this.doc, slide)
        const notes = await target.adapter.notes?.read(slide, target.doc.source)
        await this.editFiles('Restore slide', async deck => {
          let doc = this.doc
          for (const op of ops) doc = doc.apply(op).doc
          await deck.slides.write(doc.source)
          if (deck.notes?.write && notes !== undefined && await deck.notes.read(slide, doc.source) !== notes)
            await deck.notes.write(slide, notes)
        })
      }
      await this.savePending()
      return target.missingAssets
    })
  }

  snapshot() { return new Map(this.bytes) }

  batch(label: string, paths: string[], plan: (files: Files) => Promise<{ doc: DeckDoc; changes: Map<string, Buffer | undefined> }>,
    reason?: 'claude') {
    return this.run(async () => {
      for (const path of new Set([...this.deck.slides.watch, ...paths])) await this.external(path, true)
      const files = this.snapshot()
      const { doc, changes } = await plan(files)
      for (const [path, bytes] of changes) {
        if (bytes) files.set(path, bytes)
        else files.delete(path)
      }
      if (doc.source !== this.doc.source) {
        const target = await this.openCopy(this.transactionFiles(files), this.dir)
        if (doc.source !== await target.slides.read()) await target.slides.write(doc.source)
      }
      await this.change(files, label, changes.size > 0, reason)
    })
  }

  copy(ids: string[], elements?: ElementRef[]) {
    return this.withSavedSource(() => {
      const html = elements ? elements.map(ref => {
        const el = this.doc.element(ref)
        if (!el?.ref.path?.length) throw new Error('The selected element has changed')
        return el.range
      }).sort((a, b) => a.start - b.start).map(({ start, end }) => this.doc.source.slice(start, end))
        : ids.map(id => this.doc.slideHtml(id))
      return copySlides(html, this.files)
    })
  }

  paste(copy: CopiedSlides, at: number) {
    return this.pasteWithAssets(copy, (html, files) => this.applyNow(this.insertOps(html, at), 'Paste slides', files))
  }

  pasteElements(copy: CopiedSlides, parent: ElementRef, index: number) {
    return this.pasteWithAssets(copy, async (html, files) => {
      const routes = this.routeIds()
      const fragments = routes ? html.map(fragment => rewritePastedFragment(fragment, new Map(), routes)) : html
      const { ops, refs } = pasteOps(fragments, this.doc, parent, index)
      await this.applyNow(ops, 'Paste elements', files)
      return refs
    })
  }

  private pasteWithAssets<T>(copy: CopiedSlides, insert: (html: string[], files: Files) => Promise<T>) {
    return this.run(async () => {
      // An immediately preceding undo may still have asset deletions waiting to reach disk.
      await this.savePending()
      const created = new Map<string, Buffer>()
      try {
        const html = await pasteAssets(copy, this.dir, nodeFiles(this.dir), created, copy.source === this.id)
        const result = await insert(html, new Map([...this.bytes, ...created]))
        for (const [path, bytes] of created) this.saved.set(path, bytes)
        return result
      } catch (error) { await rollbackAssets(this.dir, created); throw error }
    })
  }

  insert(html: string[], at: number, label: string) {
    return this.run(() => this.applyNow(this.insertOps(html, at), label))
  }

  private routeIds() {
    return routesAvailable(this.state) ? new Set(this.state.manifest.routes?.map(route => route.id)) : undefined
  }

  private insertOps(html: string[], at: number): Op[] {
    const originals = html.map(source => DeckDoc.parse(source).slides()[0]?.id)
    const occupied = new Set(this.doc.slides().map(slide => slide.id))
    const reserved = new Set(originals)
    const ids = new Map<string, string>()
    for (const id of originals) {
      if (!id) continue
      if (ids.has(id)) throw new Error('The pasted slides contain a duplicate ID: ' + id)
      let next = id
      if (occupied.has(id)) {
        let suffix = 2
        do { next = id + '-' + suffix++ } while (occupied.has(next) || reserved.has(next))
      }
      occupied.add(next)
      ids.set(id, next)
    }
    const routes = this.routeIds()
    return html.map((source, offset) => ({
      type: 'insertSlide', html: rewritePastedFragment(source, ids, routes), atIndex: at + offset
    }))
  }

  insertTemplate(id: string, at: number) {
    if (!this.state.dialect?.templates) throw new Error('This dialect has no new slide templates.')
    if (!id && !this.templates.length) return this.insert(['<section class="slide" data-id="slide"><h2>New slide</h2></section>'], at, 'New slide')
    const template = this.templates.find(t => t.id === id)
    if (!template) throw new Error('Unknown slide template.')
    return this.insert([template.html], at, 'New slide')
  }


  editRoute(edit: RouteEdit) {
    return this.run(async () => {
      if (!routesAvailable(this.state)) throw new Error(noRoutes)
      const plugin = !!this.deck.routes
      for (const path of plugin ? [...this.deck.slides.watch] : ['deck.json', 'slides.html']) await this.external(path, true)
      const source = plugin ? '' : await this.files.read('deck.json')
      const routes = (plugin ? this.state.manifest.routes : parseManifest(source).routes) ?? []
      const original = routes.find(r => r.id === edit.id)
      if (edit.id && !original) throw new Error('This route no longer exists.')
      if (edit.type === 'exclude') {
        const ops = edit.slides.map(id => {
          const slide = this.doc.slide(id)
          if (!slide) throw new Error('This slide no longer exists.')
          return excludeFromRoute(slide, edit.id, edit.exclude)
        })
        const selected = new Set(edit.slides)
        if (edit.exclude && !this.doc.slides().some(slide => !selected.has(slide.id) && onRoute(slide, edit.id))) {
          throw new Error('At least one visible slide must remain on this route.')
        }
        await this.applyNow(ops, 'Change route membership')
        return edit.id
      }
      let doc = this.doc
      let id = edit.id ?? ''
      let route: DeckRoute | null = null
      if (edit.type === 'delete') {
        for (const slide of doc.slides()) {
          if (slide.excludedRoutes?.includes(id)) doc = doc.apply(excludeFromRoute(slide, id, false)).doc
        }
        doc = doc.clearRouteLinks(id)
      } else {
        const title = edit.type === 'save' ? edit.title.trim() : original!.title + ' copy'
        if (!title) throw new Error('Enter a route title.')
        if (!id || edit.type === 'duplicate') {
          const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
          const base = /^[a-z]/.test(slug) ? slug : 'route'
          id = base
          for (let n = 2; routes.some(r => r.id === id); n++) id = base + '-' + n
        }
        const targetMinutes = edit.type === 'save' ? edit.targetMinutes : original?.targetMinutes
        route = { ...original, id, title, targetMinutes }
        if (edit.type === 'duplicate') for (const slide of doc.slides()) {
          if (slide.excludedRoutes?.includes(edit.id)) doc = doc.apply(excludeFromRoute(slide, id, true)).doc
        }
      }
      if (plugin) {
        if (route && route.targetMinutes === undefined) delete route.targetMinutes
        const stored = route
        const next = !stored ? routes.filter(r => r.id !== id)
          : edit.type === 'save' && original ? routes.map(r => r === original ? stored : r) : [...routes, stored]
        await this.editFiles('Manage routes', async deck => {
          if (doc.source !== this.doc.source) await deck.slides.write(doc.source)
          await deck.routes!.write(next)
        }, true)
      } else {
        const json = route ? updateRoute(source, id, route, edit.type === 'duplicate' ? edit.id : undefined) : updateRoute(source, id, null)
        const files = this.snapshot().set('deck.json', Buffer.from(json))
        if (doc.source !== this.doc.source) files.set('slides.html', Buffer.from(doc.source))
        await this.change(files, 'Manage routes', true)
      }
      return route ? id : ''
    })
  }

  rememberLoopSeconds(seconds: number) {
    return this.run(async () => {
      if (this.dialect.id !== 'slidewright' || !Number.isFinite(seconds) || seconds <= 0) throw new Error('Expected positive loop seconds for a Slidewright deck.')
      await this.external('deck.json', true)
      const source = await this.files.read('deck.json')
      if (parseManifest(source).loopSeconds === seconds) return
      const json = updateManifest(source, { loopSeconds: seconds })
      await this.change(this.snapshot().set('deck.json', Buffer.from(json)), 'Set loop seconds', true)
    })
  }

  setTravel(travel: 'cut' | 'fly') {
    return this.run(async () => {
      if (this.dialect.id !== 'slidewright' || (travel !== 'cut' && travel !== 'fly')) throw new Error('Expected "cut" or "fly" for a Slidewright deck.')
      await this.external('deck.json', true)
      const source = await this.files.read('deck.json')
      if ((parseManifest(source).travel ?? 'cut') === travel) return
      // Cutting is the default, so it leaves no field behind.
      const json = updateManifest(source, { travel: travel === 'fly' ? 'fly' : undefined })
      await this.change(this.snapshot().set('deck.json', Buffer.from(json)), 'Change how slides move', true)
    })
  }

  /** deck.json "focus": "step" softens earlier click steps on every slide that does not say otherwise. */
  setDeckFocus(on: boolean) {
    return this.run(async () => {
      if (this.dialect.id !== 'slidewright') throw new Error('Only Slidewright decks keep deck-wide step focus.')
      await this.external('deck.json', true)
      const source = await this.files.read('deck.json')
      if ((parseManifest(source).focus === 'step') === on) return
      const json = updateManifest(source, { focus: on ? 'step' : undefined })
      await this.change(this.snapshot().set('deck.json', Buffer.from(json)), on ? 'Soften earlier steps' : 'Keep earlier steps sharp', true)
    })
  }

  rename(title: string) {
    return this.run(() => this.editFiles('Rename deck', async deck => {
      if (!deck.setTitle) throw new Error('Rename the deck in its source file.')
      await deck.setTitle(title)
    }, true))
  }

  travel(redo: boolean) {
    return this.run(async () => {
      const from = redo ? this.future : this.history
      const entry = from.pop()
      if (!entry) return
      const destination = redo ? this.history : this.future
      destination.push({ ...entry, files: this.bytes })
      this.bytes = entry.files
      try { await this.publish(entry.refresh) }
      catch (error) { this.bytes = destination.pop()!.files; from.push(entry); throw error }
      this.versions.changed()
      this.schedule()
      return entry.label
    })
  }

  private async external(path: string, include = false) {
    const disk = nodeFiles(this.dir)
    if (!include && !this.bytes.has(path) && !this.saved.has(path) && !this.deck.slides.watch.includes(path) && path !== this.deck.stylesheet) {
      if (!await disk.exists(path)) return
      const deck = await this.openCopy(disk, this.dir)
      if (!(await deck.copyFiles?.())?.includes(path)) return
    }
    const data = await readFile(await confined(this.dir, path)).catch(error => { if (!missing(error)) throw error; return undefined })
    if (equal(data, this.saved.get(path))) return
    const files = this.snapshot()
    if (data) files.set(path, data)
    else files.delete(path)
    if (this.deck.slides.watch.includes(path)) {
      let inventory: string[] | undefined
      try { inventory = await (await this.openCopy(disk, this.dir)).copyFiles?.() } catch { /* Keep partial metadata for lint. */ }
      for (const name of inventory ?? []) if (!files.has(name) && !this.saved.has(name)) {
        const bytes = Buffer.from(await disk.readBytes(name))
        this.saved.set(name, bytes)
        files.set(name, bytes)
        if (this.dialect.id !== 'slidewright') this.watcher?.add(join(this.dir, name))
      }
    }
    await this.change(files, 'Changed outside Slidewright',
      path !== this.deck.slides.watch[0] || this.deck.capabilities.preview === 'reload', 'external')
    if (data) this.saved.set(path, data)
    else this.saved.delete(path)
  }

  flush() { return this.run(() => this.savePending()) }

  /** Hold one saved revision while export lints, loads the print window and writes its output. */
  withSavedSource<T>(read: () => Promise<T>) {
    return this.run(async () => {
      await this.savePending()
      return read()
    })
  }

  private async savePending() {
    clearTimeout(this.timer)
    // The slides reference the other files (block scripts, styles), so on disk they never point at a missing
    // file: new and changed files land first, then the slides, and removed files go last.
    const order = (path: string) => !this.bytes.has(path) ? 2 : this.deck.slides.watch.includes(path) ? 1 : 0
    const paths = [...new Set([...this.saved.keys(), ...this.bytes.keys()])].sort((a, b) => order(a) - order(b))
    for (const path of paths) {
      const before = this.bytes.get(path)
      if (equal(before, this.saved.get(path))) continue
      // Check the actual bytes even when the watcher hasn't delivered an external edit yet.
      await this.external(path)
      const data = this.bytes.get(path)
      if (equal(data, this.saved.get(path))) continue
      if (data) {
        await atomicWrite(this.dir, path, data)
        this.saved.set(path, data)
      } else {
        await rm(await confined(this.dir, path), { force: true })
        this.saved.delete(path)
      }
    }
    this.options.pendingSave?.(this.id, false)
  }

  async close() {
    if (this.closed) return
    this.closed = true
    try {
      await this.queue
      clearTimeout(this.timer)
      await this.savePending()
      await this.watcher?.close()
      await this.versions.close()
    } catch (error) {
      this.closed = false
      throw error
    }
  }
}
