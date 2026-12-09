(async () => {
  await window.deckReady
  const button = document.createElement('button')
  button.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:2147483647;min-height:44px;padding:0 1em;border-radius:8px;font:16px system-ui;color:#182421;background:#fff;border:1px solid #71817b;cursor:pointer'
  button.textContent = 'Stop following'
  document.body.append(button)
  // Edit mode leaves navigation to the host, including when a deck normally loops.
  window.deck.setMode('edit')
  const slides = document.querySelector('main.deck,[data-deck-stage]')
  if (slides) slides.inert = true
  let following = true, position
  function sync() {
    if (!following || !position) return
    window.deck.setRoute?.(position.route ?? '')
    if (position.slideId) window.deck.goto(position.slideId, position.step)
  }
  button.onclick = () => {
    following = !following
    button.textContent = following ? 'Stop following' : 'Follow presenter'
    sync()
  }
  const stream = new EventSource(location.pathname + '/events')
  stream.onmessage = event => { position = JSON.parse(event.data); sync() }
  stream.addEventListener('reload', () => location.reload())
  stream.onerror = () => { button.textContent = 'Disconnected' }
  stream.onopen = () => { button.textContent = following ? 'Stop following' : 'Follow presenter' }
  stream.addEventListener('off', () => { stream.close(); button.disabled = true; button.textContent = 'Sharing ended' })
})()
