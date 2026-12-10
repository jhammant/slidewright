import type { ElementRef } from '@slidewright/core'
import { forwardedPointers, type FromAgent, type ToAgent } from '../shared/agent-protocol'
import { capabilities, cleanInline, editable, layoutRect, originalAttributes, patchSlides, refFor, resolveRef, tiltedCorners, trying } from './dom'
import { describe, needsInlineBox, offsetOf, setOffset } from './inspect'
import { bounds } from './geometry'
import { clickTarget, contentRoot, groupMembers, isLayer, layerTree, onCanvas, selectMembers } from './selection'
import { manipulate } from './manipulate'
import { shapeFrame } from './frame-shape'
import { pointing } from './pointing'

export function startAgent(origin: string, main: HTMLElement) {
  const post = (message: FromAgent) => window.parent.postMessage(message, origin)
  const sources = document.createElement('template')
  sources.content.append(...Array.from(main.children, el => el.cloneNode(true)))
  // Held in the template's inert document: in the live one, adopted images would start loading their source URLs.
  const editableSource = sources.content.ownerDocument.createDocumentFragment()
  let initialPatch = true
  const layer = document.createElement('div')
  layer.ariaHidden = 'true'
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647'
  document.body.append(layer)
  function outline(solid: boolean) {
    const el = document.createElement('div')
    el.style.cssText = 'display:none;position:absolute;box-sizing:border-box;color:#3976c5;border:2px ' + (solid ? 'solid' : 'dashed') + ' currentcolor'
    // A tilted element is outlined as drawn; the box and its handles stay on the untilted rectangle that resizing changes.
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    shape.dataset.tiltOutline = ''
    shape.style.cssText = 'display:none;position:absolute;left:-2px;top:-2px;width:1px;height:1px;overflow:visible'
    const edge = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    edge.setAttribute('style', 'fill:none;stroke:currentcolor;stroke-width:2;stroke-linejoin:round' + (solid ? '' : ';stroke-dasharray:6 4'))
    shape.append(edge)
    el.append(shape)
    layer.append(el)
    return el
  }
  const selectionBox = outline(true)
  selectionBox.dataset.editorSelection = ''
  const grip = document.createElement('span')
  grip.dataset.moveGrip = ''
  grip.style.cssText = 'position:absolute;bottom:100%;left:-2px;background:#235b9d;color:white;font:600 11px/18px system-ui;padding:0 5px;white-space:nowrap;cursor:move;pointer-events:auto;user-select:none;touch-action:none'
  selectionBox.append(grip)
  const hoverBox = outline(false)
  const voice = pointing(main, layer, post)
  let members: Element[] = []
  let listSelection = false
  let selected: Element | null = null
  let hovering: Element | null = null
  let editing: { node: HTMLElement; ref: ElementRef; rich: boolean; before: string; previous: string | null;
    attrs: ReturnType<typeof originalAttributes> } | null = null

  let previews: { el: HTMLElement | SVGElement; before: string | null }[] = []
  function clearPreview() {
    for (const { el, before } of previews) {
      if (before === null) el.removeAttribute('style')
      else el.setAttribute('style', before)
    }
    previews = []
  }
  const dim = document.createElement('style')
  // Embedded pages swallow pointer events, so the canvas hit-tests them by their boxes until Try it is on.
  dim.textContent = 'html[data-dim-steps]:not([data-steps="all"]) .deck [data-s]:not(.is-on) { visibility:visible !important; opacity:.28 !important }' +
    'html:not([data-blocks="live"]) .deck iframe[data-embed] { pointer-events:none }'
  document.head.append(dim)
  let highlights: HTMLElement[] = []
  function highlight(refs: ElementRef[]) {
    highlights.forEach(el => el.remove())
    highlights = refs.map(ref => {
      const box = outline(false)
      const el = resolveRef(main, ref)
      draw(box, el && isLayer(el) ? el : null)
      return box
    })
  }
  function draw(box: HTMLElement, el: Element | null, boxes = box === selectionBox ? members : el ? [el] : []) {
    if (!el?.isConnected) { box.style.display = 'none'; return }
    const { x, y, width, height } = bounds(boxes.map(layoutRect))
    if (box === selectionBox) grip.style.bottom = y < 19 ? 'calc(100% - 19px)' : '100%'
    Object.assign(box.style, { display: 'block', left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
    const corners = boxes.length === 1 ? tiltedCorners(boxes[0]!) : undefined
    const shape = box.querySelector<SVGSVGElement>('[data-tilt-outline]')!
    shape.style.display = corners ? 'block' : 'none'
    shape.firstElementChild!.setAttribute('points', corners?.map(p => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ') ?? '')
    box.style.borderColor = corners ? 'transparent' : 'currentcolor'
  }
  function pick(els: Element[], toggle = false, fromLayers = false) {
    clearPreview()
    listSelection = fromLayers
    const allowed = (el: Element) => el.closest('section.slide')?.hasAttribute('data-active') && (fromLayers ? isLayer(el) : onCanvas(el))
    members = selectMembers(members.filter(allowed), els.filter(allowed), toggle)
    selected = members[0] ?? null
    // A lens layer is hidden on the canvas until it, or something inside it, is selected.
    document.documentElement.toggleAttribute('data-lens-edit', !!members.length && members.every(el => el.closest('[data-lens]')))
    grip.textContent = members.length > 1 ? members.length + ' elements' : selected?.getAttribute('data-k') ?? selected?.localName ?? ''
    for (const handle of selectionBox.querySelectorAll<HTMLElement>('[data-handle]')) {
      handle.style.display = members.length === 1 && selected && onCanvas(selected) ? '' : 'none'
    }
    draw(selectionBox, selected)
    const descriptions = members.map(node => describe(node, main)!)
    const primary = descriptions[0]
    post({ type: 'select', selection: primary ? { ...primary, ...(members.length > 1 && { members: descriptions }) } : null, ...(fromLayers && { fromLayers }) })
  }
  function select(el: Element | null) { pick(el ? groupMembers(el) : []) }
  const activeSlide = () => main.querySelector('section.slide[data-active]')
  function publishLayers() {
    const slide = activeSlide(), root = slide && contentRoot(slide)
    if (slide && root) post({ type: 'layers', slide: slide.getAttribute('data-id')!, root: refFor(root)!, layers: layerTree(root) })
  }
  function selectAll() {
    const slide = activeSlide(), root = slide && contentRoot(slide)
    if (root) pick(Array.from(root.children).flatMap(el => groupMembers(el)))
  }
  function embedAt(x: number, y: number) {
    const frames = Array.from(main.querySelectorAll('section.slide[data-active] iframe[data-embed]')).filter(frame => {
      const r = frame.getBoundingClientRect()
      return onCanvas(frame) && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    })
    return frames.at(-1) ?? null
  }
  function target(event: MouseEvent) {
    const embed = embedAt(event.clientX, event.clientY)
    if (embed) return embed
    return clickTarget(event)
  }
  const gesture = manipulate(main, layer, selectionBox, () => members, target, pick,
    els => draw(selectionBox, els[0] ?? null, els), () => !!editing, post)
  function finish(commit: boolean) {
    if (!editing) return
    const { node, ref, rich, before, previous, attrs } = editing
    const text = commit && !rich ? node.innerText ?? node.textContent ?? '' : ''
    editing = null
    if (previous === null) node.removeAttribute('contenteditable')
    else node.setAttribute('contenteditable', previous)
    if (commit && before !== node.innerHTML) {
      if (rich) post({ type: 'textCommit', ref, html: cleanInline(node, attrs) })
      else post({ type: 'textCommit', ref, text })
    } else {
      node.innerHTML = before
      window.deck.refresh()
    }
    post({ type: 'editing', value: false })
    draw(selectionBox, selected)
  }
  function begin(el?: Element | null) {
    if (!(el instanceof HTMLElement) || !refFor(el)?.path?.length || !onCanvas(el) || el.querySelector('[data-locked]') || !editable(el) || editing?.node === el) return
    finish(true)
    const ref = refFor(el)!
    pick([el])
    // Restore source children before editing, so substituted vars and runtime classes never enter the file.
    const source = resolveRef(editableSource, ref) ?? resolveRef(sources.content, ref)
    if (source) el.innerHTML = source.innerHTML
    editing = { node: el, ref, rich: el.childElementCount > 0, before: el.innerHTML,
      previous: el.getAttribute('contenteditable'), attrs: originalAttributes(el) }
    post({ type: 'editing', value: true })
    el.setAttribute('contenteditable', editing.rich ? 'true' : 'plaintext-only')
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    el.addEventListener('blur', () => { if (editing?.node === el) finish(true) }, { once: true })
  }

  document.addEventListener('selectionchange', () => {
    if (!editing) return
    const selection = getSelection()
    if (!selection?.rangeCount) return
    const range = selection.getRangeAt(0)
    const primary = describe(editing.node, main)
    if (!primary || !editing.node.contains(range.commonAncestorContainer)) return
    const prefix = range.cloneRange()
    prefix.selectNodeContents(editing.node)
    prefix.setEnd(range.startContainer, range.startOffset)
    const start = prefix.toString().length
    const text = range.toString()
    const linkText = text ? { start, end: start + text.length, text } : undefined
    post({ type: 'select', selection: { ...primary, linkText } })
  })

  function enableKeyboardEditing() {
    for (const element of main.querySelectorAll<HTMLElement>('section.slide :not(aside.notes *)')) {
      if (onCanvas(element) && editable(element) && !element.hasAttribute('tabindex')) element.tabIndex = 0
    }
  }
  main.addEventListener('focusin', e => {
    if (e.target instanceof HTMLElement && !trying(e.target) && !editing && onCanvas(e.target) && editable(e.target)) select(e.target)
  })
  document.addEventListener('pointermove', e => {
    if (editing || gesture.active) return
    const el = target(e)
    if (el === hovering) return
    hovering = el
    draw(hoverBox, el === selected ? null : el)
    post({ type: 'hover', selection: describe(el, main) })
  })
  document.addEventListener('pointerout', e => {
    if (!e.relatedTarget) { hovering = null; draw(hoverBox, null); post({ type: 'hover', selection: null }) }
  })
  document.addEventListener('click', e => {
    if (trying(e.target)) return
    if (gesture.consumeClick() || layer.contains(e.target as Node)) { e.preventDefault(); return }
    if (editing?.node.contains(e.target as Node)) return
    e.preventDefault()
    const el = target(e)
    pick(el ? groupMembers(el, e.metaKey || e.ctrlKey) : [], e.shiftKey)
  }, true)
  document.addEventListener('dblclick', e => {
    if (trying(e.target)) return
    e.preventDefault()
    const el = e.target
    const member = target(e)?.closest('[data-group]')
    if (member && onCanvas(member)) { pick([member]); return }
    if (el instanceof Element && el.closest('section.slide[data-active]') && !el.closest('aside.notes') && editable(el)) begin(el)
    else begin(target(e))
  })
  document.addEventListener('contextmenu', e => {
    if (trying(e.target)) return
    e.preventDefault()
    select(target(e))
    post({ type: 'contextMenu', x: e.clientX, y: e.clientY, selection: describe(selected, main) })
  })
  document.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey
    if (trying(e.target)) {
      // Escape leaves the block so the canvas shortcuts work again.
      if (e.key === 'Escape') { e.preventDefault(); (e.target as HTMLElement).blur?.() }
      return
    }
    if (editing) {
      if (e.key === 'Escape' || (mod && !e.shiftKey && e.key === 'Enter')) {
        e.preventDefault()
        finish(e.key !== 'Escape')
        return
      }
      if (!(mod && e.key.toLowerCase() === 'z')) return
      finish(true)
    }
    if (gesture.active && e.key === 'Escape') { e.preventDefault(); gesture.cancel(); return }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(); return }
    if (selected && e.key === 'Escape') {
      e.preventDefault()
      select(null)
      return
    }
    if (selected && e.key === 'Tab') {
      const siblings = Array.from(selected.parentElement!.children).filter(onCanvas)
      const index = siblings.indexOf(selected) + (e.shiftKey ? -1 : 1)
      select(siblings[(index + siblings.length) % siblings.length] ?? null)
      e.preventDefault()
      return
    }
    if (selected && !mod && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      nudge(e.key, e.shiftKey)
      return
    }
    if (e.key === 'Enter' && !mod && members.length === 1 && selected) { e.preventDefault(); begin(selected); return }
    if ((mod && ['z', 'y', 'd', 'c', 'x', 'v', 'k'].includes(e.key.toLowerCase())) ||
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace', 'Escape'].includes(e.key)) {
      e.preventDefault()
      if (e.key === 'Escape') select(null)
      post({ type: 'key', key: e.key, mod, shift: e.shiftKey })
    }
  })
  function nudge(key: string, shift: boolean) {
    if (!members.length || editing) return
    const n = shift ? 10 : 1
    const dx = key === 'ArrowRight' ? n : key === 'ArrowLeft' ? -n : 0
    const dy = key === 'ArrowDown' ? n : key === 'ArrowUp' ? -n : 0
    if (members.some(el => !onCanvas(el))) return
    const moves = members.map(el => {
      const offset = offsetOf(el), inlineBox = needsInlineBox(el)
      const x = offset.x + dx
      const y = offset.y + dy
      if (el instanceof HTMLElement || el instanceof SVGElement) {
        if (inlineBox) el.style.display = 'inline-block'
        setOffset(el, x, y)
      }
      return { type: 'moveCommit' as const, ref: refFor(el)!, x, y, inlineBox }
    })
    draw(selectionBox, selected)
    post(moves.length === 1 ? moves[0]! : { type: 'moveMany', moves })
  }
  function redraw() { draw(selectionBox, selected); draw(hoverBox, hovering === selected ? null : hovering); voice.draw() }
  window.addEventListener('resize', () => requestAnimationFrame(redraw))
  // The runtime sizes a frame and its tilt depth after layout, so an outline drawn before then is drawn again.
  let reframe = 0
  new MutationObserver(records => {
    if (reframe || !records.some(r => r.target instanceof Element && r.target.matches('[data-frame], [style*="--tilt-"]'))) return
    reframe = requestAnimationFrame(() => { reframe = 0; if (!gesture.active) redraw() })
  }).observe(main, { subtree: true, attributes: true, attributeFilter: ['style'] })
  void document.fonts?.ready.then(redraw)
  main.addEventListener('load', redraw, true)
  window.addEventListener('message', (e: MessageEvent<ToAgent>) => {
    if (e.origin !== origin || e.source !== window.parent || !e.data) return
    const msg = e.data
    switch (msg.type) {
      case 'accent':
        if (/^#[a-f0-9]{6}$/i.test(msg.color)) {
          selectionBox.style.color = hoverBox.style.color = grip.style.backgroundColor = msg.color
          voice.accent(msg.color)
        }
        break
      case 'formatText':
        if (editing && ['bold', 'italic', 'underline'].includes(msg.action)) {
          editing.rich = true
          editing.node.contentEditable = 'true'
          document.execCommand('styleWithCSS', false, 'false')
          document.execCommand(msg.action)
        }
        break
      case 'finishTextEdit':
        finish(true)
        post({ type: 'editFinished', token: msg.token })
        break
      case 'goto': {
        gesture.cancel()
        highlight([])
        const refs = members.flatMap(el => refFor(el) ?? [])
        const ref = refs[0]
        if (selected && ref?.slide !== msg.id) { finish(true); select(null) }
        window.deck.goto(msg.id, msg.step)
        if (ref?.slide === msg.id && selected && !selected.isConnected) pick(refs.flatMap(r => resolveRef(main, r) ?? []), false, listSelection)
        publishLayers()
        if (capabilities.steps === 'readonly') post({ type: 'stepCount', id: msg.id, count: window.deck.current.steps })
        draw(selectionBox, selected)
        voice.draw()
        break
      }
      case 'tryBlocks':
        if (msg.value) document.documentElement.dataset.blocks = 'live'
        else delete document.documentElement.dataset.blocks
        requestAnimationFrame(redraw)
        break
      case 'showCamera':
        if (msg.device) document.documentElement.dataset.cameraDevice = msg.device
        else delete document.documentElement.dataset.cameraDevice
        if (msg.value) document.documentElement.dataset.cameras = 'live'
        else delete document.documentElement.dataset.cameras
        break
      case 'showAllSteps':
        if (msg.value) document.documentElement.dataset.steps = 'all'
        else delete document.documentElement.dataset.steps
        break
      case 'dimSteps':
        document.documentElement.toggleAttribute('data-dim-steps', msg.value)
        if (selected) pick(members, false, listSelection)
        break
      case 'highlight': highlight(msg.refs); break
      case 'previewStyle': {
        if (!selected || selected !== resolveRef(main, msg.ref)) break
        clearPreview()
        if (Object.keys(msg.props).length) for (const el of members) {
          if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue
          previews.push({ el, before: el.getAttribute('style') })
          for (const [key, value] of Object.entries(msg.props)) el.style.setProperty(key, value)
        }
        draw(selectionBox, selected)
        break
      }
      case 'frameShape': {
        const el = resolveRef(main, msg.ref)
        const ref = el && refFor(el)
        if (ref && (el instanceof HTMLElement || el instanceof SVGElement) && el.closest('section.slide')) post(shapeFrame(el, ref, msg.frame, main))
        break
      }
      case 'dropTarget': {
        let el = document.elementsFromPoint(msg.x, msg.y).find(node => main.contains(node)) ?? null
        while (el && main.contains(el) && !el.matches('section.slide')) {
          if (el.matches('img,video') || getComputedStyle(el).backgroundImage.includes('url(')) break
          el = el.parentElement
        }
        post({ type: 'dropTarget', token: msg.token, ref: el && onCanvas(el) ? refFor(el) : null })
        break
      }
      case 'source': patchSlides(editableSource, msg); break
      case 'patch': {
        gesture.cancel()
        clearPreview()
        highlight([])
        const refs = members.flatMap(el => refFor(el) ?? [])
        if (editing && (Object.hasOwn(msg.html, editing.ref.slide) || !msg.order.includes(editing.ref.slide))) finish(false)
        patchSlides(main, msg, initialPatch ? sources.content : undefined)
        initialPatch = false
        patchSlides(sources.content, msg)
        window.deck.refresh()
        enableKeyboardEditing()
        if (refs.length) pick(refs.flatMap(r => resolveRef(main, r) ?? []), false, listSelection)
        publishLayers()
        hovering = null
        draw(hoverBox, null)
        voice.draw()
        break
      }
      case 'pointing':
        if (msg.value) {
          finish(true)
          gesture.cancel()
          select(null)
          hovering = null
          draw(hoverBox, null)
          post({ type: 'hover', selection: null })
        }
        voice.set(msg.value)
        break
      case 'pins': voice.show(msg.pins, msg.focus); break
      case 'selectAll': selectAll(); break
      case 'nudge': nudge(msg.key, msg.shift); break
      case 'selectRefs': pick(msg.refs.flatMap(ref => resolveRef(main, ref) ?? []), msg.toggle, msg.fromLayers); break
      case 'select': select(msg.ref ? resolveRef(main, msg.ref) ?? null : null); break
      case 'beginTextEdit': begin(resolveRef(main, msg.ref)); break
      case 'pointer': {
        // The editor forwards a pointer event the browser delivered to it before this frame took input. Replay it
        // where it would have landed, so the usual handlers select, hover, drag or edit as for a direct one.
        if (!forwardedPointers.includes(msg.event) || ![msg.x, msg.y].every(Number.isFinite)) break
        const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: msg.x, clientY: msg.y,
          button: msg.button, buttons: msg.buttons, detail: msg.detail, shiftKey: msg.shift, altKey: msg.alt, ctrlKey: msg.ctrl, metaKey: msg.meta }
        const at = document.elementFromPoint(msg.x, msg.y) ?? document.documentElement
        at.dispatchEvent(msg.event.startsWith('pointer')
          ? new PointerEvent(msg.event, { ...init, pointerId: msg.pointer, pointerType: 'mouse', isPrimary: true })
          : new MouseEvent(msg.event, init))
        break
      }
    }
  })
  document.addEventListener('dragover', e => {
    if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); post({ type: 'fileDrag' }) }
  })
  const ready = async () => {
    try {
      await window.deckReady
      if (!window.deck) throw new Error('The dialect page did not provide window.deck.')
      enableKeyboardEditing()
      post({ type: 'ready' })
    } catch (error) { post({ type: 'runtimeError', message: String(error) }) }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true })
  else ready()
}
