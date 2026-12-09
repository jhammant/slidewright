// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { pageController } from '../src/agent/presentation'
import type { PageReport } from '../src/shared/presentation'

it('reports route positions and appendix origins from the Stage and honours remote next', () => {
  const html = {
    gate: '<section class=slide data-id=gate><a href="#appendix">Detail</a></section>',
    marsh: '<section class=slide data-id=marsh data-exclude-routes=brief></section>',
    pier: '<section class=slide data-id=pier></section>',
    appendix: '<section class=slide data-id=appendix data-hidden></section>'
  }
  document.body.innerHTML = '<main class=deck>' + Object.values(html).join('\n') +
    '</main><script id="deck-manifest" type="application/json">{"routes":[{"id":"brief","title":"Brief walk"}]}</script>'
  const main = document.querySelector('main')!
  const report = vi.fn<(message: PageReport) => void>()
  const send = pageController(main, false, report)
  window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
  send({ type: 'sync', route: 'brief', revision: 1, source: { order: Object.keys(html), html },
    position: { slideId: 'gate', index: 0, step: 0, steps: 0 }, blank: false })

  main.querySelector('a')!.click()
  expect(report.mock.lastCall?.[0]).toMatchObject({ route: 'brief', backTarget: 'gate', current: { id: 'appendix', index: -1 } })
  send({ type: 'back' })
  send({ type: 'next' })

  expect(report.mock.lastCall?.[0]).toMatchObject({ route: 'brief', current: { id: 'pier', index: 1 } })
  expect(window.deck.count).toBe(2)
  send({ type: 'route', id: '' })
  expect(report.mock.lastCall?.[0]).toMatchObject({ current: { id: 'pier', index: 2 } })
  send({ type: 'prev' })
  expect(window.deck.current.id).toBe('marsh')
})

it('restores a nested appendix visit after a Stage reload and returns through both original builds', () => {
  const html = {
    first: '<section class=slide data-id=first>Opening</section>',
    shore: '<section class=slide data-id=shore><a data-s=2 href="#map/1">Map</a></section>',
    map: '<section class=slide data-id=map data-hidden><a data-s=1 href="#detail">Detail</a></section>',
    detail: '<section class=slide data-id=detail data-hidden>Detail</section>'
  }
  const source = { order: Object.keys(html), html }
  const script = readFileSync('../../packages/runtime/src/runtime.js', 'utf8')
  const report = vi.fn<(message: PageReport) => void>()
  function load() {
    document.body.innerHTML = '<main class=deck>' + Object.values(html).join('\n') + '</main>'
    const send = pageController(document.querySelector('main')!, false, report)
    window.eval(script)
    return send
  }
  const send = load()
  send({ type: 'sync', source, revision: 1, position: { slideId: 'shore', index: 1, step: 2, steps: 2 }, blank: false })
  document.querySelector<HTMLElement>('[data-active] a')!.click()
  document.querySelector<HTMLElement>('[data-active] a')!.click()
  const last = report.mock.lastCall![0]
  if (last.type !== 'current') throw new Error('Missing Stage position')
  expect(last.jumpHistory).toEqual([{ id: 'shore', step: 2 }, { id: 'map', step: 1 }])

  const reload = load()
  reload({ type: 'sync', source, revision: 2, position: { slideId: last.current.id, index: -1, step: 0, steps: 0,
    jumpHistory: last.jumpHistory }, blank: false })

  expect(window.deck.current.id).toBe('detail')
  reload({ type: 'back' })
  expect(window.deck.current).toMatchObject({ id: 'map', step: 1 })
  reload({ type: 'next' })
  expect(window.deck.current).toMatchObject({ id: 'shore', step: 2 })
  expect(window.deck.backTarget).toBeUndefined()
})

it('reports Back consuming the last caller after ordinary navigation already returned to its build', () => {
  const html = { a: '<section class=slide data-id=a><a href="#b">Next topic</a></section>',
    b: '<section class=slide data-id=b>Map</section>' }
  document.body.innerHTML = '<main class=deck>' + Object.values(html).join('') + '</main>'
  const main = document.querySelector('main')!
  const report = vi.fn<(message: PageReport) => void>()
  const send = pageController(main, false, report)
  window.eval(readFileSync('../../packages/runtime/src/runtime.js', 'utf8'))
  send({ type: 'sync', revision: 3, source: { order: ['a', 'b'], html }, blank: false,
    position: { slideId: 'a', index: 0, step: 0, steps: 0 } })
  main.querySelector('a')!.click()
  send({ type: 'goto', id: 'a', step: 0 })
  expect(report.mock.lastCall?.[0]).toMatchObject({ backTarget: 'a', current: { id: 'a' } })
  report.mockClear()

  send({ type: 'back' })

  expect(report).toHaveBeenLastCalledWith({ type: 'current', revision: 3, current: { id: 'a', index: 0, step: 0, steps: 0 } })
})
