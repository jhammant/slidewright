import { assetDirectory, inlineAssets, rewriteCss, rewriteSlides } from './assets.js'
import { blockFiles, blockNames, holdEmbeds } from './blocks.js'
import { attr, children, editAttr, escapeAttr, escapeText, fragment, isNotes, range, splice, walk, type Edit } from './html.js'
import { slideBlocks } from './layout.js'
import { parseManifest, themeStylesheet } from './manifest.js'
import type { AssembleOptions, AssembleResources, DeckFiles } from './types.js'

function withoutNotes(source: string) {
  const edits: Edit[] = []
  for (const root of children(fragment(source))) {
    for (const node of walk(root, true)) {
      if (isNotes(node)) {
        const r = range(node)
        if (!edits.length || edits.at(-1)!.end <= r.start) edits.push({ ...r, text: '' })
      }
    }
  }
  return splice(source, edits)
}

// A portable file omits hidden content, including attached comments. Remember
// removed Morph boundaries so named cuts and the default source order both work.
function stripHidden(source: string) {
  const edits: Edit[] = []
  const morph: string[] = []
  let previousHidden = false, visible = false
  for (const [section, block] of slideBlocks(source)) {
    const hidden = attr(section, 'data-hidden') !== undefined
    if (hidden) edits.push({ ...block, text: '' })
    else {
      visible = true
      if (previousHidden && attr(section, 'data-morph') !== undefined) {
        morph.push(attr(section, 'data-id') ?? '')
        edits.push(...editAttr(source, section, 'data-morph', null))
      }
    }
    previousHidden = hidden
  }
  if (!visible) throw new Error('The deck has no visible slides to export.')
  return { source: splice(source, edits), morph }
}

function folder(url: string) { return url.endsWith('/') ? url : url + '/' }

export async function assemble(files: DeckFiles, options: AssembleOptions, resources?: AssembleResources): Promise<string> {
  if (options.assets === 'inline' && !resources) throw new Error('Inline assembly requires runtime and theme resources')
  const [manifestText, source, deckCss, deckJs] = await Promise.all([
    files.read('deck.json'), files.read('slides.html'), files.exists('deck.css'), files.exists('deck.js')
  ])
  const manifest = parseManifest(manifestText)
  const theme = manifest.theme!
  const defaultTheme = theme === 'default'
  const themePath = themeStylesheet(theme)!
  const portable = options.stripHidden ? stripHidden(source) : undefined
  const content = portable?.source ?? source
  const morph = portable?.morph.length ? ' data-route-morph="' + escapeAttr(portable.morph.join(' ')) + '"' : ''
  let slides = holdEmbeds(options.stripNotes ? withoutNotes(content) : content)
  // Block files load after deck.css and before deck.js, in the order the slides first use them.
  const blocks = await Promise.all(blockNames(content).map(async name => {
    const { script, style } = blockFiles(name)
    const [js, css] = await Promise.all([files.exists(script), files.exists(style)])
    return { script: js ? script : undefined, style: css ? style : undefined }
  }))
  const head: string[] = []
  const scripts: string[] = []
  if (options.assets === 'link') {
    const base = folder(options.baseUrl || './')
    const runtime = folder(options.runtimeUrl || './')
    head.push(`<base href="${escapeAttr(base)}">`)
    // A relative base is already applied by the browser to each deck URL.
    const deck = /^(?:\/|[a-z][\w+.-]*:)/i.test(base) || base === './' ? base : ''
    const link = (url: string) => head.push(`<link rel="stylesheet" href="${escapeAttr(url)}">`)
    const script = (url: string) => scripts.push(`<script src="${escapeAttr(url)}"></script>`)
    link(defaultTheme ? runtime + 'themes/default/theme.css' : deck + themePath.split('/').map(encodeURIComponent).join('/'))
    link(runtime + 'runtime.css')
    if (deckCss) link(deck + 'deck.css')
    for (const block of blocks) if (block.style) link(deck + block.style)
    script(runtime + 'runtime.js')
    for (const block of blocks) if (block.script) script(deck + block.script)
    if (deckJs) script(deck + 'deck.js')
  } else {
    const resolve = inlineAssets(files)
    const themeText = defaultTheme ? resources!.defaultThemeCss : await files.read(themePath)
    const style = async (css: string, dir = '') => {
      const inlined = await rewriteCss(css, resolve(dir))
      head.push('<style>' + inlined.replace(/<\/style/gi, m => '<\\/' + m.slice(2)) + '</style>')
    }
    const script = (js: string) => scripts.push('<script>' + js.replace(/<\/script/gi, m => '<\\/' + m.slice(2)) + '</script>')
    await style(themeText, defaultTheme ? '' : assetDirectory(themePath))
    await style(resources!.runtimeCss)
    if (deckCss) await style(await files.read('deck.css'))
    for (const block of blocks) if (block.style) await style(await files.read(block.style), 'blocks')
    slides = await rewriteSlides(slides, resolve(''))
    script(resources!.runtimeJs)
    for (const block of blocks) if (block.script) script(await files.read(block.script))
    if (deckJs) script(await files.read('deck.js'))
  }
  const { width, height } = manifest.size!
  return ['<!doctype html>', `<html lang="${escapeAttr(manifest.lang!)}" data-mode="${escapeAttr(options.mode ?? 'present')}">`,
    '<head>', '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">', '<title>' + escapeText(manifest.title) + '</title>', ...head, '</head>',
    '<body>', `<main class="deck" data-width="${width}" data-height="${height}"${morph}${options.route ? ' data-route="' + escapeAttr(options.route) + '"' : ''}>`, slides, '</main>',
    '<script type="application/json" id="deck-manifest">' + manifestText.replaceAll('<', '\\u003c') + '</script>',
    ...scripts, '</body>', '</html>'].join('\n')
}
