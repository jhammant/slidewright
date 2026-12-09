(() => {
  const crossing = document.querySelector('.slide[data-id="landmarks"]')
  if (!crossing) return

  function traceRoute() {
    crossing.classList.toggle('crossing-traced', Number(crossing.dataset.step) >= 3)
  }

  crossing.addEventListener('deck:step', traceRoute)
  traceRoute()
})()
