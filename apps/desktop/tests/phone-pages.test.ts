import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Window } from 'happy-dom'
import { readableNotes } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { shareHtml } from 'slidewright/decks'
import { audiencePage, remotePage } from '../src/main/features/present/link-pages'

const windows: Window[] = []
function phone(path: string) {
  const win = new Window({ url: 'http://127.0.0.1:4000/' + path, width: 360, height: 740,
    settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true,
      disableCSSFileLoading: true, disableJavaScriptFileLoading: true } })
  const stream = Object.assign(new win.EventTarget(), { onmessage: vi.fn(), onerror: vi.fn() })
  Object.assign(win, { EventSource: class { constructor() { return stream } } })
  windows.push(win)
  return { win, doc: win.document, message: (state: unknown) => stream.onmessage({ data: JSON.stringify(state) }), stream }
}
afterEach(async () => { await Promise.all(windows.splice(0).map(win => win.happyDOM.close())) })

it('renders remote notes as readable, inert text and disables commands across a disconnect', async () => {
  const { win, doc, message, stream } = phone('r/test')
  const fetch = vi.fn(async () => ({ ok: true }))
  Object.assign(win, { fetch })
  const notes = readableNotes('<p>Begin &amp; pause.</p><ul><li>&lt;img src=x&gt;</li></ul><script>private script</script>')
  const state = { slideId: 'peak', title: 'The ridge', nextTitle: 'The tarn', index: 2, count: 4,
    steps: 2, step: 1, notes, elapsedMs: 65000, running: false, blank: false }
  doc.write(remotePage().html)

  message(state)
  doc.querySelector('button#next')!.dispatchEvent(new win.MouseEvent('click', { bubbles: true }))

  expect(doc.getElementById('position')!.textContent).toBe('Slide 3 of 4 · Step 1 of 2')
  expect(doc.getElementById('elapsed')!.textContent).toBe('1:05')
  expect(doc.querySelector('#notes p')?.textContent).toBe('Begin & pause.')
  expect(doc.querySelector('#notes li')?.textContent).toBe('<img src=x>')
  expect(doc.querySelector('#notes img')).toBeNull()
  expect(doc.getElementById('notes')!.textContent).not.toContain('private script')
  expect(fetch).toHaveBeenCalledWith('/r/test/command', expect.objectContaining({ method: 'POST', body: '{"type":"next"}' }))
  await Promise.resolve()
  stream.onerror()
  expect(doc.getElementById('status')!.textContent).toBe('Disconnected')
  expect(doc.querySelector('button:disabled')).not.toBeNull()
  message({ ...state, blank: true })
  expect(doc.getElementById('blank')!.textContent).toBe('Restore Screen')
  expect(doc.getElementById('status')!.textContent).toBe('Connected')
})

it('runs the exported deck and follows live builds, holds while paused and catches up on resume', async () => {
  const { win, doc, message } = phone('a/test')
  const html = await shareHtml(nodeFiles(resolve('../../examples/hello-deck')), true, true)
  const page = audiencePage(html)
  doc.write(page.html)
  await win.happyDOM.waitUntilComplete()
  const button = doc.querySelector('button')!
  const current = () => win.eval('window.deck.current')

  message({ slideId: 'landmarks', step: 2 })
  expect(current()).toMatchObject({ id: 'landmarks', step: 2 })
  button.click()
  message({ slideId: 'field-note', step: 0 })

  expect(current()).toMatchObject({ id: 'landmarks', step: 2 })
  expect(button.textContent).toBe('Follow presenter')
  button.click()
  expect(current()).toMatchObject({ id: 'field-note', step: 0 })
  expect(doc.querySelectorAll('aside.notes,section[data-hidden],.deck-view-toggle')).toHaveLength(0)
  expect(page.html).not.toContain('Invite the audience to follow')
  expect(page.html).not.toContain('The high-water route')
  expect(page.policy).not.toMatch(/script-src[^;]*'unsafe-inline'/)
  expect(doc.querySelectorAll('script:not([nonce])')).toHaveLength(0)
})

it('keeps camera elements still on audience phones', () => {
  const exported = '<!doctype html><html lang="en"><body><main class="deck"><section class="slide" data-id="host">' +
    '<div data-camera data-k="camera"></div></section></main></body></html>'

  const page = audiencePage(exported)

  expect(page.html).toContain('<html lang="en" data-cameras="off">')
})

it('removes notes and hidden sections from dialect markup including templates and nested sections', () => {
  const exported = '<main><section>Visible<aside class="other notes">Private line</aside>' +
    '<template><aside class="notes">Private template</aside></template>' +
    '<section data-visibility="hidden">Private detour</section></section></main>'

  const page = audiencePage(exported)

  expect(page.html).toContain('Visible')
  expect(page.html).not.toContain('Private')
  expect(page.html).toContain('Follow presenter')
})

it('numbers a public slide on the live route on connect and after switching back to All slides', async () => {
  const { doc, win, message } = phone('a/route')
  doc.write(audiencePage(await shareHtml(nodeFiles(resolve('../../examples/hello-deck')), true, true)).html)
  await win.happyDOM.waitUntilComplete()
  const position = { slideId: 'landmarks', step: 1 }
  const number = () => doc.querySelector('[data-active]')?.getAttribute('data-n')

  message({ ...position, route: 'short-walk' })
  const short = number()
  message({ ...position, route: '' })

  expect(short).toBe('4')
  expect(number()).toBe('6')
  expect(doc.querySelector('aside.notes, section[data-hidden]')).toBeNull()
})
