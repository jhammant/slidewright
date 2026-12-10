import { assetDirectory, localAsset, rewriteCss, rewriteSlides, type AssetOccurrence } from './assets.js'
import { attr, attrLocation, effects, fragment, isElement, isNotes, isSlide, lineAt, range, stepNumber,
  validId, validKey, walk, type Element } from './html.js'
import { blockFiles, blockFolder, blockName, embedOrigin, isEmbed } from './blocks.js'
import { lintManifest, parseManifest, themeStylesheet } from './manifest.js'
import type { DeckRoute, DeckFiles, LintIssue, LintSeverity } from './types.js'

export { lintManifest }

const frames = new Set(['laptop', 'phone', 'browser'])

const cameraShapes = new Set(['circle', 'rounded', 'rectangle'])

/** `embeds` lists the manifest's allowed origins. Omit it to skip that check. */
export function lintSlides(source: string, routes?: DeckRoute[], embeds?: string[]): LintIssue[] {
  const issues: LintIssue[] = []
  function issue(code: string, message: string, line: number, slide?: string, severity: LintSeverity = 'error') {
    issues.push({ severity, code, message, file: 'slides.html', line, slide })
  }
  function topLevel(at: number) {
    issue('invalid-top-level', 'Only slide sections, whitespace and comments may appear at the top level', lineAt(source, at))
  }
  const known = new Set(routes?.map(r => r.id))
  const populated = new Set<string>()
  const ids = new Set<string>()
  const root = fragment(source)
  const previousKeys = new Map<string, Set<string>>()
  let end = 0
  for (const node of root.childNodes) {
    const r = range(node)
    const gap = source.slice(end, r.start).search(/\S/)
    if (gap !== -1) topLevel(end + gap)
    end = r.end
    if (!isElement(node) || !isSlide(node)) {
      if (node.nodeName !== '#comment') {
        const at = source.slice(r.start, r.end).search(/\S/)
        if (at !== -1) topLevel(r.start + at)
      }
      continue
    }

    const id = attr(node, 'data-id')
    const report = (code: string, message: string, element: Element, name?: string, severity?: LintSeverity) => {
      const loc = name ? attrLocation(element, name) : undefined
      issue(code, message, loc?.startLine ?? element.sourceCodeLocation?.startLine ?? lineAt(source, range(element).start), id, severity)
    }
    if (id === undefined) report('missing-id', 'Slide is missing data-id', node)
    else {
      if (!validId.test(id)) report('invalid-id', `Invalid slide id "${id}"`, node, 'data-id')
      if (ids.has(id)) report('duplicate-id', `Duplicate slide id "${id}"`, node, 'data-id')
      ids.add(id)
    }
    const omitted = (attr(node, 'data-exclude-routes') ?? '').split(/\s+/).filter(Boolean)
    const seconds = attr(node, 'data-duration-seconds')
    if (seconds !== undefined && !(Number.isFinite(Number(seconds)) && Number(seconds) > 0)) {
      report('invalid-slide-duration', 'data-duration-seconds must be positive', node, 'data-duration-seconds')
    }
    const focus = attr(node, 'data-focus')
    if (focus !== undefined && focus !== 'step' && focus !== 'none') {
      report('bad-focus', 'data-focus is "step" or "none"', node, 'data-focus', 'warning')
    }
    if (new Set(omitted).size !== omitted.length) report('duplicate-route-reference', 'List each excluded route once', node, 'data-exclude-routes')
    if (routes) {
      for (const id of omitted) if (!known.has(id)) report('unknown-route', 'Unknown route ' + id, node, 'data-exclude-routes')
    }
    const keys = new Set<string>()
    const lenses: Element[] = []
    const morphKeys = new Set<string>()
    const nonPresenting = new Set<Element>()
    let hasNotes = false
    for (const el of walk(node)) {
      if (isNotes(el) || attr(el, 'hidden') !== undefined || nonPresenting.has(el.parentNode as Element)) nonPresenting.add(el)
      const switchTo = el.tagName === 'a' && attr(el, 'data-route')
      if (routes && switchTo && !known.has(switchTo)) report('unknown-route', 'Unknown route ' + switchTo, el, 'data-route')
      const key = attr(el, 'data-k')
      if (key !== undefined) {
        if (!validKey.test(key)) report('invalid-key', `Invalid key "${key}"`, el, 'data-k')
        if (keys.has(key)) report('duplicate-key', `Duplicate key "${key}"`, el, 'data-k')
        keys.add(key)
        if (el !== node && !nonPresenting.has(el)) morphKeys.add(key)
      }
      const rawStart = attr(el, 'data-s')
      const rawEnd = attr(el, 'data-s-end')
      const start = stepNumber(rawStart)
      const stop = stepNumber(rawEnd)
      if (rawStart === '0' || rawEnd === '0') {
        report('step-zero', 'Steps start at 1. This element is treated as always visible.',
          el, rawStart === '0' ? 'data-s' : 'data-s-end', 'warning')
      }
      if (rawStart !== undefined && rawStart !== '0' && !start) report('bad-step', 'data-s must be a positive integer', el, 'data-s')
      if (rawEnd !== undefined && rawEnd !== '0' && (!stop || (rawStart !== '0' && (!start || stop <= start)))) {
        report('bad-step', 'data-s-end must be a positive integer greater than data-s', el, 'data-s-end')
      }
      const block = attr(el, 'data-block')
      if (block !== undefined && !blockName.test(block)) {
        report('invalid-block-name', `Block names are lowercase slugs: "${block}"`, el, 'data-block')
      }
      if (isEmbed(el)) {
        const src = attr(el, 'src') ?? ''
        const checked = embedOrigin(src)
        if ('problem' in checked) report('invalid-embed', 'Web page embed: ' + checked.problem, el, 'src')
        else if (embeds && !embeds.includes(checked.origin)) {
          report('unlisted-embed', checked.origin + ' is not listed in deck.json "embeds", so it shows a placeholder.', el, 'src', 'warning')
        }
        if (attr(el, 'sandbox') === undefined) report('embed-sandbox', 'Give the embed a sandbox attribute.', el, undefined, 'warning')
      }
      if (attr(el, 'data-lens') !== undefined) {
        lenses.push(el)
        if (el.parentNode !== node) report('nested-lens', 'A lens layer must be a direct child of its slide', el, 'data-lens', 'warning')
        if (lenses.length === 2) report('multiple-lens-layers', 'A slide shows only its first lens layer', el, 'data-lens', 'warning')
        const size = attr(el, 'data-lens-size')
        if (size !== undefined && !(Number(size) > 0)) report('bad-lens-size', 'data-lens-size must be a positive number of pixels', el, 'data-lens-size', 'warning')
        const shape = attr(el, 'data-lens-shape')
        if (shape !== undefined && shape !== 'circle' && shape !== 'square') report('bad-lens-shape', 'data-lens-shape is "circle" or "square"', el, 'data-lens-shape', 'warning')
      }
      const frame = attr(el, 'data-frame')
      if (frame !== undefined && !frames.has(frame)) report('bad-frame', 'data-frame is "laptop", "phone" or "browser"', el, 'data-frame', 'warning')
      if (frame === 'laptop' || frame === 'phone') {
        // Only inline pixel sizes are known without a layout: enough for what the Format panel writes.
        const size = (name: string) => Number(new RegExp('(?:^|;)\\s*' + name + '\\s*:\\s*(\\d+(?:\\.\\d+)?)px', 'i').exec(attr(el, 'style') ?? '')?.[1] ?? NaN)
        const [width, height] = [size('width'), size('height')]
        if (frame === 'laptop' ? height > width : width > height) {
          report('frame-shape', frame === 'laptop' ? 'This laptop frame is taller than it is wide. Choose Laptop in the Format panel to give it a laptop shape.'
            : 'This phone frame is wider than it is tall. Choose Phone in the Format panel to give it a phone shape.', el, 'style', 'warning')
        }
      }
      for (const [, axis, value] of (attr(el, 'style') ?? '').matchAll(/--tilt-([xy])\s*:\s*([^;]*)/g)) {
        const degrees = /^(-?\d+(?:\.\d+)?)deg$/.exec(value!.trim())?.[1]
        if (degrees === undefined || Math.abs(Number(degrees)) > 30) {
          report('bad-tilt', '--tilt-' + axis + ' takes degrees from -30deg to 30deg', el, 'style', 'warning')
        }
      }
      const fx = attr(el, 'data-fx')
      if (fx !== undefined && !effects.has(fx)) report('bad-effect', `Unknown step effect "${fx}"`, el, 'data-fx')
      const shape = attr(el, 'data-camera-shape')
      if (shape !== undefined && !cameraShapes.has(shape)) {
        report('bad-camera-shape', `Unknown camera shape "${shape}". Use circle, rounded or rectangle.`, el, 'data-camera-shape', 'warning')
      }
      const mirror = attr(el, 'data-camera-mirror')
      if (mirror !== undefined && mirror !== 'on' && mirror !== 'off') {
        report('bad-camera-mirror', `Camera mirror is "on" or "off", not "${mirror}"`, el, 'data-camera-mirror', 'warning')
      }
      if (isNotes(el)) {
        if (el.parentNode !== node) report('nested-notes', 'Notes must be a direct child of the slide', el)
        if (hasNotes) report('duplicate-notes', 'Slide has multiple notes asides', el)
        hasNotes = true
      }
    }
    for (const layer of lenses) {
      const over = attr(layer, 'data-lens-over')
      const inside = new Set(walk(layer))
      if (over !== undefined && ![...walk(node)].some(el => !inside.has(el) && attr(el, 'data-k') === over)) {
        report('lens-target-missing', 'data-lens-over names no element on this slide: ' + over, layer, 'data-lens-over', 'warning')
      }
    }
    // The default player morphs between source neighbours. A named cut uses its visible sequence.
    const paths = ['']
    if (attr(node, 'data-hidden') === undefined) for (const route of known) {
      if (!omitted.includes(route)) { paths.push(route); populated.add(route) }
    }
    const shared = paths.some(route => [...morphKeys].some(key => previousKeys.get(route)?.has(key)))
    if (attr(node, 'data-morph') !== undefined && !shared) {
      report('morph-no-shared-keys', 'Morph needs a shared data-k with the preceding slide.', node, 'data-morph', 'warning')
    }
    for (const route of paths) previousKeys.set(route, morphKeys)
  }
  const gap = source.slice(end).search(/\S/)
  if (gap !== -1) topLevel(end + gap)
  for (const route of routes ?? []) if (!populated.has(route.id)) {
    issues.push({ severity: 'error', code: 'empty-route', file: 'deck.json', message: 'No visible slides in route ' + route.title })
  }
  return issues
}

export async function lintDeck(files: DeckFiles): Promise<LintIssue[]> {
  const issues: LintIssue[] = []
  async function readRequired(file: string) {
    if (await files.exists(file)) return files.read(file)
    issues.push({ severity: 'error', code: 'missing-file', message: 'Missing required file ' + file, file, line: 1 })
    return undefined
  }
  const [manifest, slides] = await Promise.all([readRequired('deck.json'), readRequired('slides.html')])
  const checkedCss = new Set<string>()
  async function checkCss(file: string, text?: string) {
    if (checkedCss.has(file)) return
    checkedCss.add(file)
    await rewriteCss(text ?? await files.read(file), checker(file, assetDirectory(file)))
  }
  function checker(file: string, dir: string) {
    return async ({ url, line, slide }: AssetOccurrence) => {
      try {
        const asset = localAsset(url, dir)
        if (asset && !await files.exists(asset.path)) {
          issues.push({ severity: 'error', code: 'missing-asset', message: 'Missing local asset ' + asset.path, file, line, slide })
        } else if (asset?.path.toLowerCase().endsWith('.css')) await checkCss(asset.path)
      } catch (error) {
        issues.push({ severity: 'error', code: 'invalid-asset', message: (error as Error).message, file, line, slide })
      }
      return undefined
    }
  }
  let routes: DeckRoute[] | undefined
  let embeds: string[] | undefined
  if (manifest !== undefined) {
    const problems = lintManifest(manifest)
    issues.push(...problems)
    if (!problems.length) {
      const parsed = parseManifest(manifest)
      routes = parsed.routes ?? []
      embeds = parsed.embeds ?? []
      const theme = parsed.theme!
      if (theme !== 'default') {
        const path = themeStylesheet(theme)!
        const css = await readRequired(path)
        if (css !== undefined) await checkCss(path, css)
      }
    }
  }
  if (slides !== undefined) {
    issues.push(...lintSlides(slides, routes, embeds))
    await rewriteSlides(slides, checker('slides.html', ''))
  }
  if (await files.exists('deck.css')) await checkCss('deck.css')
  issues.push(...await lintBlocks(files, slides ?? '', checkCss))
  return issues
}

async function lintBlocks(files: DeckFiles, source: string, checkCss: (file: string) => Promise<void>) {
  const issues: LintIssue[] = []
  const used = new Map<string, { line: number; slide?: string }>()
  for (const slide of fragment(source).childNodes) {
    if (!isElement(slide) || !isSlide(slide)) continue
    for (const el of walk(slide)) {
      const name = attr(el, 'data-block')
      if (name !== undefined && blockName.test(name) && !used.has(name)) {
        used.set(name, { line: attrLocation(el, 'data-block')?.startLine ?? 1, slide: attr(slide, 'data-id') })
      }
    }
  }
  for (const [name, { line, slide }] of used) {
    if (!await files.exists(blockFiles(name).script)) {
      issues.push({ severity: 'error', code: 'missing-block-script', message: `Block "${name}" has no script ${blockFiles(name).script}`, file: 'slides.html', line, slide })
    }
  }
  for (const path of await blockFolder(files)) {
    const match = /^blocks\/([^/]+)\.(js|css)$/.exec(path)
    if (!match) continue
    const [, name, kind] = match
    if (!blockName.test(name!)) {
      issues.push({ severity: 'warning', code: 'invalid-block-name', message: 'Block files are named with lowercase slugs: ' + path, file: path })
    } else if (!used.has(name!)) {
      issues.push({ severity: 'warning', code: 'unused-block-script', message: 'No slide uses block "' + name + '"', file: path })
    }
    if (kind === 'css') await checkCss(path)
  }
  return issues
}
