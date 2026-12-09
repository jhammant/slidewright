// Runs inside the deck origin, after the author's Reveal.initialize call.
(() => {
  const initialMode = document.currentScript.dataset.mode
  // Deferred runtime scripts finish before load. Keep the editor handshake behind Reveal's own ready event.
  const loaded = window.Reveal ? Promise.resolve() : new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  window.deckReady = loaded.then(() => install(initialMode))

  function install(initialMode) {
    const root = document.querySelector('.reveal .slides')
    const reveal = window.Reveal
    if (!root || !reveal) throw new Error('The page must expose its initialized Reveal runtime as window.Reveal.')
    root.classList.add('deck')
    root.setAttribute('data-deck-stage', '')
    const config = reveal.getConfig?.() ?? {}
    const navigation = { keyboard: config.keyboard ?? true, touch: config.touch ?? true, controls: config.controls ?? true,
      autoSlide: config.autoSlide ?? 0, mouseWheel: config.mouseWheel ?? false,
      transition: config.transition ?? 'slide', backgroundTransition: config.backgroundTransition ?? 'fade' }
    // Editing, thumbnails and print capture a slide the moment it is shown, so nothing may still be moving.
    const still = document.createElement('style')
    still.textContent = 'html:not([data-mode="present"]) .reveal, html:not([data-mode="present"]) .reveal * ' +
      '{ transition: none !important; animation-duration: 0s !important; animation-delay: 0s !important }'
    document.head.append(still)
    let mode = initialMode
    const groups = () => Array.from(root.children).filter(el => el.matches('section'))
    const slides = () => groups().filter(el => mode === 'edit' || !el.hasAttribute('data-hidden'))
    function positions(group) {
      const vertical = Array.from(group.children).filter(el => el.matches('section'))
      return (vertical.length ? vertical : [group]).flatMap((section, v) => {
        const fragments = Array.from(section.querySelectorAll('.fragment'))
        const indices = fragments.map(el => el.getAttribute('data-fragment-index'))
        const explicit = indices.filter(i => i !== null && /^\d+$/.test(i))
        const count = new Set(explicit.map(Number)).size + indices.length - explicit.length
        return Array.from({ length: count + 1 }, (_, i) => ({ v, f: i - 1 }))
      })
    }
    let last = {}
    function current() {
      const { h = 0, v = 0, f = -1 } = reveal.getIndices()
      const group = groups()[h]
      const states = group ? positions(group) : []
      return { id: group?.dataset.id ?? '', index: slides().indexOf(group), steps: Math.max(0, states.length - 1),
        step: Math.max(0, states.findIndex(pos => pos.v === v && pos.f === (f ?? -1))) }
    }
    function update() {
      const state = current()
      let folio = 0
      for (const slide of groups()) {
        if (!slide.hasAttribute('data-hidden')) slide.dataset.n = String(++folio)
        const active = slide.dataset.id === state.id
        slide.toggleAttribute('data-active', active)
        slide.dataset.step = active ? String(state.step) : '0'
        for (const cue of slide.querySelectorAll('.fragment')) cue.classList.toggle('is-on', cue.classList.contains('visible'))
        if (active) {
          const fire = (name, detail) => slide.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }))
          if (state.id !== last.id) fire('deck:slide', { id: state.id, index: state.index })
          if (state.id !== last.id || state.step !== last.step) fire('deck:step', { ...state, direction: Math.sign(state.step - (last.step ?? 0)) })
        }
      }
      last = state
    }
    function goto(target, step = 0) {
      const slide = typeof target === 'number' ? slides()[target] : slides().find(s => s.dataset.id === target)
      if (!slide) return
      const states = positions(slide)
      const pos = states[step === 'end' ? states.length - 1 : Math.min(states.length - 1, Math.max(0, step))]
      reveal.slide(groups().indexOf(slide), pos.v, pos.f)
      update()
    }
    function setMode(value) {
      mode = value
      document.documentElement.dataset.mode = value
      if (value === 'present') reveal.configure(navigation)
      else reveal.configure({ keyboard: false, touch: false, controls: false, autoSlide: 0, mouseWheel: false,
        transition: 'none', backgroundTransition: 'none' })

      update()
    }
    window.deck = {
      get count() { return groups().filter(s => !s.hasAttribute('data-hidden')).length },
      get current() { return current() },
      goto, next() { const s = current(); s.step < s.steps ? goto(s.id, s.step + 1) : goto(s.index + 1) },
      prev() { const s = current(); s.step ? goto(s.id, s.step - 1) : goto(s.index - 1, 'end') },
      setMode, refresh() { reveal.sync(); update() }
    }
    const interactive = 'a,button,input,select,textarea,video,audio,[contenteditable="true"],[role="button"]'
    document.addEventListener('click', event => {
      if (mode === 'present' && event.button === 0 && !event.defaultPrevented &&
          root.contains(event.target) && !event.target.closest(interactive)) window.deck.next()
    })
    // Reveal's horizontal arrow normally skips a vertical stack. Preserve the editor's linear step order.
    window.addEventListener('keydown', event => {
      if (mode !== 'present' || navigation.keyboard !== true || event.defaultPrevented || event.altKey ||
          event.ctrlKey || event.metaKey || event.target.closest?.(interactive)) return
      if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(event.key)) window.deck.next()
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) window.deck.prev()
      else if (event.key === 'Home') goto(0)
      else if (event.key === 'End') goto(slides().length - 1, 'end')
      else return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
    for (const event of ['slidechanged','fragmentshown','fragmenthidden']) reveal.on?.(event, update)
    function start() {
      setMode(mode)
      const [id, step] = location.hash.slice(1).split('/')
      if (id) goto(id, Number(step) || 0)
      else if (current().index < 0) goto(0)
    }
    return new Promise(resolve => {
      const ready = () => { start(); resolve() }
      if (reveal.isReady && !reveal.isReady()) reveal.on('ready', ready)
      else ready()
    })
  }
})()
