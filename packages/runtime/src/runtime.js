// A classic script. The assembler places it after main.deck and before deck.js.
(() => {
  'use strict'

  /** @typedef {'present' | 'edit' | 'print' | 'scroll'} Mode */
  /** @typedef {{element: HTMLElement, id: string, cues: HTMLElement[], steps: number, step: number}} Slide */
  /** @typedef {{id: string, title: string, targetMinutes?: number}} Route */
  /** @typedef {{routes?: Route[], size?: {width?: number, height?: number}, loop?: boolean, loopSeconds?: number, vars?: Record<string, string>, embeds?: string[], travel?: string, focus?: string}} Manifest */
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
  // A host's live glance at one slide (the app's thumbnails) runs effects but never plays by itself.
  const glance = query.get('control') === 'glance'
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
  let fitScale = 1
  // Fly across the map: on the plane, main.deck holds every slide of the route at its spot and the
  // view is a camera over it. The plane is on with "travel": "fly", and while the map overview is open.
  /** @typedef {{x: number, y: number}} Spot */
  /** @typedef {{x: number, y: number, zoom: number}} Camera */
  /** @type {'cut' | 'fly' | undefined} */
  let travelChoice = query.get('travel') === 'fly' || query.get('travel') === 'cut' ? /** @type {'cut' | 'fly'} */ (query.get('travel')) : undefined
  /** @type {'cut' | 'fly'} */
  let travel = 'cut'
  let planeOn = false
  /** @type {Map<Slide, Spot>} */
  let spots = new Map()
  let plane = { width: 0, height: 0 }
  /** @type {Camera} */
  let camera = { x: 0, y: 0, zoom: 1 }
  /** @type {{pick: Slide} | undefined} */
  let overview
  /** Flying back in from the overview of a deck that otherwise cuts. */
  let landing = false
  /** The move comes from a link, Back or a restored position. */
  let leaping = false
  /** A refresh re-reads the slides without moving anywhere. */
  let refreshing = false
  /** @type {Animation | undefined} */
  let flight
  /** @type {Set<string>} */
  const visited = new Set()
  /** @type {Set<HTMLElement>} */
  const madeInert = new Set()
  // "step" softens earlier click steps on every slide that does not say otherwise (data-focus).
  let deckFocus = ''

  /** @param {unknown} value @param {number} fallback */
  function positive(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  }

  function fit() {
    const scale = mode === 'scroll' ? (root.clientWidth || innerWidth) / width : Math.min(innerWidth / width, innerHeight / height)
    fitScale = scale
    stage.style.setProperty('--deck-scale', String(scale))
    if (overview) {
      camera = overviewCamera()
      showCamera()
      drawMap()
    }
    scheduleInk()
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
    travel = travelChoice ?? (manifest.travel === 'fly' ? 'fly' : 'cut')
    deckFocus = manifest.focus === 'step' ? 'step' : ''
    fillVars(manifest.vars ?? {})
    fit()
  }

  /** @param {string | undefined} value */
  function stepNumber(value) {
    const n = Number(value)
    return Number.isSafeInteger(n) && n > 0 ? n : 0
  }

  /** @param {Slide} slide */
  function focusing(slide) {
    return (slide.element.getAttribute('data-focus') ?? deckFocus) === 'step'
  }

  /** @param {Slide} slide */
  function renderSteps(slide) {
    const showAll = mode === 'scroll' || mode === 'print' || (mode === 'edit' && root.dataset.steps === 'all')
    // Earlier steps soften so the eye stays on the newest one. A cue that holds the current step stays sharp.
    const focus = !showAll && slide.step > 0 && focusing(slide)
    slide.element.dataset.step = String(slide.step)
    for (const cue of slide.cues) {
      const start = stepNumber(cue.dataset.s)
      const end = stepNumber(cue.dataset.sEnd)
      const inRange = slide.step >= start && (!end || slide.step < end)
      cue.classList.toggle('is-on', showAll || inRange)
      cue.classList.toggle('is-earlier', focus && inRange && start < slide.step &&
        !slide.cues.some(inner => cue !== inner && cue.contains(inner) && stepNumber(inner.dataset.s) === slide.step))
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

  /** Morph joins two slides that are adjacent in the order when the later one asks for it. @param {Slide} from @param {Slide} to */
  function morphLinked(from, to) {
    const order = route ? visible : slides
    const distance = order.indexOf(to) - order.indexOf(from)
    const settings = distance > 0 ? to : from
    const morph = settings.element.hasAttribute('data-morph') || (route && stage.dataset.routeMorph?.split(' ').includes(settings.id))
    return !!morph && Math.abs(distance) === 1 && order.includes(from) && order.includes(to)
  }

  /**
   * The map: the route's slides in rows that snake (left to right, then right to left), with even
   * gaps and about as many rows as columns, so the whole map is shaped like a slide. A slide that
   * morphs from the previous one sits on top of it. Off-route slides form a group below the path.
   * @param {boolean[]} stacked For each slide on the route, whether it sits on the previous one.
   * @param {number} aside How many off-route slides the map shows.
   * @param {number} w @param {number} h The slide size.
   */
  function layOut(stacked, aside, w, h) {
    const gap = Math.round(Math.min(w, h) / 4)
    const places = stacked.filter((stack, i) => i === 0 || !stack).length
    let columns = 1
    for (let c = 1, best = Infinity; c <= places; c++) {
      const rows = Math.ceil(places / c)
      const miss = Math.abs(Math.log((c * (w + gap) - gap) / (rows * (h + gap) - gap) / (w / h)))
      if (miss < best) { best = miss; columns = c }
    }
    const across = w + gap, down = h + gap
    /** @type {Spot[]} */
    const path = []
    let place = -1
    for (const [i, stack] of stacked.entries()) {
      if (i === 0 || !stack) place++
      const row = Math.floor(place / columns), column = place % columns
      path.push({ x: (row % 2 ? columns - 1 - column : column) * across, y: row * down })
    }
    const rows = Math.ceil(places / columns)
    const top = rows ? rows * down + gap : 0
    const group = Array.from({ length: aside }, (_, i) => ({ x: (i % columns) * across, y: top + Math.floor(i / columns) * down }))
    const bottom = aside ? top + Math.ceil(aside / columns) * down : rows * down
    return { path, aside: group, width: columns * across - gap, height: Math.max(h, bottom - gap) }
  }

  /** @param {Slide} from @param {Slide} to */
  function sameSpot(from, to) {
    const a = spots.get(from), b = spots.get(to)
    return !!a && !!b && a.x === b.x && a.y === b.y
  }

  /** Off-route slides that links on the route can reach, any visited ones, and the current slide. */
  function asideSlides() {
    /** @type {Set<Slide>} */
    const found = new Set()
    const queue = [...visible]
    for (let i = 0; i < queue.length; i++) {
      for (const link of /** @type {Slide} */ (queue[i]).element.querySelectorAll('a[href^="#"]')) {
        const id = /^#([a-z][a-z0-9-]*)(?:\/\d+)?$/.exec(link.getAttribute('href') ?? '')?.[1]
        const target = slides.find(slide => slide.id === id)
        if (target && !link.closest('aside.notes') && !visible.includes(target) && !found.has(target)) {
          found.add(target)
          queue.push(target)
        }
      }
    }
    return slides.filter(slide => !visible.includes(slide) && (found.has(slide) || visited.has(slide.id) || slide === active))
  }

  function placeSlides() {
    const group = asideSlides()
    const stacked = visible.map((slide, i) => {
      const before = visible[i - 1]
      if (!before || !morphLinked(before, slide)) return false
      const keys = new Set(Array.from(before.element.querySelectorAll('[data-k]'), el => el.getAttribute('data-k')))
      return Array.from(slide.element.querySelectorAll('[data-k]')).some(el => keys.has(el.getAttribute('data-k')))
    })
    const layout = layOut(stacked, group.length, width, height)
    spots = new Map()
    visible.forEach((slide, i) => spots.set(slide, /** @type {Spot} */ (layout.path[i])))
    group.forEach((slide, i) => spots.set(slide, /** @type {Spot} */ (layout.aside[i])))
    plane = { width: layout.width, height: layout.height }
    for (const slide of slides) placeOne(slide, spots.get(slide))
  }

  /** @param {Slide} slide @param {Spot | undefined} spot */
  function placeOne(slide, spot) {
    const el = slide.element
    el.toggleAttribute('data-on-map', !!spot)
    if (spot) {
      el.style.setProperty('--map-x', String(spot.x))
      el.style.setProperty('--map-y', String(spot.y))
    } else if (el.style.getPropertyValue('--map-x')) {
      el.style.removeProperty('--map-x')
      el.style.removeProperty('--map-y')
      if (!el.getAttribute('style')) el.removeAttribute('style')
    }
  }

  /** Stacked slides show one at a time; slides at rest are still and out of the keyboard's reach. */
  function markMap() {
    /** @type {Map<string, Slide>} */
    const tops = new Map()
    for (const [slide, spot] of spots) {
      const key = spot.x + ',' + spot.y
      if (!tops.has(key) || slide === active) tops.set(key, slide)
    }
    // A host may have replaced a slide's element since it was made inert.
    for (const el of madeInert) if (!el.isConnected) madeInert.delete(el)
    for (const slide of slides) {
      const spot = planeOn ? spots.get(slide) : undefined
      const el = slide.element
      el.toggleAttribute('data-map-under', !!spot && tops.get(spot.x + ',' + spot.y) !== slide)
      el.toggleAttribute('data-visited', !!spot && visited.has(slide.id))
      const still = !!spot && (!!overview || slide !== active)
      if (still && !el.hasAttribute('inert')) { el.setAttribute('inert', ''); madeInert.add(el) }
      else if (!still && madeInert.delete(el)) el.removeAttribute('inert')
    }
  }

  function updatePlane() {
    const on = mode === 'present' && !preview && !printing.matches && !looping() && (travel === 'fly' || !!overview || landing)
    if (on !== planeOn) {
      planeOn = on
      root.toggleAttribute('data-plane', on)
      if (on) {
        placeSlides()
        if (active && spots.has(active)) camera = slideCamera(active)
        showCamera()
        for (const slide of spots.keys()) if (slide !== active) quiet(slide)
      } else {
        const done = flight
        flight = undefined
        done?.cancel()
        spots = new Map()
        for (const slide of slides) placeOne(slide, undefined)
        for (const name of ['--camera-x', '--camera-y', '--camera-zoom']) stage.style.removeProperty(name)
        stage.removeAttribute('data-camera')
      }
    }
    markMap()
  }

  /** @param {Slide | undefined} slide */
  function quiet(slide) {
    for (const media of slide?.element.querySelectorAll('video, audio') ?? []) /** @type {HTMLMediaElement} */ (media).pause?.()
  }

  /** @param {Slide} slide */
  function wake(slide) {
    for (const media of slide.element.querySelectorAll('video[autoplay], audio[autoplay]')) {
      /** @type {HTMLMediaElement} */ (media).play?.()?.catch(() => {})
    }
  }

  /** @param {Slide} slide @returns {Camera} */
  function slideCamera(slide) {
    const spot = spots.get(slide) ?? { x: 0, y: 0 }
    return { x: spot.x + width / 2, y: spot.y + height / 2, zoom: 1 }
  }

  function overviewCamera() {
    const zoom = Math.min(1, .86 * Math.min(innerWidth / fitScale / plane.width, innerHeight / fitScale / plane.height))
    return { x: plane.width / 2, y: plane.height / 2, zoom }
  }

  function showCamera() {
    stage.style.setProperty('--camera-x', String(camera.x))
    stage.style.setProperty('--camera-y', String(camera.y))
    stage.style.setProperty('--camera-zoom', String(camera.zoom))
  }

  /** @param {Camera} c */
  function cameraTransform(c) {
    return 'scale(' + fitScale * c.zoom + ') translate(' + -c.x + 'px, ' + -c.y + 'px)'
  }

  /**
   * How the camera gets from one slide to another: it stays for a morph, pans to a near slide,
   * arcs (pulls back, crosses and comes in) for a link, Back or a hop of more than two slides,
   * and cross-fades when the viewer prefers reduced motion.
   * @param {Slide} from @param {Slide} to
   */
  function cameraPath(from, to) {
    if (sameSpot(from, to)) return 'stay'
    if (reduced.matches) return 'fade'
    const hops = Math.abs(visible.indexOf(to) - visible.indexOf(from))
    return leaping || !visible.includes(from) || !visible.includes(to) || hops > 2 ? 'arc' : 'pan'
  }

  /**
   * The camera part way along a move, eased in and out. Zoom changes evenly in scale steps. An arc
   * dips to `low` at the middle.
   * @param {Camera} a @param {Camera} b @param {number} t @param {number} [low]
   */
  function between(a, b, t, low) {
    const e = t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2
    const za = Math.log(a.zoom), zb = Math.log(b.zoom)
    const dip = low === undefined ? 0 : Math.min(0, Math.log(low) - (za + zb) / 2) * Math.sin(Math.PI * e)
    return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, zoom: Math.exp(za + (zb - za) * e + dip) }
  }

  /**
   * Move the camera. The resting position is set at once; the flight is an animation over it,
   * so a key press or a resize can always land it.
   * @param {Camera} target @param {string} path @param {Slide} [from]
   */
  function aim(target, path, from) {
    land()
    if (!planeOn) return
    const start = camera
    camera = target
    showCamera()
    // Ink is drawn over the page, so it follows its element through the move (to the map and back too).
    scheduleInk()
    stage.dataset.camera = path
    if (!stage.animate || path === 'stay') return
    if (path === 'fade') {
      const a = from && spots.get(from), b = active && spots.get(active)
      if (from && a && b && from !== active) {
        // The outgoing slide fades out over the incoming one.
        const over = 'translate(' + (b.x - a.x) + 'px, ' + (b.y - a.y) + 'px)'
        flight = from.element.animate([{ transform: over, opacity: 1, zIndex: 1, visibility: 'visible' },
          { transform: over, opacity: 0, zIndex: 1, visibility: 'visible' }], { duration: 250, easing: 'ease-out' })
      } else flight = stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' })
    } else {
      const vw = innerWidth / fitScale, vh = innerHeight / fitScale
      const low = path === 'arc' ? Math.max(.2, Math.min(.75, .9 * Math.min(vw / (Math.abs(target.x - start.x) + width),
        vh / (Math.abs(target.y - start.y) + height)))) : undefined
      const frames = Array.from({ length: 17 }, (_, i) => ({ transform: cameraTransform(between(start, target, i / 16, low)) }))
      flight = stage.animate(frames, { duration: path === 'arc' ? 900 : 700 })
    }
    flight.onfinish = land
    // Landing early cancels the flight, which rejects this promise by design.
    flight.finished?.catch(() => {})
  }

  /** Finish the flight in progress at its destination. */
  function land() {
    const done = flight
    flight = undefined
    if (done) { done.onfinish = null; done.cancel() }
    if (landing) {
      landing = false
      updatePlane()
    }
  }

  /**
   * Called by select() once the new slide is active.
   * @param {Slide | undefined} previous @param {Slide | undefined} slide
   */
  function travelTo(previous, slide) {
    const fromMap = !!overview && !refreshing
    if (fromMap) closeOverview()
    if (planeOn && (refreshing || (slide && !spots.has(slide)))) placeSlides()
    updatePlane()
    if (!planeOn || !slide) return
    if (previous?.element !== slide.element) {
      quiet(previous)
      wake(slide)
    }
    if (overview) {
      camera = overviewCamera()
      showCamera()
      drawMap()
    } else if (fromMap) aim(slideCamera(slide), reduced.matches ? 'fade' : 'pan')
    else if (previous && previous.element !== slide.element && spots.has(previous) && !refreshing) aim(slideCamera(slide), cameraPath(previous, slide), previous)
    else if (previous?.element !== slide.element || !flight || refreshing) {
      land()
      if (!planeOn) return
      camera = slideCamera(slide)
      showCamera()
    }
  }

  // The map overview: the camera pulls back until the whole map fits. A line joins the route,
  // an outline marks the slide that Enter or a click flies to, and visited slides are dimmer.
  const svg = 'http://www.w3.org/2000/svg'
  const mapLayer = document.createElement('div')
  mapLayer.className = 'deck-map'
  const mapLine = document.createElementNS(svg, 'svg')
  mapLine.setAttribute('aria-hidden', 'true')
  const mapPath = document.createElementNS(svg, 'path')
  mapLine.append(mapPath)
  const mapHere = document.createElement('div')
  mapHere.className = 'deck-map-here'
  const mapPick = document.createElement('div')
  mapPick.className = 'deck-map-pick'
  const mapLabel = document.createElement('p')
  mapLabel.className = 'deck-map-label'
  mapLabel.setAttribute('aria-live', 'polite')
  mapLayer.append(mapLine, mapHere, mapPick, mapLabel)

  /** @param {boolean} [open] Toggles when left out. */
  function showMap(open = !overview) {
    if (open === !!overview || !active || mode !== 'present' || preview || printing.matches || looping()) return
    finishMorph?.()
    if (open) {
      overview = { pick: active }
      updatePlane()
      root.setAttribute('data-overview', '')
      aim(overviewCamera(), reduced.matches ? 'fade' : 'overview')
      drawMap()
      stage.dispatchEvent(new CustomEvent('deck:map', { bubbles: true, detail: { open: true } }))
    } else {
      closeOverview()
      markMap()
      aim(slideCamera(active), reduced.matches ? 'fade' : 'pan')
    }
  }

  function closeOverview() {
    overview = undefined
    landing = travel !== 'fly'
    root.removeAttribute('data-overview')
    mapLayer.remove()
    stage.dispatchEvent(new CustomEvent('deck:map', { bubbles: true, detail: { open: false } }))
  }

  /** @param {Slide} slide */
  function chooseOnMap(slide) {
    if (slide === active) showMap(false)
    else if (visible.includes(slide)) select(slide, 0)
    else jump(slide.id)
  }

  /** Slides that show on the map: one of each stack. */
  function mapTops() {
    return Array.from(spots.keys()).filter(slide => !slide.element.hasAttribute('data-map-under'))
  }

  /** @param {number} x @param {number} y Viewport coordinates. */
  function slideAt(x, y) {
    const scale = fitScale * camera.zoom
    const px = camera.x + (x - innerWidth / 2) / scale, py = camera.y + (y - innerHeight / 2) / scale
    return mapTops().find(slide => {
      const spot = /** @type {Spot} */ (spots.get(slide))
      return px >= spot.x && px <= spot.x + width && py >= spot.y && py <= spot.y + height
    })
  }

  /** Move the outline to the nearest slide in a direction. @param {number} dx @param {number} dy */
  function movePick(dx, dy) {
    if (!overview) return
    const from = /** @type {Spot} */ (spots.get(overview.pick))
    let best, score = Infinity
    for (const slide of mapTops()) {
      const spot = /** @type {Spot} */ (spots.get(slide))
      const along = (spot.x - from.x) * dx + (spot.y - from.y) * dy
      const aside = Math.abs((spot.x - from.x) * dy) + Math.abs((spot.y - from.y) * dx)
      if (along > 0 && along + 2 * aside < score) { score = along + 2 * aside; best = slide }
    }
    if (best) {
      overview.pick = best
      drawMap()
    }
  }

  function drawMap() {
    if (!overview) return
    const scale = fitScale * camera.zoom
    /** @param {number} x @param {number} y */
    const at = (x, y) => (innerWidth / 2 + (x - camera.x) * scale) + ',' + (innerHeight / 2 + (y - camera.y) * scale)
    let line = ''
    for (let i = 1; i < visible.length; i++) {
      const a = spots.get(/** @type {Slide} */ (visible[i - 1])), b = spots.get(/** @type {Slide} */ (visible[i]))
      if (!a || !b || (a.x === b.x && a.y === b.y)) continue
      // Neighbours share a row or a column, so the line crosses only the gap between them.
      if (a.y === b.y) line += 'M' + at(Math.min(a.x, b.x) + width, a.y + height / 2) + 'L' + at(Math.max(a.x, b.x), a.y + height / 2)
      else line += 'M' + at(a.x + width / 2, Math.min(a.y, b.y) + height) + 'L' + at(a.x + width / 2, Math.max(a.y, b.y))
    }
    mapPath.setAttribute('d', line)
    /** @param {HTMLElement} box @param {Slide} slide */
    function frame(box, slide) {
      const spot = /** @type {Spot} */ (spots.get(slide))
      const [left, top] = at(spot.x, spot.y).split(',')
      Object.assign(box.style, { left: left + 'px', top: top + 'px', width: width * scale + 'px', height: height * scale + 'px' })
    }
    const pick = overview.pick
    frame(mapPick, pick)
    if (active) frame(mapHere, active)
    mapHere.hidden = pick === active
    const where = visible.includes(pick) ? (visible.indexOf(pick) + 1) + ' of ' + visible.length : 'Off route'
    mapLabel.textContent = 'Map · ' + (routes.find(item => item.id === route)?.title ?? 'All slides') + ' — ' + where + ': ' + slideTitle(pick)
    if (!mapLayer.isConnected) document.body.append(mapLayer)
  }

  /** @param {string} key */
  function mapKey(key) {
    if (!overview) return false
    switch (key) {
      case 'ArrowRight': movePick(1, 0); break
      case 'ArrowLeft': movePick(-1, 0); break
      case 'ArrowDown': movePick(0, 1); break
      case 'ArrowUp': movePick(0, -1); break
      case 'Enter': chooseOnMap(overview.pick); break
      case 'Escape': case 'm': case 'M': showMap(false); break
      default: return false
    }
    return true
  }

  /** @param {'cut' | 'fly'} value */
  function setTravel(value) {
    if (value !== 'cut' && value !== 'fly') return
    travelChoice = travel = value
    updatePlane()
  }
  /** @param {Slide} from @param {Slide} to */
  function prepareMorph(from, to) {
    const order = route ? visible : slides
    const settings = order.indexOf(to) > order.indexOf(from) ? to : from
    if (mode !== 'present' || preview || reduced.matches || printing.matches || !from.element.animate || !morphLinked(from, to) ||
        (planeOn && (overview || !sameSpot(from, to)))) return
    // Measure with the camera at rest.
    land()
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
      if (mode === 'present' && !preview) visited.add(slide.id)
    }
    travelTo(previous, slide)
    if (slide) {
      placeLens(slide)
      if (morph) morph()
      updateHash()
      if (previous?.element !== slide.element) {
        slide.element.dispatchEvent(new CustomEvent('deck:slide', {
          bubbles: true, detail: { id: slide.id, index: visible.indexOf(slide) }
        }))
      }
      if (slide.step !== oldStep) {
        const from = slides.findIndex(item => item.id === previous?.id)
        const moved = from < 0 ? 0 : slides.indexOf(slide) - from
        const direction = Math.sign(moved || slide.step - oldStep)
        slide.element.dispatchEvent(new CustomEvent('deck:step', {
          bubbles: true, detail: { id: slide.id, step: slide.step, steps: slide.steps, direction }
        }))
      }
    }
    updateSpeaker()
    updateControls()
    scheduleLoop()
    syncEmbeds()
    drawLens()
    syncCameras()
    scheduleInk()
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
    leap(() => select(target, step))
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
    leap(() => select(target, step))
    historyChanged()
    if (mode === 'scroll') target.element.scrollIntoView()
  }

  /** Run a move that the camera treats as a long hop. @param {() => void} move */
  function leap(move) {
    leaping = true
    try { move() } finally { leaping = false }
  }

  function historyChanged() {
    stage.dispatchEvent(new CustomEvent('deck:history', { bubbles: true }))
  }

  function back() {
    const origin = origins.pop()
    const target = slides.find(slide => slide.id === origin?.id)
    if (target && origin) {
      leap(() => select(target, origin.step))
      historyChanged()
      if (mode === 'scroll') target.element.scrollIntoView()
    }
  }

  /** @param {string} id */
  function setRoute(id) {
    if (id === route || (id && !routes.some(item => item.id === id))) return
    route = id
    filterRoute()
    if (planeOn) {
      placeSlides()
      if (active) {
        camera = overview ? overviewCamera() : slideCamera(active)
        showCamera()
      }
      markMap()
      drawMap()
    }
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
    if (overview && value !== 'present') closeOverview()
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
    updatePlane()
    updateControls()
    scheduleLoop()
    syncBlocks()
    drawLens()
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
    measureFrames()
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
    refreshing = true
    try { select(target, step, target ? oldSteps.get(target.id) ?? 0 : 0) } finally { refreshing = false }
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
  function looping() { return mode === 'present' && loopSeconds > 0 && !preview && !glance && !printing.matches && !reduced.matches }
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
    if (overview && printing.matches) closeOverview()
    updatePlane()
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
    if (mapKey(event.key)) { event.preventDefault(); return }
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
      case 'm': showMap(); break
      case 'l': lensEnabled = !lensEnabled; drawLens(); break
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

  /** @param {Slide} slide */
  function slideTitle(slide) {
    return slide.element.dataset.title || readableText(slide.element.querySelector('h1,h2,h3,h4,h5,h6')) || slide.id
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
    const title = slide => slide && slideTitle(slide)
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
    syncCameras()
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
      return local || /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(parsed.hostname) ? parsed.origin : ''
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
        frame.setAttribute('sandbox', origin ? 'allow-popups allow-popups-to-escape-sandbox' : '')
        const address = escapeHtml(embed.src)
        const destination = origin ? '<a href=\'' + escapeHtml(new URL(embed.src).href) + '\' target=_blank rel=noreferrer>' + address + '</a>'
          : '<span>' + address + '</span>'
        frame.setAttribute('srcdoc', '<!doctype html><meta charset="utf-8"><style>html,body{height:100%;margin:0}body{box-sizing:border-box;' +
          'display:grid;place-content:center;gap:.5em;padding:4%;text-align:center;font:600 max(14px,4vmin)/1.3 system-ui,sans-serif;' +
          'color:#3d4752;background:#eef1f4;border:3px dashed #aab4c0}a{font-weight:400;color:#1f55b3;word-break:break-all}</style>' +
          '<div>Web page' + (reason ? ' · ' + escapeHtml(reason) : '') + '</div>' + destination)
        frame.dataset.embedState = 'placeholder'
        frame.dataset.embedReason = reason
      }
    }
  }

  // A lens layer is one direct child of a slide marked data-lens: a second picture of the slide
  // (or, with data-lens-over, of one keyed element) that shows only inside a lens under the
  // pointer while presenting. It is never shown in print, scroll view or the editor's still views.
  let lensEnabled = true
  /** @type {{x: number, y: number} | null} The local pointer, in viewport pixels. */
  let lensPointer = null
  /** @type {{x: number, y: number} | null} A host's pointer, as fractions of the slide. */
  let lensRemote = null
  let lensFrame = 0

  /** @param {Slide | undefined} slide */
  function lensOf(slide) {
    const layer = slide?.element.querySelector(':scope > [data-lens]')
    return layer instanceof HTMLElement ? layer : null
  }

  /** Size the layer to the element it covers, in design pixels. @param {Slide} slide */
  function placeLens(slide) {
    const layer = lensOf(slide)
    root.toggleAttribute('data-lens-slide', !!layer && slide === active)
    if (!layer) return
    const size = Number(layer.dataset.lensSize)
    layer.style.setProperty('--lens-size', (Number.isFinite(size) && size > 0 ? size : 260) + 'px')
    const key = layer.dataset.lensOver
    const target = key ? Array.from(slide.element.querySelectorAll('[data-k]'))
      .find(el => el.getAttribute('data-k') === key && !layer.contains(el)) : undefined
    const sides = ['left', 'top', 'width', 'height']
    if (!target) { for (const side of sides) layer.style.removeProperty('--lens-' + side); return }
    const frame = slide.element.getBoundingClientRect(), box = target.getBoundingClientRect()
    const zoom = frame.width / slide.element.offsetWidth || 1
    const values = [(box.left - frame.left) / zoom - slide.element.clientLeft, (box.top - frame.top) / zoom - slide.element.clientTop,
      box.width / zoom, box.height / zoom]
    sides.forEach((side, i) => layer.style.setProperty('--lens-' + side, Math.round((values[i] ?? 0) * 100) / 100 + 'px'))
  }

  function drawLens() {
    lensFrame = 0
    // While the pen is on, the pointer draws: the lens waits until it is off again.
    const layer = mode === 'present' && lensEnabled && !drawing && !printing.matches ? lensOf(active) : null
    for (const other of stage.querySelectorAll('.lens-on')) if (other !== layer) other.classList.remove('lens-on')
    if (!layer || !active) return
    const frame = active.element.getBoundingClientRect()
    const point = lensRemote ? { x: frame.left + lensRemote.x * frame.width, y: frame.top + lensRemote.y * frame.height } : lensPointer
    if (!point || point.x < frame.left || point.x > frame.right || point.y < frame.top || point.y > frame.bottom) {
      layer.classList.remove('lens-on')
      return
    }
    layer.classList.add('lens-on')
    const box = layer.getBoundingClientRect()
    const zoom = box.width / layer.offsetWidth || 1
    layer.style.setProperty('--lens-x', Math.round((point.x - box.left) / zoom) + 'px')
    layer.style.setProperty('--lens-y', Math.round((point.y - box.top) / zoom) + 'px')
  }

  function scheduleLens() {
    if (!lensFrame) lensFrame = requestAnimationFrame(drawLens)
  }

  /** @param {PointerEvent} event */
  function lensPointerMoved(event) {
    // A finger drags the lens. A lifted finger, or a pointer leaving the window, puts it away.
    const gone = event.type === 'pointerout' ? !event.relatedTarget : event.pointerType === 'touch' && (event.type === 'pointerup' || event.type === 'pointercancel')
    lensPointer = gone ? null : { x: event.clientX, y: event.clientY }
    if (lensOf(active)) scheduleLens()
  }
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'pointerout']) {
    document.addEventListener(type, event => lensPointerMoved(/** @type {PointerEvent} */ (event)), { passive: true })
  }

  /** A host moves the lens from another window. Null puts it away. @param {{x: number, y: number} | null} point */
  function setLens(point) {
    const valid = point && [point.x, point.y].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    lensRemote = valid ? { x: point.x, y: point.y } : null
    drawLens()
  }

  // Device frames draw their bezels in hundredths of the element's width, so they scale with it. A tilt
  // looks from 1.6 times the element's mean size: wide and tall elements turn alike, and clearly at 10 degrees.
  const framed = ':scope > section.slide :is([data-frame], [style*="--tilt-"])'
  /** @param {Element} element */
  function sizeFrame(element) {
    if (!(element instanceof HTMLElement)) return
    const unit = element.offsetWidth / 100 + 'px'
    if (element.style.getPropertyValue('--frame-unit') !== unit) element.style.setProperty('--frame-unit', unit)
    const mean = Math.sqrt(element.offsetWidth * element.offsetHeight)
    const depth = Math.round(mean * 16) / 10 + 'px'
    if (mean && element.style.getPropertyValue('--frame-depth') !== depth) element.style.setProperty('--frame-depth', depth)
  }
  const frameSizes = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    for (const entry of entries) sizeFrame(entry.target)
  }) : undefined
  function measureFrames() {
    frameSizes?.disconnect()
    for (const element of stage.querySelectorAll(framed)) {
      sizeFrame(element)
      // The bezel is the border, so a new unit never resizes the border box (Safari reports a loop otherwise).
      frameSizes?.observe(element, { box: 'border-box' })
    }
  }

  // Camera elements ([data-camera]) show the presenter's camera, cropped to fill, while presenting
  // (or when a host sets data-cameras="live" on <html>). The browser asks for permission; refused or
  // missing, the element stays an empty shape. The stream opens one slide ahead and closes once no
  // camera element is within one slide. The live <video> is the only node added, and removed again.
  /** @type {Map<HTMLElement, HTMLVideoElement>} */
  const cameraFeeds = new Map()
  /** @type {MediaStream | undefined} */
  let cameraStream
  let cameraOpening = false
  let cameraRefused = false

  function camerasLive() {
    const host = root.dataset.cameras
    if (host === 'off' || mode === 'print' || printing.matches || preview) return false
    return host === 'live' || mode === 'present'
  }

  function camerasInReach() {
    if (!camerasLive() || !active) return []
    const near = mode === 'present' ? [adjacent(-1), active, adjacent(1)] : [active]
    return near.flatMap(slide => slide ? Array.from(/** @type {NodeListOf<HTMLElement>} */ (slide.element.querySelectorAll('[data-camera]'))) : [])
      .filter(element => !element.closest('aside.notes'))
  }

  function stopCamera() {
    for (const [element, video] of cameraFeeds) {
      video.remove()
      element.removeAttribute('data-camera-state')
    }
    cameraFeeds.clear()
    cameraStream?.getTracks().forEach(track => track.stop())
    cameraStream = undefined
  }

  /** A host names the camera by its label: <html data-camera-device> or ?camera=. Otherwise the system default. */
  async function openCamera() {
    const devices = navigator.mediaDevices
    if (!devices?.getUserMedia) throw new Error('No camera access in this browser')
    const wanted = root.dataset.cameraDevice || query.get('camera') || ''
    /** @type {MediaTrackConstraints | boolean} */
    let video = true
    if (wanted) {
      const list = await devices.enumerateDevices().catch(() => [])
      const match = list.find(device => device.kind === 'videoinput' && device.label === wanted)
      if (match?.deviceId) video = { deviceId: { exact: match.deviceId } }
    }
    return devices.getUserMedia({ video, audio: false })
  }

  function syncCameras() {
    const wanted = new Set(camerasInReach())
    for (const [element, video] of cameraFeeds) {
      if (wanted.has(element) && element.contains(video)) continue
      video.remove()
      element.removeAttribute('data-camera-state')
      cameraFeeds.delete(element)
    }
    if (!wanted.size) { stopCamera(); return }
    if (cameraRefused || cameraOpening) return
    if (!cameraStream) {
      cameraOpening = true
      openCamera().then(stream => { cameraStream = stream }, () => { cameraRefused = true })
        .finally(() => { cameraOpening = false; syncCameras() })
      return
    }
    for (const element of wanted) {
      if (cameraFeeds.has(element)) continue
      const video = document.createElement('video')
      video.dataset.cameraFeed = ''
      video.setAttribute('aria-hidden', 'true')
      video.muted = true
      video.playsInline = true
      video.autoplay = true
      video.srcObject = cameraStream
      element.append(video)
      element.setAttribute('data-camera-state', 'live')
      cameraFeeds.set(element, video)
      video.play()?.catch(() => {})
    }
  }

  function restartCamera() {
    stopCamera()
    cameraRefused = false
    syncCameras()
  }

  // Ink. In present mode D turns drawing on and off, X switches between the slide's accent and a
  // colour that contrasts with its background, Z removes the slide's last stroke and Shift+Z
  // clears the slide. A stroke belongs to the element it started on (the nearest data-k, else the
  // slide) and keeps its points as fractions of that element's box, so it follows the element
  // through steps, window resizes and a morph onto the next slide. Ink is held in memory only.
  /** @typedef {{id: string, slide: string, key: string, colour: 0 | 1, points: number[]}} Stroke */
  /** @typedef {{type: 'stroke', stroke: Stroke} | {type: 'remove', ids: string[]}} InkChange */
  /** @type {Stroke[]} */
  let strokes = []
  let drawing = false
  /** @type {0 | 1} */
  let inkColour = 0
  /** @type {{stroke: Stroke, anchor: Element, pointer: number | null, x: number, y: number} | undefined} */
  let pen
  let inkFrame = 0
  let publishFrame = 0
  const inkLayer = document.createElementNS(svg, 'svg')
  inkLayer.setAttribute('class', 'deck-ink')
  inkLayer.setAttribute('aria-hidden', 'true')
  document.body.append(inkLayer)
  // An anchor thinner than this (in design pixels) would stretch the ink, so its parent takes it.
  const thinnest = 24

  function deckScale() { return stage.getBoundingClientRect().width / width || 1 }

  /** @param {Element} section @param {string} key */
  function keyed(section, key) {
    return Array.from(section.querySelectorAll('[data-k]')).find(el => el.getAttribute('data-k') === key && !el.closest('aside.notes'))
  }

  /** @param {Slide} slide */
  function morphsIn(slide) {
    return slide.element.hasAttribute('data-morph') || !!(route && stage.dataset.routeMorph?.split(' ').includes(slide.id))
  }

  /** A keyed stroke also shows on slides that reach its own slide through a run of morphs. @param {string} from @param {Slide} to @param {string} key */
  function morphCarries(from, to, key) {
    const order = route ? visible : slides
    const a = order.findIndex(slide => slide.id === from), b = order.indexOf(to)
    if (a < 0 || b < 0) return false
    for (let i = Math.min(a, b) + 1; i <= Math.max(a, b); i++) {
      const slide = order[i]
      if (!slide || !morphsIn(slide) || !keyed(slide.element, key)) return false
    }
    return true
  }

  /** The element a stroke is drawn on right now, if it is shown. @param {Stroke} stroke */
  function anchorOf(stroke) {
    if (!active || mode !== 'present') return
    if (!stroke.key) return stroke.slide === active.id ? active.element : undefined
    if (stroke.slide !== active.id && !morphCarries(stroke.slide, active, stroke.key)) return
    const el = keyed(active.element, stroke.key)
    if (!el || el.closest('[data-s]:not(.is-on)') || getComputedStyle(el).visibility === 'hidden') return
    const box = el.getBoundingClientRect()
    return box.width && box.height ? el : undefined
  }

  /**
   * The innermost shown keyed element under a point, for a pointer aimed at something over the slide
   * (the canvas that records a talk). @param {Element} slide @param {number} x @param {number} y
   */
  function keyedAt(slide, x, y) {
    /** @type {Element | null} */
    let found = null
    for (const el of slide.querySelectorAll('[data-k]')) {
      const box = el.getBoundingClientRect()
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom && !el.closest('aside.notes, [data-s]:not(.is-on)')) found = el
    }
    return found
  }

  /** @param {Element | null} target @param {number} x @param {number} y */
  function anchorFor(target, x, y) {
    const slide = active?.element
    if (!slide) return
    const smallest = thinnest * deckScale()
    let el = target && slide.contains(target) ? target.closest('[data-k]') : keyedAt(slide, x, y)
    while (el && el !== slide && slide.contains(el)) {
      const box = el.getBoundingClientRect()
      if (box.width >= smallest && box.height >= smallest && !el.closest('aside.notes')) return el
      el = el.parentElement?.closest('[data-k]') ?? null
    }
    return slide
  }

  /** @param {Element} slide */
  function darkBackground(slide) {
    for (let el = /** @type {Element | null} */ (slide); el; el = el.parentElement) {
      const colour = getComputedStyle(el).backgroundColor
      const [r = 0, g = 0, b = 0, a = 1] = colour.match(/[\d.]+/g)?.map(Number) ?? []
      if (colour.startsWith('rgb') && a > 0) return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128
    }
    return false
  }

  /** @param {0 | 1} choice */
  function inkPaint(choice) {
    const slide = active?.element
    if (!slide) return 'transparent'
    if (choice === 1) return darkBackground(slide) ? '#ffffff' : '#141414'
    return getComputedStyle(slide).getPropertyValue('--accent').trim() || '#d9480f'
  }

  /**
   * Points are x, y fractions of the anchor's box. The curve runs through the midpoints between
   * samples with each sample as the control point, which smooths the jitter of a hand-drawn line.
   * @param {number[]} points @param {{left: number, top: number, width: number, height: number}} box
   */
  function inkPath(points, box) {
    /** @param {number} n */
    const r = n => Math.round(n * 10) / 10
    /** @param {number} i */
    const at = i => [box.left + (points[2 * i] ?? 0) * box.width, box.top + (points[2 * i + 1] ?? 0) * box.height]
    const count = Math.floor(points.length / 2)
    if (!count) return ''
    const [x0 = 0, y0 = 0] = at(0)
    let d = 'M' + r(x0) + ' ' + r(y0)
    if (count === 1) return d + 'h.01'
    for (let i = 1; i < count - 1; i++) {
      const [x = 0, y = 0] = at(i), [nx = 0, ny = 0] = at(i + 1)
      d += 'Q' + r(x) + ' ' + r(y) + ' ' + r((x + nx) / 2) + ' ' + r((y + ny) / 2)
    }
    const [x = 0, y = 0] = at(count - 1)
    return d + 'L' + r(x) + ' ' + r(y)
  }

  function scheduleInk() {
    if (!inkFrame && strokes.length) inkFrame = requestAnimationFrame(drawInk)
  }

  function drawInk() {
    inkFrame = 0
    const weight = String(Math.max(2, 6 * deckScale()))
    const paths = []
    for (const stroke of strokes) {
      const anchor = anchorOf(stroke)
      if (!anchor) continue
      const path = document.createElementNS(svg, 'path')
      path.setAttribute('d', inkPath(stroke.points, anchor.getBoundingClientRect()))
      path.setAttribute('data-stroke', stroke.id)
      path.setAttribute('stroke', inkPaint(stroke.colour))
      path.setAttribute('stroke-width', weight)
      paths.push(path)
    }
    inkLayer.replaceChildren(...paths)
    // Follow anchors while a step reveal or a morph is still moving them.
    if (paths.length && document.getAnimations?.().some(animation => animation.playState === 'running')) scheduleInk()
  }

  /** @param {InkChange} change */
  function publishInk(change) {
    stage.dispatchEvent(new CustomEvent('deck:ink', { bubbles: true, detail: change }))
  }

  /** @param {Stroke} stroke */
  function strokeChange(stroke) { return { type: /** @type {const} */ ('stroke'), stroke: { ...stroke, points: stroke.points.slice() } } }

  /** @param {number} x @param {number} y @param {Element | null} target client coordinates and the element under them */
  function beginStroke(x, y, target) {
    endStroke()
    const anchor = mode === 'present' ? anchorFor(target, x, y) : undefined
    if (!active || !anchor) return
    const key = anchor === active.element ? '' : anchor.getAttribute('data-k') ?? ''
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
    const stroke = { id, slide: active.id, key, colour: inkColour, points: [] }
    strokes.push(stroke)
    pen = { stroke, anchor, pointer: null, x: -Infinity, y: -Infinity }
    addPoint(x, y)
  }

  /** @param {number} x @param {number} y */
  function addPoint(x, y) {
    // Hosts relay strokes of up to 2,000 points.
    if (!pen || Math.hypot(x - pen.x, y - pen.y) < 2 || pen.stroke.points.length >= 4000) return
    const box = pen.anchor.getBoundingClientRect()
    if (!box.width || !box.height) return
    const fraction = /** @param {number} n */ n => Math.round(n * 10000) / 10000
    pen.x = x
    pen.y = y
    pen.stroke.points.push(fraction((x - box.left) / box.width), fraction((y - box.top) / box.height))
    scheduleInk()
    if (!publishFrame) publishFrame = requestAnimationFrame(() => {
      publishFrame = 0
      if (pen) publishInk(strokeChange(pen.stroke))
    })
  }

  function endStroke() {
    if (!pen) return
    const { stroke } = pen
    pen = undefined
    if (stroke.points.length) publishInk(strokeChange(stroke))
    else strokes = strokes.filter(item => item !== stroke)
  }

  /** @param {string[]} ids @param {boolean} [relayed] a change from another window is not published again */
  function removeStrokes(ids, relayed = false) {
    const gone = new Set(ids)
    if (!strokes.some(stroke => gone.has(stroke.id))) return
    if (pen && gone.has(pen.stroke.id)) pen = undefined
    strokes = strokes.filter(stroke => !gone.has(stroke.id))
    if (!strokes.length) inkLayer.replaceChildren()
    scheduleInk()
    if (!relayed) publishInk({ type: 'remove', ids: ids.filter(id => gone.has(id)) })
  }

  function undoInk() {
    for (let i = strokes.length - 1; i >= 0; i--) {
      const stroke = strokes[i]
      if (stroke && anchorOf(stroke)) { removeStrokes([stroke.id]); return }
    }
  }

  function clearSlideInk() {
    removeStrokes(strokes.filter(stroke => stroke.slide === active?.id || anchorOf(stroke)).map(stroke => stroke.id))
  }

  /** A host relays a change made in another window. It is not published again. @param {InkChange} change */
  function applyInk(change) {
    if (change?.type === 'remove' && Array.isArray(change.ids)) removeStrokes(change.ids, true)
    if (change?.type !== 'stroke' || typeof change.stroke?.id !== 'string' || !Array.isArray(change.stroke.points)) return
    const stroke = { ...change.stroke, points: change.stroke.points.slice() }
    const index = strokes.findIndex(item => item.id === stroke.id)
    if (index < 0) strokes.push(stroke)
    else strokes[index] = stroke
    scheduleInk()
  }

  /** @param {{drawing?: boolean, colour?: 0 | 1}} options */
  function setInk({ drawing: on = drawing, colour = inkColour }) {
    if (typeof on !== 'boolean' || (colour !== 0 && colour !== 1) || (on === drawing && colour === inkColour)) return
    drawing = on
    inkColour = colour
    if (!drawing) endStroke()
    root.toggleAttribute('data-ink-drawing', drawing && !preview)
    drawLens()
    stage.dispatchEvent(new CustomEvent('deck:ink-mode', { bubbles: true, detail: { drawing, colour } }))
  }

  /** A host draws for a pointer it tracks itself, in client coordinates. @param {'down' | 'move' | 'up'} phase @param {number} x @param {number} y */
  function inkPointer(phase, x, y) {
    if (phase === 'down') beginStroke(x, y, document.elementFromPoint(x, y))
    else addPoint(x, y)
    if (phase === 'up') endStroke()
  }

  // On the map a click picks a slide: a stroke there would belong to the current slide but lie over another.
  function drawsHere() { return drawing && mode === 'present' && !preview && !overview }
  window.addEventListener('pointerdown', event => {
    if (!drawsHere() || event.button !== 0 || !event.isPrimary || event.target === viewLink) return
    event.preventDefault()
    event.stopImmediatePropagation()
    beginStroke(event.clientX, event.clientY, event.target instanceof Element ? event.target : null)
    if (pen) pen.pointer = event.pointerId
  }, true)
  window.addEventListener('pointermove', event => {
    if (pen?.pointer === event.pointerId) addPoint(event.clientX, event.clientY)
  }, true)
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, event => {
      if (pen?.pointer !== /** @type {PointerEvent} */ (event).pointerId) return
      if (type === 'pointerup') addPoint(/** @type {PointerEvent} */ (event).clientX, /** @type {PointerEvent} */ (event).clientY)
      endStroke()
    }, true)
  }
  // While drawing, a click is part of a stroke: it neither advances the slide nor operates anything.
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu']) {
    window.addEventListener(type, event => {
      if (!drawsHere() || event.target === viewLink) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
  }
  document.addEventListener('keydown', event => {
    if (mode !== 'present' || preview || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
        event.repeat || insideBlock(event.target) || isControl(event.target)) return
    switch (event.key.toLowerCase()) {
      case 'd': setInk({ drawing: !drawing }); break
      case 'x': setInk({ colour: inkColour ? 0 : 1 }); break
      case 'z': if (event.shiftKey) clearSlideInk(); else undoInk(); break
      default: return
    }
    event.preventDefault()
  })
  document.addEventListener('deck:slide', () => endStroke())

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
    block: registerBlock, setBlockState, setLens,
    get travel() { return travel },
    setTravel,
    get mapOpen() { return !!overview },
    /** @param {boolean} [open] */
    map: open => showMap(open === undefined ? undefined : !!open),
    ink: Object.freeze({
      get drawing() { return drawing },
      get colour() { return inkColour },
      set: setInk, pointer: inkPointer, undo: undoInk, clearSlide: clearSlideInk, apply: applyInk
    })
  }

  Object.assign(window, { deck: api })
  window.addEventListener('resize', () => { fit(); readPosition(); drawLens() })
  // Fonts and pictures can move the element a lens layer covers.
  window.addEventListener('load', () => { if (active) placeLens(active) })
  void document.fonts?.ready.then(() => { if (active) placeLens(active) })
  window.addEventListener('pagehide', () => { speaker?.close(); stopCamera() })
  document.addEventListener('keydown', onKey)
  document.addEventListener('click', event => {
    if (mode !== 'present' || event.defaultPrevented || event.button !== 0 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (overview) {
      const slide = slideAt(event.clientX, event.clientY)
      if (slide) chooseOnMap(slide)
      event.preventDefault()
      return
    }
    if (insideBlock(event.target)) return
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
    if (records.some(r => r.attributeName === 'data-camera-device')) restartCamera()
    else if (records.some(r => r.attributeName === 'data-cameras')) syncCameras()
  }).observe(root, { attributes: true, attributeFilter: ['data-steps', 'data-blocks', 'data-cameras', 'data-camera-device'] })
  // A pinch out on a trackpad (a wheel event with Control held) opens the map; a pinch in goes back in.
  let pinch = 0
  /** @type {number | undefined} */
  let pinchTimer
  window.addEventListener('wheel', event => {
    if (!event.ctrlKey || mode !== 'present' || preview || looping()) return
    event.preventDefault()
    pinch += event.deltaY
    window.clearTimeout(pinchTimer)
    pinchTimer = window.setTimeout(() => { pinch = 0 }, 300)
    if (pinch > 40 && !overview) { pinch = 0; showMap(true) }
    else if (pinch < -40 && overview) { pinch = 0; chooseOnMap(slideAt(event.clientX, event.clientY) ?? overview.pick) }
  }, { passive: false })
  // Two fingers on a touch screen pinch the same way, except on an interactive block or while a finger draws.
  /** @type {number | undefined} The gap between the fingers when the pinch started or last opened or closed the map. */
  let spread
  window.addEventListener('touchmove', event => {
    const [a, b] = Array.from(event.touches)
    if (!a || !b || event.touches.length > 2 || mode !== 'present' || preview || looping() || pen || insideBlock(event.target)) return
    if (event.cancelable) event.preventDefault()
    const gap = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    if (spread === undefined) spread = gap
    if (gap < spread * .7 && !overview) { spread = gap; showMap(true) }
    else if (gap > spread / .7 && overview) {
      spread = gap
      chooseOnMap(slideAt((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2) ?? overview.pick)
    }
  }, { passive: false })
  for (const type of ['touchstart', 'touchend', 'touchcancel']) window.addEventListener(type, () => { spread = undefined }, { passive: true })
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
