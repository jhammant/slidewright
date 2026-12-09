// The only custom behaviour in this deck: fill the bar on the "steps" slide as its
// steps advance. Listen on document, because an editor may replace a slide's element.
(() => {
  function update(slide) {
    if (slide.dataset.id !== 'steps') return
    const steps = slide.querySelectorAll('[data-s]').length ? 3 : 0
    const step = Number(slide.dataset.step) || 0
    slide.style.setProperty('--progress', steps ? String(Math.min(step / steps, 1)) : '0')
  }

  document.addEventListener('deck:step', (event) => update(event.target))
  document.addEventListener('deck:slide', (event) => update(event.target))
})()
