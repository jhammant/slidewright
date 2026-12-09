import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Window } from 'happy-dom'
import { afterEach, expect, it } from 'vitest'
import { DeckDoc } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { shareHtml } from 'slidewright/decks'
import { defaultOptions } from '../src/shared/export'
import { layOutPages, overflowingSlides } from '../src/main/features/export/page'
import { pagePlan } from '../src/main/features/export/plan'

const windows: Window[] = []
const sample = resolve('../../examples/hello-deck')

function windowAt(url: string) {
  const win = new Window({ url, settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true,
    disableCSSFileLoading: true, disableJavaScriptFileLoading: true } })
  windows.push(win)
  return win
}
afterEach(async () => { await Promise.all(windows.splice(0).map(win => win.happyDOM.close())) })

it('runs the inlined player and deck script at a file URL with only visible slides and embedded images', async () => {
  const html = await shareHtml(nodeFiles(sample))
  const win = windowAt(pathToFileURL(resolve('field copy.html')).href)

  win.document.write(html)
  await win.happyDOM.waitUntilComplete()
  const player = win.eval('window.deck')
  player.goto('landmarks', 3)

  expect(win.location.protocol).toBe('file:')
  expect(player.count).toBe(10)
  expect(win.document.querySelectorAll('aside.notes')).toHaveLength(0)
  expect(win.document.querySelector('.crossing-traced')?.getAttribute('data-id')).toBe('landmarks')
  expect(Array.from(win.document.querySelectorAll('img')).every(img => img.src.startsWith('data:'))).toBe(true)
})

it('freezes real runtime build states, executes deck hooks and prints notes once after the last state', async () => {
  const win = windowAt('https://example.test/?mode=print')
  const source = await readFile(resolve(sample, 'slides.html'), 'utf8')
  win.document.body.innerHTML = '<main class="deck">' + source + '</main>'
  win.eval(await readFile(resolve('../../packages/runtime/src/runtime.js'), 'utf8'))
  win.eval(await readFile(resolve(sample, 'deck.js'), 'utf8'))
  const pages = pagePlan(DeckDoc.parse(source).slides(), { ...defaultOptions, builds: true, includeHidden: true, notesPages: true })

  win.eval('(' + layOutPages.toString() + ')(' + JSON.stringify(pages) + ', true)')

  const output = Array.from(win.document.querySelectorAll('.deck > section'))
  expect(output).toHaveLength(28)
  const crossing = output.filter(s => s.getAttribute('data-id') === 'landmarks')
  expect(crossing.map(s => s.getAttribute('data-step'))).toEqual(['0', '1', '2', '3', null])
  expect(crossing.map(s => s.querySelector('[data-k="turn"]')?.classList.contains('is-on'))).toEqual([false, true, false, false, undefined])
  expect(crossing[3]!.classList.contains('crossing-traced')).toBe(true)
  expect(crossing[4]!.textContent).toContain('At the gate, point out')
  expect(win.document.querySelector('[data-id="high-water"]')?.hasAttribute('data-hidden')).toBe(false)
})

it('detects a child crossing a slide edge and ignores elements without a rendered box', () => {
  const win = windowAt('https://example.test/')
  win.document.body.innerHTML = '<main class="deck"><section class="slide" data-id="a"><p></p></section>' +
    '<section class="slide" data-id="b"><p></p><aside></aside></section></main>'
  const rect = (right: number) => new win.DOMRect(0, 0, right, 60)
  win.document.querySelectorAll('section,p,aside').forEach(el => {
    const right = el.matches('aside, [data-id="a"] p') ? 101 : 100
    Object.assign(el, { getBoundingClientRect: () => rect(right), getClientRects: () => el.matches('aside') ? [] : [rect(right)] })
    el.setAttribute('style', 'visibility:visible')
  })

  const overflow = win.eval('(' + overflowingSlides.toString() + ')()')

  expect(overflow).toEqual(['a'])
})
