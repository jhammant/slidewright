// A small interactive block: count the posts as the group passes them.
// It works only inside its own element and builds its controls from text, never from HTML strings.
deck.block('tide-count', (element, api) => {
  const total = 6
  const output = element.querySelector('output')
  const button = document.createElement('button')
  button.type = 'button'
  let passed = 0

  function show(value) {
    passed = Math.max(0, Math.min(total, Number(value) || 0))
    output.textContent = String(passed)
    button.textContent = passed < total ? 'Pass the next post' : 'Start again'
  }

  button.addEventListener('click', () => {
    show(passed < total ? passed + 1 : 0)
    api.setState({ passed })
  })
  api.onState(state => show(state && state.passed))
  show(api.state && api.state.passed)
  element.append(button)
})
