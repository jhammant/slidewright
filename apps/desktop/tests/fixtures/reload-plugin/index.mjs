// Test dialect for an absolute-positioned deck with external plain-text notes.
export default {
  id: 'reload-test', name: 'Reload test', priority: 10,
  async detect(files) { return files.exists('content.html') },
  async open(files) {
    const read = () => files.read('content.html')
    const write = source => files.write('content.html', source)
    return {
      title: 'Reload example', size: { width: 960, height: 540 },
      slides: { read, write, watch: ['content.html', 'notes.txt'] },
      async page(mode, ctx) {
        return '<html data-mode="' + mode + '"><head><link rel="stylesheet" href="' + ctx.runtimeUrl + 'runtime.css"></head><body>' +
          '<main class="deck" data-width="960" data-height="540">' + ctx.source + '</main><script src="' + ctx.runtimeUrl + 'runtime.js"></script></body></html>'
      },
      previewHtml: html => html.replaceAll('example-image:', 'pictures/'),
      notes: { format: 'text', location: 'notes.txt', read: () => files.read('notes.txt'),
        write: (_id, value) => files.write('notes.txt', value) },
      async stepInfo(id) { return { count: id === 'two' ? 2 : 0, editable: id !== 'two' } },
      capabilities: { preview: 'reload', move: 'left-top', steps: 'readonly', stepsValidFrom: 0,
        runtimeNodes: ['.runtime-counter'], contentRoot: '.content' }
    }
  }
}
