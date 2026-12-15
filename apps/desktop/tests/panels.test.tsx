// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { DeckSession } from '../src/main/session'
import { FormatPanel } from '../src/renderer/panels/format/FormatPanel'
import { StepsPanel } from '../src/renderer/panels/steps/StepsPanel'
import { SlidePanel } from '../src/renderer/panels/slide/SlidePanel'
import { choose, initial, receive, useEditor } from '../src/renderer/store'
import { connectAgent } from '../src/renderer/agent'
import { describe } from '../src/agent/inspect'
import { resolveRef } from '../src/agent/dom'
import type { ToAgent } from '../src/shared/agent-protocol'
import type { ElementRef } from '@slidewright/core'
import { copySample } from '../../../examples/copy-sample'

it('previews edits without saving, resets styles byte-for-byte, and reorders steps from the inspector', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-inspector-'))
  await copySample(dir)
  const disk = () => readFile(join(dir, 'slides.html'), 'utf8')
  const original = await disk()
  const stage = document.createElement('main')
  stage.className = 'deck'
  document.body.append(stage)
  const preview: ToAgent[] = []
  let ref: ElementRef = { slide: 'welcome', k: 'title' }
  function select(target: ElementRef) {
    ref = target
    const selection = describe(resolveRef(stage, ref) ?? null, stage)
    if (selection) selection.swatches = { '--accent': '#345678' }
    useEditor.setState({ element: selection })
  }
  const disconnect = connectAgent(msg => {
    preview.push(msg)
    if (msg.type === 'select' && msg.ref) select(msg.ref)
  })
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => {
      useEditor.setState(prev => receive(prev, { deck, recent: [] }))
      stage.innerHTML = useEditor.getState().html.welcome!
      select(ref)
    } })
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { apply: session.apply.bind(session) } })
  try {
    const format = render(<FormatPanel />)
    const size = screen.getByRole('spinbutton', { name: 'Font size' })

    fireEvent.change(size, { target: { value: '80' } })
    expect(preview.at(-1)).toMatchObject({ type: 'previewStyle', props: { 'font-size': '80px' } })
    expect(await disk()).toBe(original)
    fireEvent.blur(size)
    await waitFor(() => expect(session.doc.element(ref)?.style['font-size']).toBe('80px'))
    fireEvent.click(screen.getByRole('button', { name: 'Colour --accent' }))
    await waitFor(() => expect(session.doc.element(ref)?.style.color).toBe('var(--accent)'))
    fireEvent.click(screen.getByRole('button', { name: 'Reset font size' }))
    await waitFor(() => expect(session.doc.element(ref)?.style['font-size']).toBeUndefined())
    fireEvent.click(screen.getByRole('button', { name: 'Reset colour' }))
    await session.flush()
    expect(await disk()).toBe(original)
    format.unmount()
    render(<StepsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Appear on a new step' }))
    await waitFor(() => expect(session.doc.element(ref)?.step).toBe(1))
    const onLoad = screen.getByRole('region', { name: 'On load' })
    fireEvent.click(within(onLoad).getByRole('button', { name: 'p lede' }))
    fireEvent.click(screen.getByRole('button', { name: 'Appear on a new step' }))
    await waitFor(() => expect(session.doc.element(ref)?.step).toBe(2))
    const beforeReorder = session.doc.source
    fireEvent.click(screen.getByRole('button', { name: 'Move step 2 earlier' }))
    await waitFor(() => expect(session.doc.element(ref)?.step).toBe(1))
    expect(session.doc.element({ slide: 'welcome', k: 'title' })!.step).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Step back' }))
    expect(useEditor.getState()).toMatchObject({ allSteps: false, step: 1 })
    await act(async () => { await session.travel(false); await session.flush() })
    expect(await disk()).toBe(beforeReorder)
  } finally {
    cleanup()
    disconnect()
    useEditor.setState(initial)
    stage.remove()
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('enables Morph for a shared key and changes just the incoming attribute, including after undo', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-morph-'))
  const slide = (id: string, key: string) =>
    `<section class='slide' data-id='${id}'  >\r\n  <p data-k="${key}">A paper boat</p>\r\n</section>`
  const original = [slide('fold', 'boat'), '<!-- keep -->', slide('float', 'boat'), slide('shore', 'tree')].join('\r\n')
  const json = '{"format":"slidewright/1", "title":"Fold", "extra": [ 1 ]}'
  await Promise.all([writeFile(join(dir, 'deck.json'), json), writeFile(join(dir, 'slides.html'), original)])
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => useEditor.setState(prev => receive(prev, { deck, recent: [] })) })
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { apply: session.apply.bind(session) } })
  try {
    render(<SlidePanel />)
    const toggle = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Morph from previous slide' })
    expect(toggle().disabled).toBe(true)
    expect(screen.getByText('The first slide has no previous slide.')).toBeTruthy()
    act(() => choose('shore'))
    expect(toggle().disabled).toBe(true)
    expect(screen.getByText('The slides share no element keys (data-k).')).toBeTruthy()
    act(() => choose('float'))
    expect(toggle().disabled).toBe(false)

    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().checked).toBe(true))
    await session.flush()
    expect(await readFile(join(dir, 'slides.html'), 'utf8')).toBe(original.replace("data-id='float'", "data-id='float' data-morph=\"\""))
    await act(async () => { await session.travel(false); await session.flush() })
    expect(await readFile(join(dir, 'slides.html'), 'utf8')).toBe(original)

    const seconds = screen.getByRole('spinbutton', { name: 'Loop seconds' })
    fireEvent.change(seconds, { target: { value: '1.5' } })
    fireEvent.blur(seconds)
    await waitFor(() => expect(session.doc.source).toBe(original.replace("data-id='float'", "data-id='float' data-loop-seconds=\"1.5\"")))

    await act(async () => { await session.rememberLoopSeconds(2.5); await session.flush() })
    expect(await readFile(join(dir, 'deck.json'), 'utf8')).toBe(json.replace('}', ', "loopSeconds":2.5}'))
  } finally {
    cleanup()
    useEditor.setState(initial)
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('offers Morph in the Slide inspector when the selected cut skips an unrelated predecessor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-morph-route-'))
  const html = '<section class=slide data-id=a><p data-k=boat>Boat</p></section>' +
    '<section class=slide data-id=b data-exclude-routes=short><p data-k=tree>Tree</p></section>' +
    '<section class=slide data-id=c><p data-k=boat>Boat</p></section>'
  await writeFile(join(dir, 'slides.html'), html)
  await writeFile(join(dir, 'deck.json'), '{"format":"slidewright/1","title":"Walk","routes":[{"id":"short","title":"Short"}]}')
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => useEditor.setState(prev => receive(prev, { deck, recent: [] })) })
  try {
    act(() => choose('c'))
    render(<SlidePanel />)
    const morph = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Morph from previous slide' })
    expect(morph.disabled).toBe(true)

    act(() => useEditor.setState({ route: 'short' }))

    expect(morph.disabled).toBe(false)
  } finally {
    cleanup()
    useEditor.setState(initial)
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('retains the image selection by key when a link wrapper changes its element path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sw-image-link-'))
  const html = '<section class=slide data-id=gate><img alt="Reeds" src="data:,"></section>'
  await writeFile(join(dir, 'slides.html'), html)
  await writeFile(join(dir, 'deck.json'), '{"format":"slidewright/1","title":"Walk"}')
  const stage = document.createElement('main')
  document.body.append(stage)
  let ref: ElementRef = { slide: 'gate', path: [0] }
  function select(target: ElementRef) {
    ref = target
    useEditor.setState({ element: describe(resolveRef(stage, ref) ?? null, stage) })
  }
  const off = connectAgent(msg => { if (msg.type === 'selectRefs' && msg.refs[0]) select(msg.refs[0]) })
  const session = await DeckSession.open(dir, { templates: resolve('../../packages/runtime/themes/default/templates.html'),
    changed: deck => {
      useEditor.setState(prev => receive(prev, { deck, recent: [] }))
      stage.innerHTML = useEditor.getState().html.gate!
      select(ref)
    } })
  Object.defineProperty(window, 'slidewright', { configurable: true, value: { apply: session.apply.bind(session) } })
  try {
    render(<FormatPanel />)

    fireEvent.change(screen.getByLabelText('Link to slide…'), { target: { value: 'gate' } })

    await waitFor(() => expect(useEditor.getState().element).toMatchObject({ tag: 'img', ref: { k: 'img', path: [0, 0] } }))
    const alt = screen.getByRole('textbox', { name: 'Alt text' })
    fireEvent.change(alt, { target: { value: 'Winter reeds' } })
    fireEvent.blur(alt)
    await waitFor(() => expect(session.doc.element(ref)?.attrs.alt).toBe('Winter reeds'))
    await act(async () => { await session.travel(false); await session.travel(false) })
    expect(session.doc.source).toBe(html)
  } finally {
    cleanup()
    off()
    stage.remove()
    useEditor.setState(initial)
    await session.close()
    await rm(dir, { recursive: true, force: true })
  }
})
