// A classic script. The assembler places it after main.deck and before deck.js.
(() => {
  'use strict'

  /** @typedef {'present' | 'edit' | 'print' | 'scroll'} Mode */
  /** @typedef {{element: HTMLElement, id: string, cues: HTMLElement[], steps: number, step: number}} Slide */
  /** @typedef {{id: string, title: string, targetMinutes?: number}} Route */
  /** @typedef {{routes?: Route[], size?: {width?: number, height?: number}, loop?: boolean, loopSeconds?: number, vars?: Record<string, string>, embeds?: string[]}} Manifest */
  /** @typedef {{id: string, name: string, slide: Element | null, stops: (() => void)[], steps: ((step: number) => void)[], states: ((state: unknown) => void)[], restore: () => void}} Block */

  const main = document.querySelector('main.deck')
  if (!(main instanceof HTMLElement)) return
  const stage = main
  const root = document.documentElement
  const pageStyle = document.createElement('style')
  document.head.append(pageStyle)

  /** @param {unknown} value @returns {value is Mode} */
  function isMode(value) {
    return value === 'present' || value === 'edit' || value === 'print' || value === 'scroll'
  }

  const query = new URLSearchParams(location.search)
  const queryMode = query.get('mode')
  const preview = ['preview', 'capture'].includes(query.get('control') ?? '')
  // A host that drives the page (the app's Stage and previews) has its own way to switch views.
  const hosted = query.has('control')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const printing = matchMedia('print')
  if (preview) root.setAttribute('data-preview', '')
  // A host can run interactive blocks in a preview, or keep them still, with ?blocks=live|static.
  const blocksQuery = query.get('blocks')
  if (blocksQuery === 'live' || blocksQuery === 'static') root.dataset.blocks = blocksQuery
  /** @type {Mode} */
  let mode = isMode(queryMode) ? queryMode : isMode(root.dataset.mode) ? root.dataset.mode : 'present'
  root.dataset.mode = mode

  /** @type {Slide[]} */
  let slides = []
  /** @type {Slide[]} */
  let visible = []
  /** @type {Slide | undefined} */
  let active
  /** @type {Route[]} */
  let routes = []
  let route = query.get('route') ?? stage.dataset.route ?? ''
  /** @type {{id: string, step: number}[]} */
  const origins = []
  let width = 1920
  let height = 1080
  /** @type {WeakMap<Text, {source: string, shown: string}>} */
  const substitutions = new WeakMap()
  /** @type {string[]} */
  let embedOrigins = []

  /** @param {unknown} value @param {number} fallback */
  function positive(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  }

  function fit() {
    const scale = mode === 'scroll' ? (root.clientWidth || innerWidth) / width : Math.min(innerWidth / width, innerHeight / height)
    stage.style.setProperty('--deck-scale', String(scale))
  }

  /** @param {Record<string, string>} vars */
  function fillVars(vars) {
    for (const field of stage.querySelectorAll('[data-var], [data-deck-value]')) {
      const key = field.getAttribute('data-var')
      const value = key !== null && Object.hasOwn(vars, key) ? vars[key] : undefined
      const texts = Array.from(field.childNodes).filter(node => node instanceof Text)
      for (const [index, node] of texts.entries()) {
        const old = substitutions.get(node)
        const source = old && old.shown === node.data ? old.source : node.data
        if (typeof value === 'string') {
          const shown = index === 0 ? value : ''
          node.data = shown
          substitutions.set(node, { source, shown })
        } else if (old) {
          node.data = source
          substitutions.delete(node)
        }
      }
      // An originally empty span has no Text node to edit. CSS paints its value.
      if (typeof value === 'string') field.setAttribute('data-deck-value', value)
      else field.removeAttribute('data-deck-value')
      field.toggleAttribute('data-deck-generated', typeof value === 'string' && !texts.length)
    }
  }

  function readSettings() {
    /** @type {Manifest} */
    const manifest = JSON.parse(document.getElementById('deck-manifest')?.textContent || '{}') ?? {}
    routes = manifest.routes ?? []
    if (!routes.some(item => item.id === route)) route = ''
    loopSeconds = query.has('loop') || manifest.loop === true
      ? positive(Number(query.get('loop')), positive(manifest.loopSeconds, 5)) : 0
    width = positive(manifest.size?.width, positive(Number(stage.dataset.width), 1920))
    height = positive(manifest.size?.height, positive(Number(stage.dataset.height), 1080))
    stage.style.setProperty('--deck-width', width + 'px')
    stage.style.setProperty('--deck-height', height + 'px')
    pageStyle.textContent = '@page { size: ' + width + 'px ' + height + 'px; margin: 0; }'
    embedOrigins = Array.isArray(manifest.embeds) ? manifest.embeds : []
    fillVars(manifest.vars ?? {})
    fit()
  }

  /** @param {string | undefined} value */
  function stepNumber(value) {
    const n = Number(value)
    return Number.isSafeInteger(n) && n > 0 ? n : 0
  }

  /** @param {Slide} slide */
  function renderSteps(slide) {
    const showAll = mode === 'scroll' || mode === 'print' || (mode === 'edit' && root.dataset.steps === 'all')
    slide.element.dataset.step = String(slide.step)
    for (const cue of slide.cues) {
      const end = stepNumber(cue.dataset.sEnd)
      const inRange = slide.step >= stepNumber(cue.dataset.s) && (!end || slide.step < end)
      cue.classList.toggle('is-on', showAll || inRange)
    }
  }

  function updateHash(updateRoute = false) {
    if ((mode !== 'present' && mode !== 'scroll') || !active) return
    const hash = '#' + active.id + (mode === 'present' && active.step ? '/' + active.step : '')
    if (location.hash === hash && !updateRoute) return
    try {
      const url = new URL(location.href)
      if (updateRoute && /^https?:$/.test(url.protocol)) {
        if (route || stage.dataset.route) url.searchParams.set('route', route)
        else url.searchParams.delete('route')
      }
      url.hash = hash
      history.replaceState(history.state, '', url.href)
    } catch (error) {
      // Opaque sandboxed iframe documents may navigate but cannot rewrite a URL.
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error
    }
  }

  // Measure both layouts before starting any animations. The outgoing slide stays in
  // place for fades. Neither slide is cloned, so media, variables and node identity survive.
  /** @param {HTMLElement} section */
  function measure(section) {
    const parts = []
    for (const el of section.querySelectorAll('*')) {
      const key = el.getAttribute('data-k')
      if (!key && (el.parentElement?.closest('[data-k]') || el.querySelector('[data-k]'))) continue
      if (!key && el.parentElement !== section && !el.parentElement?.querySelector('[data-k]')) continue
      const css = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      if (!box.width || !box.height || css.visibility === 'hidden' || el.closest('aside.notes, [hidden]')) continue
      const inline = css.display === 'inline' && el instanceof HTMLElement && !el.matches('img, video, canvas, iframe, input, object, embed')
      parts.push({ el, key, box, inline, left: parseFloat(css.left) || 0, top: parseFloat(css.top) || 0,
        origin: css.transformOrigin.split(' ').map(parseFloat), style: { opacity: css.opacity, color: css.color, backgroundColor: css.backgroundColor,
        fontSize: css.fontSize, borderRadius: css.borderRadius }, baseTransform: css.transform === 'none' ? '' : css.transform, text: el.textContent })
    }
    return parts
  }

  /** @param {ReturnType<typeof measure>[number]} part @param {number} x @param {number} y */
  function placement(part, x, y, sx = 1, sy = 1) {
    // Transforms do not apply to non-replaced inline boxes. Relative offsets
    // move their fragments without rewrapping the surrounding paragraph.
    if (part.inline) return { position: 'relative', left: part.left + x + 'px', top: part.top + y + 'px' }
    const dx = x + (sx - 1) * (part.origin[0] || 0)
    const dy = y + (sy - 1) * (part.origin[1] || 0)
    return { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ') ' + part.baseTransform }
  }

  /** @type {(() => void) | undefined} */
  let finishMorph
  /** @param {Slide} from @param {Slide} to */
  function prepareMorph(from, to) {
    const order = route ? visible : slides
    const distance = order.indexOf(to) - order.indexOf(from)
    const settings = distance > 0 ? to : from
    const morph = settings.element.hasAttribute('data-morph') || (route && stage.dataset.routeMorph?.split(' ').includes(settings.id))
    if (mode !== 'present' || preview || reduced.matches || printing.matches || !from.element.animate ||
        Math.abs(distance) !== 1 || !order.includes(from) || !order.includes(to) || !morph) return
    const before = measure(from.element)
    const shared = new Set(before.map(part => part.key).filter(Boolean))
    if (!Array.from(to.element.querySelectorAll('[data-k]')).some(el => shared.has(el.getAttribute('data-k')))) return
    to.element.setAttribute('data-morph-in', '')
    return () => {
      const after = measure(to.element)
      const old = new Map(before.filter(p => p.key).map(p => [p.key, p]))
      if (!after.some(p => p.key && old.has(p.key))) { to.element.removeAttribute('data-morph-in'); return }
      const duration = positive(Number(settings.element.dataset.morphMs), 400)
      const zoom = stage.getBoundingClientRect().width / width || 1
      /** @type {Animation[]} */
      const animations = []
      /** @param {Element} el @param {Keyframe} first @param {Keyframe} last */
      function animate(el, first, last) {
        animations.push(el.animate([first, last], { duration, easing: 'ease-in-out', fill: 'both' }))
      }
      from.element.setAttribute('data-morph-out', '')
      const used = new Set()
      // Child keyframes are relative to the nearest moving ancestor.
      /** @type {Map<Element, { x: number, y: number, sx: number, sy: number, box: DOMRect }>} */
      const offsets = new Map()
      for (const part of after) {
        const source = part.key && old.get(part.key)
        if (!source) { animate(part.el, { opacity: 0 }, { opacity: part.style.opacity }); continue }
        used.add(source)
        const a = source.box, b = part.box
        const sx = a.width / b.width, sy = a.height / b.height
        const fade = source.text !== part.text || Math.abs(sx / sy - 1) > 0.01
        const ancestor = part.el.parentElement?.closest('[data-k]')
        const parent = ancestor && offsets.get(ancestor)
        const x = (a.left - b.left) / zoom, y = (a.top - b.top) / zoom
        const px = parent ? parent.x + (b.left - parent.box.left) / zoom * (parent.sx - 1) : 0
        const py = parent ? parent.y + (b.top - parent.box.top) / zoom * (parent.sy - 1) : 0
        const scaleX = fade || part.inline ? 1 : sx, scaleY = fade || part.inline ? 1 : sy
        const dx = (x - px) / (parent?.sx ?? 1), dy = (y - py) / (parent?.sy ?? 1)
        offsets.set(part.el, { x, y, sx: scaleX, sy: scaleY, box: b })
        const start = placement(part, dx, dy, scaleX / (parent?.sx ?? 1), scaleY / (parent?.sy ?? 1))
        const first = fade ? { opacity: 0 } : { ...source.style, fontSize: parseFloat(source.style.fontSize) / scaleY + 'px' }
        animate(part.el, { ...first, ...start }, { ...part.style, ...placement(part, 0, 0) })
        if (fade) animate(source.el, { visibility: 'visible', opacity: source.style.opacity, ...placement(source, 0, 0) },
          { visibility: 'visible', opacity: 0, ...placement(source, -x, -y) })
      }
      for (const part of before) {
        if (!used.has(part)) animate(part.el, { visibility: 'visible', opacity: part.style.opacity }, { visibility: 'visible', opacity: 0 })
      }
      finishMorph = () => {
        finishMorph = undefined
        for (const animation of animations) { animation.onfinish = null; animation.cancel() }
        from.element.removeAttribute('data-morph-out')
        to.element.removeAttribute('data-morph-in')
      }
      for (const animation of animations) animation.onfinish = finishMorph
    }
  }

  /**
   * @param {Slide | undefined} slide
   * @param {number | 'end'} [step]
   * @param {number} [oldStep] A refresh may have clamped the destination's step.
   */
  function select(slide, step = 0, oldStep = slide?.step ?? 0) {
    finishMorph?.()
    const previous = active
    const morph = previous && slide && previous !== slide && prepareMorph(previous, slide)
    previous?.element.removeAttribute('data-active')
    active = slide
    if (slide) {
      slide.step = step === 'end' ? slide.steps : Math.max(0, Math.min(slide.steps, Math.trunc(step) || 0))
      slide.element.setAttribute('data-active', '')
      renderSteps(slide)
      if (morph) morph()
      updateHash()
      if (previous?.element !== slide.element) {
        slide.element.dispatchEvent(new CustomEvent('deck:slide', {
          bubbles: true, detail: { id: slide.id, index: visible.indexOf(slide) }
        }))
      }
      if (slide.step !== oldStep) {
        const from = slides.findIndex(item => item.id === previous?.id)
        const travel = from < 0 ? 0 : slides.indexOf(slide) - from
        const direction = Math.sign(travel || slide.step - oldStep)
        slide.element.dispatchEvent(new CustomEvent('deck:step', {
          bubbles: true, detail: { id: slide.id, step: slide.step, steps: slide.steps, direction }
        }))
      }
    }
    updateSpeaker()
    updateControls()
    scheduleLoop()
    syncEmbeds()
  }

  /** @param {string | number} target @param {number | 'end'} [step] */
  function goTo(target, step = 0) {
    const slide = typeof target === 'number' ? visible[target] : slides.find(item => item.id === target)
    if (slide && (mode === 'edit' || visible.includes(slide))) {
      select(slide, step)
      if (mode === 'scroll') slide.element.scrollIntoView()
    }
  }

  /** @param {string} id @param {number} [step] */
  function jump(id, step = 0) {
    const target = slides.find(slide => slide.id === id)
    if (!target || !active || (target === active && active.step === step)) return
    origins.push({ id: active.id, step: active.step })
    select(target, step)
    historyChanged()
    if (mode === 'scroll') target.element.scrollIntoView()
  }

  /** @param {string} id @param {number} step @param {{id: string, step: number}[]} history */
  function restorePosition(id, step, history) {
    const target = slides.find(slide => slide.id === id)
    if (!target) return
    origins.length = 0
    for (const entry of history) {
      const caller = slides.find(slide => slide.id === entry.id)
      if (caller && Number.isSafeInteger(entry.step)) origins.push({ id: caller.id, step: Math.max(0, Math.min(caller.steps, entry.step)) })
    }
    select(target, step)
    historyChanged()
    if (mode === 'scroll') target.element.scrollIntoView()
  }

  function historyChanged() {
    stage.dispatchEvent(new CustomEvent('deck:history', { bubbles: true }))
  }

  function back() {
    const origin = origins.pop()
    const target = slides.find(slide => slide.id === origin?.id)
    if (target && origin) {
      select(target, origin.step)
      historyChanged()
      if (mode === 'scroll') target.element.scrollIntoView()
    }
  }

  /** @param {string} id */
  function setRoute(id) {
    if (id === route || (id && !routes.some(item => item.id === id))) return
    route = id
    filterRoute()
    updateHash(true)
    if (!active) select(visible[0])
    if (mode === 'scroll') active?.element.scrollIntoView()
    updateSpeaker()
    updateControls()
    stage.dispatchEvent(new CustomEvent('deck:route', { bubbles: true, detail: { route } }))
  }

  /** @param {1 | -1} direction @param {Slide | undefined} [from] */
  function adjacent(direction, from = active) {
    if (!from) return
    const index = slides.indexOf(from)
    for (let i = index + direction; i >= 0 && i < slides.length; i += direction) {
      const candidate = slides[i]
      if (candidate && visible.includes(candidate)) return candidate
    }
  }

  function nextSlide() {
    const caller = active && !visible.includes(active) ? origins.at(-1) : undefined
    const from = caller ? slides.find(slide => slide.id === caller.id) : active
    const next = adjacent(1, from)
    return { slide: next ?? (caller ? from : undefined), step: next ? 0 : caller?.step, caller }
  }

  function next() {
    if (!active) return
    if (finishMorph) { finishMorph(); return }
    if (mode !== 'scroll' && visible.includes(active) && active.step < active.steps) select(active, active.step + 1)
    else {
      const { slide, step, caller } = nextSlide()
      if (caller) origins.pop()
      if (slide) select(slide, step)
      if (caller) historyChanged()
      if (mode === 'scroll') slide?.element.scrollIntoView()
    }
  }

  function prev() {
    if (!active) return
    if (finishMorph) { finishMorph(); return }
    if (mode === 'scroll') { const slide = adjacent(-1); if (slide) goTo(slide.id); return }
    if (active.step > 0) select(active, active.step - 1)
    else {
      const slide = adjacent(-1)
      if (slide) select(slide, 'end')
    }
  }

  /** @param {Mode} value */
  function setMode(value) {
    if (!isMode(value)) return
    finishMorph?.()
    mode = value
    root.dataset.mode = value
    fit()
    slides.forEach(renderSteps)
    if (mode !== 'edit' && active && !visible.includes(active)) {
      select(adjacent(1) ?? adjacent(-1))
    } else if (!active && mode === 'edit') {
      select(slides[0])
    } else {
      updateHash()
      updateSpeaker()
    }
    if (mode === 'scroll') active?.element.scrollIntoView()
    updateControls()
    scheduleLoop()
    syncBlocks()
  }

  function filterRoute() {
    visible = []
    for (const slide of slides) {
      const included = !slide.element.hasAttribute('data-hidden') && !(route && slide.element.dataset.excludeRoutes?.split(/\s+/).includes(route))
      if (included) visible.push(slide)
      slide.element.toggleAttribute('data-off-route', !!route && !included)
      if (included) slide.element.dataset.n = String(visible.length)
      else slide.element.removeAttribute('data-n')
    }
  }

  /** @param {boolean} [fromHash] */
  function scan(fromHash = false) {
    finishMorph?.()
    const lastIndex = active ? visible.indexOf(active) : 0
    const oldSteps = new Map(slides.map(slide => [slide.id, slide.step]))
    for (const slide of slides) {
      for (const cue of slide.cues) {
        if (!cue.hasAttribute('data-s')) cue.classList.remove('is-on')
      }
    }
    readSettings()
    slides = Array.from(stage.children).filter(el => el.matches('section.slide')).map(el => {
      const element = /** @type {HTMLElement} */ (el)
      const id = element.dataset.id ?? ''
      const cues = Array.from(/** @type {NodeListOf<HTMLElement>} */ (element.querySelectorAll('[data-s]')))
      let steps = 0
      for (const cue of cues) steps = Math.max(steps, stepNumber(cue.dataset.s), stepNumber(cue.dataset.sEnd))
      return { element, id, cues, steps, step: Math.min(oldSteps.get(id) ?? 0, steps) }
    })
    filterRoute()
    for (const slide of slides) {
      slide.element.removeAttribute('data-active')
      renderSteps(slide)
    }
    const [id, hashStep] = fromHash ? location.hash.slice(1).split('/') : [active?.id]
    const historyLength = origins.length
    for (let i = origins.length - 1; i >= 0; i--) {
      if (!slides.some(slide => slide.id === origins[i]?.id)) origins.splice(i, 1)
    }
    const available = mode === 'edit' || (!fromHash && mode === 'present' && lastIndex < 0) ? slides : visible
    const found = available.find(slide => slide.id === id)
    const fallback = visible[Math.max(0, Math.min(lastIndex, visible.length - 1))] ?? available[0]
    const target = found ?? fallback
    const step = found && fromHash ? stepNumber(hashStep) : target?.step
    select(target, step, target ? oldSteps.get(target.id) ?? 0 : 0)
    if (origins.length !== historyLength) historyChanged()
    if (mode === 'scroll') target?.element.scrollIntoView()
    syncBlocks()
  }

  const viewLink = document.createElement('a')
  viewLink.className = 'deck-view-toggle'
  viewLink.onclick = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    // file: documents may only rewrite the fragment. Follow the real link there.
    if (location.protocol === 'file:') return
    event.preventDefault()
    setMode(mode === 'scroll' ? 'present' : 'scroll')
    const url = new URL(location.href)
    url.searchParams.set('mode', mode)
    history.replaceState(history.state, '', url.href)
    viewLink.blur()
  }
  const pausedBadge = document.createElement('output')
  pausedBadge.className = 'deck-loop-paused'
  pausedBadge.textContent = 'Loop paused'
  function updateControls() {
    const reading = mode === 'scroll'
    if (hosted || printing.matches || (!reading && mode !== 'present')) { viewLink.remove(); return }
    viewLink.textContent = reading ? 'Slide view' : 'Scroll view'
    const url = new URL(location.href)
    if (routes.length) url.searchParams.set('route', route)
    url.searchParams.set('mode', reading ? 'present' : 'scroll')
    viewLink.href = url.href
    if (!viewLink.isConnected) document.body.append(viewLink)
  }

  // The slide crossing the top of the viewport owns the link. Keep the last
  // slide reachable at that same reading position, even on a tall phone.
  function readPosition() {
    if (mode !== 'scroll') return
    const reading = active && !visible.includes(active) ? slides.filter(s => s === active || visible.includes(s)) : visible
    const slide = reading.find(s => s.element.getBoundingClientRect().bottom > 1) ?? visible.at(-1)
    if (slide && slide !== active) select(slide)
  }
  window.addEventListener('scroll', readPosition, { passive: true })
  window.addEventListener('hashchange', () => {
    if (mode === 'scroll') goTo(location.hash.slice(1).split('/')[0] ?? '')
  })

  let loopSeconds = 0, paused = false
  /** @type {number | undefined} */
  let loopTimer
  /** @type {number | undefined} */
  let idleTimer
  function looping() { return mode === 'present' && loopSeconds > 0 && !preview && !printing.matches && !reduced.matches }
  function pointerMoved() {
    if (!looping() || paused) return
    root.removeAttribute('data-pointer-idle')
    window.clearTimeout(idleTimer)
    idleTimer = window.setTimeout(() => root.setAttribute('data-pointer-idle', ''), 1500)
  }
  function scheduleLoop() {
    window.clearTimeout(loopTimer)
    if (!looping() || !active || paused) {
      window.clearTimeout(idleTimer)
      idleTimer = undefined
      root.removeAttribute('data-pointer-idle')
      if (paused && looping()) document.body.append(pausedBadge)
      else pausedBadge.remove()
      return
    }
    pausedBadge.remove()
    if (idleTimer === undefined) pointerMoved()
    const seconds = positive(Number(active.element.dataset.loopSeconds), loopSeconds)
    loopTimer = window.setTimeout(() => {
      finishMorph?.()
      if (active && ((active.step === active.steps && active === visible.at(-1)) ||
          (!visible.includes(active) && !origins.length && !adjacent(1)))) goTo(0)
      else next()
    }, Math.min(seconds * 1000, 2147483647))
  }
  /** @param {Event} event */
  function loopInput(event) {
    if (!looping() || insideBlock(event.target) || event.target === viewLink || isControl(event.target)?.matches('a[href^="#"]')) return
    if ('key' in event && event.key === 'Tab' && active?.element.querySelector('a[href^="#"]')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!('repeat' in event && event.repeat)) {
      finishMorph?.()
      paused = !paused
      scheduleLoop()
    }
  }
  for (const type of ['keydown', 'click']) document.addEventListener(type, loopInput, true)
  for (const media of [reduced, printing]) media.addEventListener('change', () => {
    finishMorph?.()
    scheduleLoop()
    updateControls()
    syncBlocks()
  })
  window.addEventListener('pointermove', pointerMoved, { passive: true })

  const interactive = 'a, button, input, select, textarea, label, summary, video, audio, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"]'

  /** @param {EventTarget | null} target */
  function isControl(target) {
    // Events in the speaker window have a different Element constructor.
    return /** @type {Element | null} */ (target)?.closest?.(interactive)
  }

  /** @param {KeyboardEvent} event */
  function onKey(event) {
    if (finishMorph) { event.preventDefault(); finishMorph(); return }
    if (mode !== 'present' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    // Keys belong to a focused block. Escape hands focus back, and a clicker's page keys
    // still move the talk on unless the presenter is typing.
    if (insideBlock(event.target)) {
      if (event.key === 'Escape') { releaseFocus(); event.preventDefault(); return }
      if (!['PageDown', 'PageUp'].includes(event.key) || /** @type {Element} */ (event.target).closest(textFields)) return
    } else if (isControl(event.target) && !(event.key === 'Backspace' && isControl(event.target)?.matches('a'))) return
    switch (event.key.toLowerCase()) {
      case 'arrowright': case 'arrowdown': case ' ': case 'pagedown': next(); break
      case 'arrowleft': case 'arrowup': case 'pageup': prev(); break
      case 'backspace': if (!origins.length) return; back(); break
      case 'home': goTo(0); break
      case 'end': goTo(visible.length - 1, 'end'); break
      case 'f':
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
        else root.requestFullscreen?.().catch(() => {})
        break
      case 'n': openSpeaker(); break
      default: return
    }
    event.preventDefault()
  }

  /** @type {Window | null} */
  let speaker = null
  /** @type {(() => void) | undefined} */
  let drawSpeaker

  function updateSpeaker() {
    if (speaker && !speaker.closed) drawSpeaker?.()
  }

  /** @param {Element | null} element */
  function readableText(element) {
    if (!element) return ''
    // Preserve paragraph and list boundaries and rendered variables without executing note markup.
    /** @param {Node} node @returns {string} */
    function read(node) {
      if (node instanceof Text) return node.data
      if (!(node instanceof Element) || node.matches('script, style')) return ''
      const content = node.getAttribute('data-deck-value') ?? Array.from(node.childNodes, read).join('')
      return node.matches('p, li, br, div') ? content + '\n' : content
    }
    return read(element).trim()
  }

  function openSpeaker() {
    if (speaker && !speaker.closed) {
      speaker.focus()
      return
    }
    const popup = window.open('', '_blank', 'popup,width=820,height=660')
    if (!popup) return
    speaker = popup
    const doc = popup.document
    doc.documentElement.lang = root.lang || 'en'
    doc.title = 'Speaker view · ' + document.title
    const style = doc.createElement('style')
    style.textContent = `
      body { margin: 0 auto; padding: 2rem; max-width: 52rem; font: 1.2rem/1.5 system-ui, sans-serif; color: #182727; background: #f7faf9; }
      header, nav { display: flex; gap: 1rem; flex-wrap: wrap; }
      header { justify-content: space-between; font-variant-numeric: tabular-nums; }
      h1 { margin-bottom: .4rem; line-height: 1.2; }
      h2 { font-size: 1rem; margin: 1.5rem 0 .25rem; }
      p { margin: 0 0 1rem; white-space: pre-line; }
      button { font: inherit; padding: .35rem 1rem; }
    `
    doc.head.append(style)
    // Only this fixed template is parsed as HTML. All deck content enters as plain text.
    doc.body.innerHTML = `
      <header><span>Elapsed <time id="timer"></time></span><span>Clock <time id="clock"></time></span></header>
      <h1 id="current"></h1><p id="position"></p>
      <h2>Speaker notes</h2><p id="notes"></p>
      <h2>Next slide</h2><p id="upcoming"></p>
      <nav><button type="button" id="prev">Previous</button><button type="button" id="next">Next</button></nav>`
    /** @param {string} id */
    const field = id => /** @type {HTMLElement} */ (doc.getElementById(id))
    /** @param {Slide | undefined} slide */
    const title = slide => slide?.element.dataset.title || readableText(slide?.element.querySelector('h1,h2,h3,h4,h5,h6') ?? null) || slide?.id
    drawSpeaker = () => {
      field('current').textContent = title(active) ?? 'No slides'
      field('position').textContent = active ? 'Step ' + active.step + ' of ' + active.steps : ''
      field('notes').textContent = readableText(active?.element.querySelector(':scope > aside.notes') ?? null) || 'No speaker notes'
      field('upcoming').textContent = title(nextSlide().slide) ?? 'End of deck'
      for (const id of ['prev', 'next']) field(id).toggleAttribute('disabled', mode !== 'present')
    }
    field('prev').onclick = () => { if (mode === 'present') prev() }
    field('next').onclick = () => { if (mode === 'present') next() }
    for (const type of ['keydown', 'click']) doc.addEventListener(type, loopInput, true)
    doc.addEventListener('keydown', onKey)
    const started = Date.now()
    function tick() {
      const seconds = Math.floor((Date.now() - started) / 1000)
      field('timer').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
      field('clock').textContent = new Date().toLocaleTimeString()
    }
    tick()
    popup.setInterval(tick, 1000)
    popup.addEventListener('pagehide', () => { speaker = null; drawSpeaker = undefined }, { once: true })
    updateSpeaker()
  }

  // Interactive blocks. blocks/<name>.js calls deck.block(name, setup). Setup runs once per
  // element while the deck is live (present, scroll, or a host's data-blocks="live"), never in
  // edit, print or capture. Stopping a block restores the static markup it started from.
  /** @type {Map<string, (element: HTMLElement, api: object) => unknown>} */
  const setups = new Map()
  /** @type {Map<HTMLElement, Block>} */
  const blocks = new Map()
  /** @type {Map<string, unknown>} */
  const blockStates = new Map()
  const textFields = 'textarea, select, [contenteditable]:not([contenteditable="false"]), input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="submit"], [type="reset"], [type="color"], [type="image"])'

  /** @param {EventTarget | null} target */
  function insideBlock(target) {
    return /** @type {Element | null} */ (target)?.closest?.('[data-block], iframe[data-embed]')
  }

  function releaseFocus() {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && insideBlock(focused)) focused.blur()
  }

  function blocksLive() {
    const host = root.dataset.blocks
    if (mode === 'print' || printing.matches || query.get('control') === 'capture' || host === 'static') return false
    return host === 'live' || ((mode === 'present' || mode === 'scroll') && !preview)
  }

  /** @param {HTMLElement} element */
  function blockId(element) {
    const slide = element.closest('section.slide')
    const index = slide ? Array.from(slide.querySelectorAll('[data-block]')).indexOf(element) : 0
    return (slide?.getAttribute('data-id') ?? '') + '/' + (element.getAttribute('data-k') || index)
  }

  /** @param {HTMLElement} element */
  function startBlock(element) {
    const name = element.dataset.block ?? ''
    const setup = setups.get(name)
    if (!setup || blocks.has(element)) return
    /** @type {[string, string][]} */
    const attributes = Array.from(element.attributes, a => [a.name, a.value])
    const content = Array.from(element.childNodes, node => node.cloneNode(true))
    /** @type {Block} */
    const block = { id: blockId(element), name, slide: element.closest('section.slide'), stops: [], steps: [], states: [], restore() {
      for (const a of Array.from(element.attributes)) element.removeAttribute(a.name)
      for (const [key, value] of attributes) element.setAttribute(key, value)
      element.replaceChildren(...content)
    } }
    blocks.set(element, block)
    const handle = Object.freeze({
      element, name, id: block.id,
      get step() { return slides.find(slide => slide.element === block.slide)?.step ?? 0 },
      /** @param {(step: number) => void} fn */
      onStep(fn) { block.steps.push(fn) },
      next, jump,
      get state() { return blockStates.get(block.id) },
      /** @param {unknown} value */
      setState(value) {
        const text = JSON.stringify(value)
        if (text === undefined || text.length > 4096) throw new TypeError('Block state must be JSON of at most 4 KB.')
        const state = JSON.parse(text)
        blockStates.set(block.id, state)
        element.dispatchEvent(new CustomEvent('deck:block-state', { bubbles: true, detail: { id: block.id, state } }))
      },
      /** @param {(state: unknown) => void} fn */
      onState(fn) { block.states.push(fn) },
      /** @param {() => void} fn */
      onTeardown(fn) { block.stops.push(fn) }
    })
    try {
      const stop = setup(element, handle)
      if (typeof stop === 'function') block.stops.push(/** @type {() => void} */ (stop))
    } catch (error) {
      // Errors can come from another realm, such as a host's test harness.
      element.setAttribute('data-block-error', String(/** @type {{message?: unknown}} */ (error)?.message ?? error))
      console.error('Block ' + name + ' failed to start', error)
    }
  }

  /** @param {HTMLElement} element @param {Block} block */
  function stopBlock(element, block) {
    blocks.delete(element)
    for (const stop of block.stops.splice(0).reverse()) {
      try { stop() } catch (error) { console.error('Block ' + block.name + ' failed to stop', error) }
    }
    if (element.isConnected) block.restore()
  }

  function syncBlocks() {
    const live = blocksLive()
    for (const [element, block] of blocks) {
      if (!live || !stage.contains(element) || element.dataset.block !== block.name) stopBlock(element, block)
    }
    if (live) {
      for (const element of stage.querySelectorAll(':scope > section.slide [data-block]')) {
        if (element instanceof HTMLElement && !element.closest('aside.notes')) startBlock(element)
      }
    }
    syncEmbeds()
  }

  /** @param {string} name @param {(element: HTMLElement, api: object) => unknown} setup */
  function registerBlock(name, setup) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name) || typeof setup !== 'function') {
      throw new TypeError('deck.block(name, setup) needs a lowercase slug and a function.')
    }
    setups.set(name, setup)
    syncBlocks()
  }

  /** A host relays state published by the same block in another window. It is not echoed back. @param {string} id @param {unknown} state */
  function setBlockState(id, state) {
    blockStates.set(id, state)
    for (const block of blocks.values()) {
      if (block.id === id) for (const fn of block.states) fn(state)
    }
  }

  for (const type of ['deck:slide', 'deck:step']) {
    document.addEventListener(type, event => {
      const slide = slides.find(item => item.element === event.target)
      if (!slide) return
      for (const block of blocks.values()) if (block.slide === slide.element) for (const fn of block.steps) fn(slide.step)
    })
  }

  // Web embeds play only from origins listed in deck.json "embeds", one slide either side of
  // the current one, while the deck is live. Otherwise they show a labelled placeholder.
  /** @type {WeakMap<HTMLIFrameElement, {src: string, refused: boolean}>} */
  const embeds = new WeakMap()

  /** @param {string} url */
  function originOf(url) {
    try {
      const parsed = new URL(url)
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
      if (parsed.username || parsed.password || !(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && local))) return ''
      return local || /^[a-z0-9.-]+$/.test(parsed.hostname) ? parsed.origin : ''
    } catch { return '' }
  }

  /** @param {string} text */
  function escapeHtml(text) {
    return text.replace(/[&<>"']/g, char => '&#' + char.charCodeAt(0) + ';')
  }

  function syncEmbeds() {
    const order = active && !visible.includes(active) ? slides : visible
    const here = active ? order.indexOf(active) : -1
    const live = blocksLive()
    for (const element of stage.querySelectorAll(':scope > section.slide iframe[data-embed]')) {
      const frame = /** @type {HTMLIFrameElement} */ (element)
      let embed = embeds.get(frame)
      if (!embed) embeds.set(frame, embed = { src: frame.getAttribute('src') ?? '', refused: false })
      const origin = originOf(embed.src)
      const slide = slides.find(item => item.element.contains(frame))
      const distance = slide && here >= 0 && order.includes(slide) ? Math.abs(order.indexOf(slide) - here) : Infinity
      const reason = !origin || !embedOrigins.includes(origin) ? 'Not listed in deck.json' : embed.refused ? 'Not allowed here'
        : navigator.onLine === false ? 'Offline' : ''
      if (live && !reason && distance <= 1) {
        if (frame.dataset.embedState === 'playing') continue
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
        frame.setAttribute('allow', '')
        frame.setAttribute('referrerpolicy', 'no-referrer')
        frame.removeAttribute('srcdoc')
        frame.dataset.embedState = 'playing'
      } else if (frame.dataset.embedState !== 'placeholder' || frame.dataset.embedReason !== reason) {
        const address = escapeHtml(embed.src)
        frame.setAttribute('srcdoc', '<!doctype html><meta charset="utf-8"><style>html,body{height:100%;margin:0}body{box-sizing:border-box;' +
          'display:grid;place-content:center;gap:.5em;padding:4%;text-align:center;font:600 max(14px,4vmin)/1.3 system-ui,sans-serif;' +
          'color:#3d4752;background:#eef1f4;border:3px dashed #aab4c0}a{font-weight:400;color:#1f55b3;word-break:break-all}</style>' +
          '<div>Web page' + (reason ? ' · ' + escapeHtml(reason) : '') + '</div><a href=\'' + address + '\' target=_blank rel=noreferrer>' + address + '</a>')
        frame.dataset.embedState = 'placeholder'
        frame.dataset.embedReason = reason
      }
    }
  }

  const api = {
    get count() { return visible.length },
    get current() {
      return { id: active?.id ?? '', index: active ? visible.indexOf(active) : -1,
        step: active?.step ?? 0, steps: active?.steps ?? 0 }
    },
    get route() { return route },
    get routes() { return routes.map(item => ({ ...item })) },
    get backTarget() { return origins.at(-1)?.id },
    get jumpHistory() { return origins.map(entry => ({ ...entry })) },
    setRoute, jump, back, restorePosition, goto: goTo, next, prev, setMode, refresh: () => scan(),
    block: registerBlock, setBlockState
  }

  Object.assign(window, { deck: api })
  window.addEventListener('resize', () => { fit(); readPosition() })
  window.addEventListener('pagehide', () => speaker?.close())
  document.addEventListener('keydown', onKey)
  document.addEventListener('click', event => {
    if (mode !== 'present' || event.defaultPrevented || event.button !== 0 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || insideBlock(event.target)) return
    const control = isControl(event.target)
    if (control) {
      if (control.matches('a[href]') && active?.element.contains(control)) {
        const href = control.getAttribute('href') ?? ''
        const match = /^#([a-z][a-z0-9-]*)(?:\/(\d+))?$/.exec(href)
        if (control.hasAttribute('data-route')) setRoute(control.getAttribute('data-route') ?? '')
        else if (href === '#@back') back()
        else if (match && slides.some(s => s.id === match[1])) jump(match[1] ?? '', Number(match[2] ?? 0))
        else return
        event.preventDefault()
        if (event.detail === 0 && active && !active.element.contains(control)) {
          const el = active.element
          const hadTabIndex = el.hasAttribute('tabindex')
          if (!hadTabIndex) el.tabIndex = -1
          el.focus({ preventScroll: true })
          if (!hadTabIndex) el.removeAttribute('tabindex')
        }
      }
      return
    }
    next()
  })
  new MutationObserver(records => {
    if (mode === 'edit' && records.some(r => r.attributeName === 'data-steps')) slides.forEach(renderSteps)
    if (records.some(r => r.attributeName === 'data-blocks')) syncBlocks()
  }).observe(root, { attributes: true, attributeFilter: ['data-steps', 'data-blocks'] })
  window.addEventListener('online', syncEmbeds)
  window.addEventListener('offline', syncEmbeds)
  document.addEventListener('securitypolicyviolation', event => {
    if (event.effectiveDirective !== 'frame-src' && event.violatedDirective !== 'frame-src') return
    for (const frame of stage.querySelectorAll('iframe[data-embed]')) {
      const embed = embeds.get(/** @type {HTMLIFrameElement} */ (frame))
      if (embed && event.blockedURI && originOf(event.blockedURI) === originOf(embed.src)) embed.refused = true
    }
    syncEmbeds()
  })
  scan(true)
})()
