import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { DeckDoc, parseManifest, type DeckFiles } from '@slidewright/core'
import type { Scope } from '../../../shared/claude'

const templates = import.meta.glob<string>('./prompts/*.txt', { eager: true, query: '?raw', import: 'default' })
export function template(name: string, values: Record<string, string> = {}) {
  const source = templates['./prompts/' + name + '.txt']
  if (!source) throw new Error('Unknown Claude action.')
  return source.replace(/^#.*\n/, '').trim().replace(/{{(\w+)}}/g, (_, key: string) => values[key] ?? '')
}

export async function systemPrompt(files: DeckFiles, defaultCss: string) {
  const manifest = parseManifest(await files.read('deck.json'))
  const css = manifest.theme === 'default' ? await readFile(defaultCss, 'utf8')
    : await files.read(posix.join(manifest.theme!, 'theme.css'))
  const classes = [...new Set([...css.matchAll(/\.([_a-z][\w-]*)/gi)].map(m => m[1]))]
  const deckCss = (await files.exists('deck.css')) ? await files.read('deck.css') : ''
  const properties = [...new Set([...(css + '\n' + deckCss).matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map(m => m[1] + ': ' + m[2]!.trim()))]
  return template('system', { format: template('format'), theme: 'Design size ' + manifest.size!.width + ' × ' +
    manifest.size!.height + ' px. Theme classes: ' + classes.join(', ') + '. CSS variables: ' + properties.join(', ') +
    (typeof manifest.durationMinutes === 'number' ? '. Talk duration: ' + manifest.durationMinutes + ' minutes.' : '') })
}

export function scopePrompt(doc: DeckDoc, scope: Scope, request: string) {
  if (scope.kind === 'deck') return 'Scope: whole deck.\n' + doc.source + '\n\nRequest: ' + request
  const ids = scope.kind === 'slides' ? scope.ids : [scope.ref.slide]
  if (!ids.length || ids.some(id => !doc.slide(id))) throw new Error('Choose slides in the current deck.')
  let context = 'Scope: ' + scope.kind + '. Slide ids: ' + ids.join(', ')
  if (scope.kind === 'element') {
    const el = doc.element(scope.ref)
    if (!el) throw new Error('Select the element again. It has changed.')
    context += '\nElement ref: ' + JSON.stringify(el.ref) + '\n' + doc.source.slice(el.range.start, el.range.end)
  }
  for (const id of ids) context += '\n' + doc.slideHtml(id)
  return context + '\n\nRequest: ' + request
}
