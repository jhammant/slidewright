import { DeckDoc } from '@slidewright/core'
import { Lexer, Marked, type Token } from 'marked'
import { sanitizeHtml } from './markdown-html'
import { emptyDeck, escape, imageExtension, section } from './deck'

interface Options { title?: string; unavailable?: ReadonlySet<string> }

function outline(source: string) {
  // Isolate the outline markers from adjacent paragraphs without disturbing code.
  // Lex the entire document once so reference links can be defined on another slide.
  let fence = ''
  const markedSource = source.split('\n').map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = ''
    } else if (marker) fence = marker[1]!
    else if (/^ {0,3}(?:(?:---|\?\?\?)[ \t]*$|Note:(?:[ \t]|$))/i.test(line)) return '\n' + line + '\n'
    return line
  }).join('\n')
  const tokens = Lexer.lex(markedSource)
  const divider = (t: Token) => t.type === 'hr' && t.raw.trim() === '---'
  const inline = new Lexer()
  inline.tokens.links = tokens.links
  let previous: Token | undefined
  const slides: { body: Token[]; notes: Token[] }[] = []
  let body: Token[] = [], notes: Token[] = [], inNotes = false
  function finish() {
    if (body.length || notes.length) slides.push({ body, notes })
    body = []
    notes = []
    inNotes = false
    previous = undefined
  }
  for (const token of tokens) {
    if (divider(token)) { finish(); continue }
    if (token.type === 'space') continue
    if (token.type === 'heading' && token.depth <= 2) {
      const subtitle = !inNotes && previous?.type === 'heading' && previous.depth === 1 && token.depth === 2
      if (!subtitle) finish()
    }
    previous = token
    if (token.type === 'def') continue
    const marker = token.type === 'paragraph' && /^(?:Note:(?:[ \t]+(.*))?|\?\?\?)$/i.exec(token.raw.trim())
    if (marker && !inNotes) {
      inNotes = true
      const text = marker[1]
      if (text) notes.push({ type: 'paragraph', raw: text, text, tokens: inline.inlineTokens(text) })
    } else {
      (inNotes ? notes : body).push(token)
    }
  }
  finish()
  return slides
}

/** Styles for decks made from a Markdown outline: the tables, quotes, code and pictures an outline uses.
 * Written once into the new deck's deck.css, where it can be edited like any other deck style. */
const markdownCss = `/* Added by the Markdown import. Edit freely. */
.deck .slide table { border-collapse: collapse; margin: 0.6em 0; font-size: 0.9em; }
.deck .slide th, .deck .slide td { padding: 0.35em 0.9em; border-bottom: 2px solid color-mix(in srgb, currentColor 18%, transparent); text-align: left; }
.deck .slide th { font-weight: 650; border-bottom-color: currentColor; }
.deck .slide blockquote { margin: 0.8em 0; padding: 0.1em 0 0.1em 0.9em; border-left: 6px solid color-mix(in srgb, currentColor 35%, transparent); font-style: italic; }
.deck .slide pre { margin: 0.6em 0; padding: 0.7em 0.9em; border-radius: 12px; background: color-mix(in srgb, currentColor 8%, transparent); font-size: 0.7em; line-height: 1.45; overflow: hidden; white-space: pre-wrap; }
.deck .slide code { font-family: ui-monospace, "SF Mono", Menlo, monospace; }
.deck .slide :not(pre) > code { padding: 0.05em 0.3em; border-radius: 6px; background: color-mix(in srgb, currentColor 8%, transparent); font-size: 0.9em; }
/* A picture gets a definite height: a slide is a column that shrink-wraps its items, so a picture with
   only a percentage size (or an SVG with no size of its own) would collapse to nothing. */
.deck .slide p:has(> img) { align-self: stretch; margin: 0; }
.deck .slide p > img { display: block; height: 460px; width: auto; max-width: 100%; object-fit: contain; object-position: left center; }
`
export function importMarkdown(text: string, options: Options = {}) {
  let source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const front = /^---[^\S\n]*\n([\s\S]*?)\n---[^\S\n]*(?:\n|$)/.exec(source)
  let metadataTitle: string | undefined
  if (front) {
    const firstKey = front[1]!.split('\n').find(line => line.trim() && !line.startsWith('#'))
    if (firstKey && /^[\w-]+:/.test(firstKey) && !/^Note:/i.test(firstKey)) {
      metadataTitle = /^title:[ \t]*(.+)$/mi.exec(front[1]!)?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2')
      source = source.slice(front[0].length)
    }
  }
  const title = options.title?.trim() || metadataTitle
  const deck = emptyDeck(title || 'Imported outline')
  deck.deckCss = markdownCss
  const assets = new Map<string, string>()
  const slides = outline(source)
  if (!slides.length) throw new Error('The Markdown outline is empty.')
  const md = new Marked()
  for (const [index, { body, notes }] of slides.entries()) {
    const slide = index + 1
    const report = (message: string) => deck.report.push({ slide, message })
    function localAsset(href: string, picture: boolean) {
      let path: string
      try { path = decodeURIComponent(href.split(/[?#]/)[0]!) } catch { return }
      if (/^(?:\/|[\w+.-]+:)|[\\\x00-\x1f]/.test(path) || path.split('/').includes('..') || options.unavailable?.has(path)) return
      const ext = imageExtension(path) ?? (!picture && /\.(pdf|txt|md|markdown|pptx|mp[34]|webm|ogg|wav)$/i.exec(path)?.[1]?.toLowerCase())
      if (!ext) return
      let name = assets.get(path)
      if (!name) {
        name = (imageExtension(path) ? 'image-' : 'file-') + (assets.size + 1) + '.' + ext
        assets.set(path, name)
        deck.assets.push({ name, source: path })
      }
      return 'assets/' + name
    }
    function resource(href: string, picture: boolean) {
      if (!picture && /^(https?:\/\/|mailto:|tel:|#)/i.test(href)) return href
      const path = localAsset(href, picture)
      if (path) return path + (picture ? '' : href.match(/#.*$/)?.[0] ?? '')
      report((picture ? 'Skipped image ' : 'Skipped link to ') + href)
    }
    const render = (tokens: Token[]) => sanitizeHtml(md.parser(tokens), resource, report)
    const html = render(body)
    const heading = DeckDoc.parse('<section class="slide">' + html + '</section>').slides()[0]?.title
    const codeTitle = body.length === 1 && body[0]?.type === 'code' && body[0].text.trim().split('\n')[0]?.slice(0, 80)
    const name = heading || (!index && title) || codeTitle || 'Slide ' + slide
    if (!index && !title && heading) deck.manifest.title = heading
    const content = !index && title && !heading ? `<h1>${escape(title)}</h1>\n${html}` : html
    deck.slidesHtml += section(slide, name, content, render(notes), index ? '' : ' title')
  }
  return deck
}
