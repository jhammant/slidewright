// Test stand-in for the small public Reveal API used by the shim.
(() => {
  let indices = { h: 0, v: 0, f: -1 }
  const handlers = new Map()
  const sections = () => Array.from(document.querySelector('.reveal .slides').children).filter(el => el.matches('section'))
  window.Reveal = {
    initialize() { this.slide(0, 0, -1) },
    getIndices: () => indices, getTotalSlides: () => sections().length,
    sync() {}, configure() {}, isReady: () => true,
    on(event, handler) { handlers.set(event, [...handlers.get(event) ?? [], handler]) },
    slide(h, v = 0, f = -1) {
      indices = { h, v, f }
      sections().forEach((section, i) => section.classList.toggle('present', i === h))
      const section = sections()[h]
      if (!section) return
      const fragments = [...section.querySelectorAll('.fragment')]
      const ranks = [...new Set(fragments.map(el => el.dataset.fragmentIndex).filter(Boolean).map(Number))].sort((a,b) => a-b)
      let index = ranks.length
      for (const el of fragments) {
        const rank = el.dataset.fragmentIndex === undefined ? index++ : ranks.indexOf(Number(el.dataset.fragmentIndex))
        el.classList.toggle('visible', rank <= f)
      }
      for (const cb of handlers.get('slidechanged') ?? []) cb()
    }
  }
})()
