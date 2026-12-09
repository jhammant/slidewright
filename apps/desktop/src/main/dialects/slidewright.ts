import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { assemble, DeckDoc, lintDeck, parseManifest, updateManifest, type DeckFiles } from '@slidewright/core'
import { shareHtml } from 'slidewright/decks'
import type { Dialect } from '../../shared/dialect'
import { missing } from '../files'

export const themeFolder = (json: string) => posix.normalize(parseManifest(json).theme!).replace(/\/$/, '')
const list = (files: DeckFiles, folder: string) => files.list(folder).catch(error => { if (!missing(error)) throw error; return [] })
export async function themeEntries(files: DeckFiles, theme: string) {
  if (theme === 'default') return []
  if (theme === '.') return ['theme.css', 'theme.json', 'templates.html', ...await list(files, 'fonts'), ...await list(files, 'assets')]
  return (await list(files, theme)).filter(path => !path.split('/').some(part => part.startsWith('.')))
}

export function slidewright(templates: string): Dialect {
  return { id: 'slidewright', name: 'Slidewright', priority: 0,
    detect: async files => await files.exists('deck.json') && await files.exists('slides.html'),
    async open(files) {
      const manifest = parseManifest(await files.read('deck.json'))
      const read = () => files.read('slides.html')
      const write = (source: string) => files.write('slides.html', source)
      let notesSource: string | undefined
      let notes = new Map<string, string>()
      return { title: manifest.title, size: manifest.size!, manifest, stylesheet: 'deck.css', slides: { read, write, watch: ['slides.html', 'deck.json'] },
        async copyFiles() {
          const paths = ['slides.html','deck.json','deck.css','deck.js', ...await list(files, 'assets'), ...await list(files, 'blocks'), ...await themeEntries(files, themeFolder(JSON.stringify(manifest)))]
          const found = []
          for (const path of new Set(paths)) if (await files.exists(path)) found.push(path)
          return found
        },
        page: (mode, ctx) => assemble({ ...files, read: path => path === 'slides.html' ? Promise.resolve(ctx.source) : files.read(path) },
          { mode, assets: 'link', baseUrl: ctx.baseUrl, runtimeUrl: ctx.runtimeUrl }),
        notes: { format: 'html', read: async (id, source) => {
          if (notesSource !== source) {
            notesSource = source
            notes = new Map(DeckDoc.parse(source).slides().map(s => [s.id, s.notes]))
          }
          return notes.get(id) ?? ''
        },
          write: async (id, html) => write(DeckDoc.parse(await read()).apply({ type: 'setNotes', id, html }).doc.source) },
        setTitle: async title => files.write('deck.json', updateManifest(await files.read('deck.json'), { title })),
        lint: () => lintDeck(files), exportHtml: options => shareHtml(files, options.stripNotes, options.present ?? true, options.route),
        capabilities: { preview: 'patch', move: 'translate', steps: 'attributes',
          async newSlideTemplates() {
            const path = posix.join(manifest.theme!, 'templates.html')
            const html = manifest.theme === 'default' ? await readFile(templates, 'utf8') : await files.exists(path) ? await files.read(path) : ''
            const doc = DeckDoc.parse(html)
            return doc.slides().map(s => ({ name: s.title, html: doc.slideHtml(s.id) }))
          } }
      }
    } }
}
