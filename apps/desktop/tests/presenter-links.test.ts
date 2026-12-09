// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { slideLinks } from '../src/renderer/features/presenter/links'

describe('Presenter slide links', () => {
  it('lists slide links, return links and route switches as commands', () => {
    // Arrange
    const html = '<section id="q"><a href="#answer">See the  answer</a><a href="#chart/2">Full chart</a>' +
      '<a href="#@back">Return</a><a href="#" data-route="brief">Short version</a><a href="https://example.com">Web</a></section>'

    // Act
    const links = slideLinks(html)

    // Assert
    expect(links).toEqual([
      { label: 'See the answer', command: { type: 'goto', id: 'answer' } },
      { label: 'Full chart', command: { type: 'goto', id: 'chart', step: 2 } },
      { label: 'Return', command: { type: 'back' } },
      { label: 'Short version', command: { type: 'route', id: 'brief' } },
    ])
  })

  it('has nothing for a slide without links', () => {
    expect(slideLinks('<section id="a"><p>Plain</p></section>')).toEqual([])
    expect(slideLinks(undefined)).toEqual([])
  })
})
