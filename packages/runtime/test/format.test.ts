import { existsSync, readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'

const example = new URL('../../../examples/hello-deck/', import.meta.url)
const theme = new URL('../themes/default/', import.meta.url)
const read = (url: URL) => readFileSync(url, 'utf8')
const layouts = ['title', 'section', 'body', 'two-col', 'quote', 'big-number', 'image-full', 'image-right']

describe.each([
  { name: 'sample', folder: example, fragment: 'slides.html', css: 'deck.css' },
  { name: 'templates', folder: theme, fragment: 'templates.html', css: 'theme.css' }
])('$name', ({ name, folder, fragment, css }) => {
  it('obeys the fragment, identity, step, notes and local-asset rules in section 9', async () => {
    const win = new Window()
    try {
      const main = win.document.createElement('main')
      main.innerHTML = read(new URL(fragment, folder))
      const ids = new Set<string>()
      const offered = []
      const assetPaths: string[] = []

      for (const node of main.childNodes) {
        if (node instanceof win.Comment || (node instanceof win.Text && !node.data.trim())) continue
        expect(node).toBeInstanceOf(win.HTMLElement)
        const slide = node as InstanceType<typeof win.HTMLElement>
        expect(slide.matches('section.slide')).toBe(true)
        const id = slide.dataset.id ?? ''
        expect(id).toMatch(/^[a-z][a-z0-9-]*$/)
        expect(ids.has(id), id).toBe(false)
        ids.add(id)
        offered.push(layouts.find(layout => slide.classList.contains(layout)) ?? 'body')

        const keys = Array.from(slide.querySelectorAll('[data-k]'), el => el.getAttribute('data-k'))
        expect(new Set(keys).size, id).toBe(keys.length)
        for (const key of keys) expect(key, id).toMatch(/^[a-zA-Z0-9-]+$/)
        for (const el of slide.querySelectorAll('[data-s], [data-s-end]')) {
          const start = el.getAttribute('data-s')
          expect(start, id).toMatch(/^[0-9]+$/)
          expect(Number(start), id).toBeGreaterThan(0)
          const end = el.getAttribute('data-s-end')
          if (end !== null) {
            expect(end, id).toMatch(/^[0-9]+$/)
            expect(Number(end), id).toBeGreaterThan(Number(start))
          }
        }
        const notes = slide.querySelectorAll('.notes')
        expect(notes.length, id).toBeLessThanOrEqual(1)
        for (const note of notes) {
          expect(note.localName).toBe('aside')
          expect(note.parentElement).toBe(slide)
        }
        for (const el of slide.querySelectorAll('[src], [poster], [href]')) {
          for (const attr of ['src', 'poster', 'href']) {
            const path = el.getAttribute(attr)
            if (path) assetPaths.push(path)
          }
        }
      }
      for (const match of read(new URL(css, folder)).matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
        assetPaths.push(match[1]!)
      }

      for (const path of assetPaths) {
        if (!/^(?:https:|data:|#)/.test(path)) expect(existsSync(new URL(path, folder)), path).toBe(true)
      }
      expect(new Set(offered)).toEqual(new Set(layouts))
      if (name === 'templates') expect(offered).toHaveLength(layouts.length)
      else {
        expect(ids.size).toBeGreaterThanOrEqual(9)
        expect(ids.size).toBeLessThanOrEqual(12)
      }
    } finally {
      await win.happyDOM.close()
    }
  })
})

it('ships a named v1 deck and the manifest for its built-in theme', () => {
  const manifest = JSON.parse(read(new URL('deck.json', example)))
  const metadata = JSON.parse(read(new URL('theme.json', theme)))

  expect(manifest).toMatchObject({ format: 'slidewright/1', theme: 'default', title: expect.stringMatching(/\S/) })
  expect(metadata).toMatchObject({ name: expect.stringMatching(/\S/), version: expect.stringMatching(/\S/) })
})
