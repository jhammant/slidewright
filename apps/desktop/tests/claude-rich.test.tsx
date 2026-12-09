// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Rich } from '../src/renderer/panels/claude/Rich'

describe('Claude reply formatting', () => {
  it('shows bold, code, headings and lists as elements and keeps the words', () => {
    // Arrange
    const reply = '## Done\nI changed **two** things in `deck.css`.\n\n- **Lists:** real bullets now\n- Chart on slide 6\n  still a placeholder\n\n1. First\n2. Second'

    // Act
    const { container } = render(<Rich text={reply} />)

    // Assert
    expect([...container.querySelectorAll('strong')].map(node => node.textContent)).toEqual(['Done', 'two', 'Lists:'])
    expect(container.querySelector('code')?.textContent).toBe('deck.css')
    expect([...container.querySelectorAll('ul > li')].map(node => node.textContent)).toEqual(['Lists: real bullets now', 'Chart on slide 6 still a placeholder'])
    expect([...container.querySelectorAll('ol > li')].map(node => node.textContent)).toEqual(['First', 'Second'])
    expect(container.textContent).not.toContain('**')
  })

  it('never turns reply text into HTML and leaves unfinished marks as typed', () => {
    // Arrange
    const reply = 'Use <img src=x onerror=alert(1)> and 2 * 3 * 4, then **unfinished'

    // Act
    const { container } = render(<Rich text={reply} />)

    // Assert
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('em, strong')).toBeNull()
    expect(container.textContent).toBe(reply)
  })
})
