// Claude Code PreToolUse hook. The work directory lives below the real deck, so
// cwd alone is insufficient to protect the original from absolute paths or links.
const fs = require('node:fs')
const path = require('node:path')
try {
  const root = fs.realpathSync(process.argv[2])
  const { tool_name: name, tool_input: input } = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (!['Read', 'Edit', 'Write', 'Glob', 'Grep'].includes(name)) throw Error()
  const file = input.file_path ?? input.path ?? '.'
  if (file.includes('\0') || file.split(/[\\/]/).includes('..')) throw Error()
  if (name === 'Glob' && (path.isAbsolute(input.pattern) || input.pattern.split('/').includes('..'))) throw Error()
  const target = path.resolve(root, file)
  const relative = path.relative(root, target)
  if (path.isAbsolute(relative) || relative.split(path.sep).some(p => p.startsWith('.'))) throw Error()
  const parts = relative.split(path.sep)
  if (['Write', 'Edit'].includes(name) && (parts[0] === 'sources' ||
      (parts[0] === 'shots' && relative !== path.join('shots', 'REQUEST')))) throw Error()
  let current = root
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error()
  }
} catch {
  process.stderr.write('Use a path inside the deck working copy.')
  process.exitCode = 2
}
