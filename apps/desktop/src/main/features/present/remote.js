(() => {
  const el = id => document.getElementById(id)
  const buttons = ['prev', 'next', 'blank']
  let connected = false, pending = false, state, receivedAt, shownNotes
  function controls() {
    for (const id of buttons) el(id).disabled = !connected || pending || !state ||
      (id === 'prev' && state.index === 0 && state.step === 0) ||
      (id === 'next' && state.index + 1 === state.count && state.step === state.steps)
  }
  function timer() {
    if (!state) return
    const seconds = Math.floor((state.elapsedMs + (state.running ? performance.now() - receivedAt : 0)) / 1000)
    el('elapsed').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  }
  function renderNotes(value) {
    if (value === shownNotes) return
    shownNotes = value
    const notes = el('notes')
    notes.replaceChildren()
    let list
    for (const line of (value || 'No speaker notes').split('\n').filter(line => line.trim())) {
      const bullet = /^\s*[-*•] (.*)/.exec(line)
      if (bullet && !list) { list = document.createElement('ul'); notes.append(list) }
      if (!bullet) list = null
      const item = document.createElement(bullet ? 'li' : 'p')
      item.textContent = bullet ? bullet[1] : line
      const parent = list || notes
      parent.append(item)
    }
  }
  function render(event) {
    state = JSON.parse(event.data)
    receivedAt = performance.now()
    connected = true
    el('status').textContent = 'Connected'
    el('position').textContent = (state.index < 0 ? 'Off route' : 'Slide ' + (state.index + 1) + ' of ' + state.count) +
      (state.steps ? ' · Step ' + state.step + ' of ' + state.steps : '')
    el('title').textContent = state.title
    el('up-next').textContent = state.nextTitle ?? 'End of deck'
    el('blank').setAttribute('aria-pressed', String(state.blank))
    el('blank').textContent = state.blank ? 'Restore Screen' : 'Black Screen'
    renderNotes(state.notes)
    timer()
    controls()
  }
  function connect() {
    const stream = new EventSource(location.pathname + '/events')
    stream.onmessage = render
    stream.onerror = () => {
      connected = false
      el('status').textContent = 'Disconnected'
      controls()
      // EventSource retries a broken stream itself, but closes permanently on an HTTP error.
      if (stream.readyState === EventSource.CLOSED) setTimeout(connect, 3000)
    }
  }
  connect()
  for (const type of buttons) el(type).onclick = async () => {
    pending = true
    controls()
    try {
      const result = await fetch(location.pathname + '/command', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type }) })
      if (!result.ok) throw new Error()
    } catch { el('status').textContent = 'Command failed' }
    finally { pending = false; controls() }
  }
  async function stayAwake() {
    if (document.visibilityState === 'visible') {
      try { await navigator.wakeLock?.request('screen') } catch { /* Some browsers require HTTPS. */ }
    }
  }
  stayAwake()
  document.addEventListener('visibilitychange', stayAwake)
  setInterval(timer, 500)
})()
