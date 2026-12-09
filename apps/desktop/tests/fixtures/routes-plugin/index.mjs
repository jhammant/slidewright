// Test dialect that opts in to routes and slide links. Slides live in talk.html, the route list in cuts.json,
// and the page uses its own small player (not the bundled runtime) that implements the routes contract.

/** A sample deck: a hidden appendix, a demo left out of the "brief" cut and links between slides. */
export const sample = {
  'talk.html': [
    '<section class="slide" data-id="welcome"><h1>Keeping a lighthouse</h1><a href="#" data-route="brief">Short version</a></section>',
    '<section class="slide" data-id="lamp"><h2>The lamp</h2><p data-s="1">It turns twice a minute.</p><a href="#lens/1">Lens detail</a></section>',
    '<section class="slide" data-id="demo" data-exclude-routes="brief"><h2>Lighting the lamp</h2></section>',
    '<section class="slide" data-id="weather"><h2>Weather log</h2></section>',
    '<section class="slide" data-id="lens" data-hidden><h2>The lens</h2><p data-s="1">Eight panels.</p><a href="#@back">Back</a></section>',
    '<section class="slide" data-id="close"><h2>Questions</h2></section>'
  ].join('\n') + '\n',
  'cuts.json': '[\n  { "id": "brief", "title": "Brief tour", "targetMinutes": 10 }\n]\n'
}

/** The page's player: window.deck with the routes part of the runtime contract. */
export function player() {
  const root = document.documentElement
  const stage = document.querySelector('main.deck')
  const query = new URLSearchParams(location.search)
  const cuts = JSON.parse(document.getElementById('cuts')?.textContent || '[]')
  let mode = query.get('mode') || root.dataset.mode || 'present'
  const initial = query.get('route') ?? stage.dataset.route ?? ''
  let route = cuts.some(cut => cut.id === initial) ? initial : ''
  let slides = [], visible = [], active, step = 0
  const origins = []
  const fire = (target, name, detail) => target.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }))
  const historyChanged = () => fire(stage, 'deck:history')
  const byId = id => slides.find(slide => slide.dataset.id === id)
  const stepsOf = slide => Math.max(0, ...Array.from(slide.querySelectorAll('[data-s]'), el => Number(el.dataset.s) || 0))
  const following = (slide, direction) => {
    for (let i = slides.indexOf(slide) + direction; i >= 0 && i < slides.length; i += direction) {
      if (visible.includes(slides[i])) return slides[i]
    }
  }

  function scan() {
    slides = Array.from(stage.children).filter(el => el.matches('section.slide'))
    visible = slides.filter(slide => !slide.hasAttribute('data-hidden') &&
      !(route && (slide.dataset.excludeRoutes || '').split(/\s+/).includes(route)))
    for (const slide of slides) {
      const n = visible.indexOf(slide) + 1
      slide.toggleAttribute('data-off-route', !!route && !n)
      if (n) slide.dataset.n = String(n)
      else slide.removeAttribute('data-n')
    }
  }

  function show(slide, to) {
    const previous = active, before = previous === slide ? step : -1
    previous?.removeAttribute('data-active')
    active = slide
    step = to === 'end' ? stepsOf(slide) : Math.max(0, Math.min(stepsOf(slide), Math.trunc(to) || 0))
    slide.setAttribute('data-active', '')
    slide.dataset.step = String(step)
    const all = mode === 'print' || root.dataset.steps === 'all'
    for (const el of slide.querySelectorAll('[data-s]')) el.classList.toggle('is-on', all || Number(el.dataset.s) <= step)
    if (previous !== slide) fire(slide, 'deck:slide', { id: slide.dataset.id, index: visible.indexOf(slide) })
    if (before !== step) fire(slide, 'deck:step', { id: slide.dataset.id, step, steps: stepsOf(slide), direction: step < before ? -1 : 1 })
  }

  function goto(target, to = 0) {
    const slide = typeof target === 'number' ? visible[target] : byId(target)
    if (slide && (mode === 'edit' || visible.includes(slide))) show(slide, to)
  }
  function jump(id, to = 0) {
    const slide = byId(id)
    if (!slide || !active || (slide === active && step === to)) return
    origins.push({ id: active.dataset.id, step })
    show(slide, to)
    historyChanged()
  }
  function back() {
    const origin = origins.pop()
    const slide = origin && byId(origin.id)
    if (!slide) return
    show(slide, origin.step)
    historyChanged()
  }
  function restorePosition(id, to, history) {
    const slide = byId(id)
    if (!slide) return
    origins.length = 0
    for (const entry of history) {
      const caller = byId(entry.id)
      if (caller && Number.isSafeInteger(entry.step)) origins.push({ id: entry.id, step: Math.max(0, Math.min(stepsOf(caller), entry.step)) })
    }
    show(slide, to)
    historyChanged()
  }
  function setRoute(id) {
    if (id === route || (id && !cuts.some(cut => cut.id === id))) return
    route = id
    scan()
    if (/^https?:$/.test(location.protocol)) {
      const url = new URL(location.href)
      if (id) url.searchParams.set('route', id)
      else url.searchParams.delete('route')
      history.replaceState(null, '', url)
    }
    fire(stage, 'deck:route', { route })
  }
  function next() {
    if (!active) return
    if (visible.includes(active) && step < stepsOf(active)) return show(active, step + 1)
    // Off the route, Next resumes after the slide that jumped here, or returns to it when nothing follows.
    const caller = visible.includes(active) ? undefined : origins.at(-1)
    const from = caller ? byId(caller.id) : active
    const slide = from && following(from, 1)
    if (caller) origins.pop()
    if (slide) show(slide, 0)
    else if (caller && from) show(from, caller.step)
    if (caller) historyChanged()
  }
  function prev() {
    if (!active) return
    if (step > 0) return show(active, step - 1)
    const slide = following(active, -1)
    if (slide) show(slide, 'end')
  }
  function setMode(value) {
    mode = value
    root.dataset.mode = value
    if (active) show(active, step)
  }

  window.deck = {
    get count() { return visible.length },
    get current() { return { id: active?.dataset.id, index: visible.indexOf(active), step, steps: active ? stepsOf(active) : 0 } },
    get route() { return route },
    get routes() { return cuts.map(cut => ({ ...cut })) },
    get backTarget() { return origins.at(-1)?.id },
    get jumpHistory() { return origins.map(entry => ({ ...entry })) },
    goto, jump, back, restorePosition, setRoute, next, prev, setMode, refresh: scan
  }
  document.addEventListener('click', event => {
    if (mode !== 'present' || event.defaultPrevented || event.button !== 0) return
    const link = event.target.closest?.('a[href]')
    if (!link) return next()
    if (!active?.contains(link)) return
    const href = link.getAttribute('href')
    const target = /^#([a-z][a-z0-9-]*)(?:\/(\d+))?$/.exec(href)
    if (link.hasAttribute('data-route')) setRoute(link.getAttribute('data-route'))
    else if (href === '#@back') back()
    else if (target && byId(target[1])) jump(target[1], Number(target[2] || 0))
    else return
    event.preventDefault()
  })
  document.addEventListener('keydown', event => {
    if (mode !== 'present') return
    if (['ArrowRight', 'ArrowDown', ' ', 'PageDown'].includes(event.key)) next()
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) prev()
    else if (event.key === 'Backspace') back()
  })
  scan()
  const [id, start] = decodeURIComponent(location.hash.slice(1)).split('/')
  const first = byId(id)
  if (first && (mode === 'edit' || visible.includes(first))) show(first, Number(start) || 0)
  else if (visible[0] ?? slides[0]) show(visible[0] ?? slides[0], 0)
}

const style = 'html,body{margin:0;height:100%;background:#111}main.deck{position:relative;width:960px;height:540px;' +
  'transform-origin:0 0;background:#fff;font:28px sans-serif}section.slide{display:none;position:absolute;inset:0;padding:40px}' +
  'section.slide[data-active]{display:block}[data-s]:not(.is-on){visibility:hidden}' +
  '@media print{@page{size:960px 540px;margin:0}main.deck{transform:none!important}}' +
  'html[data-mode=print] section.slide:not([data-hidden],[data-off-route]){display:block;position:relative;break-after:page}' +
  'html[data-mode=print] [data-s]{visibility:visible}'
const fit = 'const main=document.querySelector("main.deck");const fit=()=>{if(document.documentElement.dataset.mode!=="print")' +
  'main.style.transform="scale("+Math.min(innerWidth/960,innerHeight/540)+")"};addEventListener("resize",fit);fit()'
const escape = text => text.replace(/</g, '\\u003c')

/** Assemble the page. A single-file export opens on its chosen cut through data-route on the stage. */
async function assemble(files, mode, source, base, route) {
  const cuts = escape(JSON.stringify(await readCuts(files)))
  return '<!doctype html><html data-mode="' + mode + '"><head><meta charset="utf-8"><title>Lighthouse talk</title>' +
    (base ? '<base href="' + base + '">' : '') + '<style>' + style + '</style></head><body>' +
    '<main class="deck" data-width="960" data-height="540"' + (route ? ' data-route="' + route + '"' : '') + '>' + source +
    '</main><script type="application/json" id="cuts">' + cuts + '</script><script>(' + player + ')();' + fit + '</script></body></html>'
}
const readCuts = async files => await files.exists('cuts.json') ? JSON.parse(await files.read('cuts.json')) : []

export default {
  id: 'routes-test', name: 'Routes test', priority: 10,
  async detect(files) { return files.exists('talk.html') },
  async open(files) {
    return {
      title: 'Lighthouse talk', size: { width: 960, height: 540 },
      slides: { read: () => files.read('talk.html'), write: source => files.write('talk.html', source), watch: ['talk.html', 'cuts.json'] },
      routes: { read: () => readCuts(files), write: routes => files.write('cuts.json', JSON.stringify(routes, null, 2) + '\n') },
      async copyFiles() { return (await files.exists('cuts.json')) ? ['talk.html', 'cuts.json'] : ['talk.html'] },
      page: (mode, ctx) => assemble(files, mode, ctx.source, ctx.baseUrl),
      exportHtml: async ({ route }) => assemble(files, 'present', await files.read('talk.html'), '', route),
      capabilities: { preview: 'reload', move: 'translate', steps: 'attributes' }
    }
  }
}
