import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { z } from 'zod'
import { nodeFiles } from '@slidewright/core/node'
import { atomicWrite, confined, missing } from '../../files'

const pathField = z.string().min(1)
const editorInput = z.discriminatedUnion('command', [
  z.object({ command: z.literal('view'), path: pathField, view_range: z.tuple([z.int().positive(), z.int()]).optional() }),
  z.object({ command: z.literal('str_replace'), path: pathField, old_str: z.string().min(1), new_str: z.string() }),
  z.object({ command: z.literal('create'), path: pathField, file_text: z.string() }),
  z.object({ command: z.literal('insert'), path: pathField, insert_line: z.int().nonnegative(), insert_text: z.string() })
])
const listInput = z.strictObject({ path: pathField.optional() })
function local(root: string, path: string) {
  const decoded = path.replace(/%2e/gi, '.').replace(/%2f|%5c/gi, '/')
  if ((decoded !== path && isAbsolute(decoded)) || decoded.split(/[\\/]/).includes('..')) throw new Error('Path outside working copy')
  const rel = isAbsolute(path) ? relative(root, path) : path.replace(/^\.\//, '')
  if (rel.split('/').some(p => p !== '.' && p.startsWith('.'))) throw new Error('Path outside working copy')
  return rel
}

export async function executeTool(root: string, name: string, input: unknown) {
  const list = async (path: string) => {
    await confined(root, path)
    return (await nodeFiles(root).list(path)).filter(p => !p.split('/').some(s => s.startsWith('.'))).join('\n')
  }
  if (name === 'list_files') {
    const parsed = listInput.safeParse(input)
    if (!parsed.success) throw new Error('list_files expects an optional directory path.')
    return list(local(root, parsed.data.path ?? '.'))
  }
  if (name !== 'str_replace_based_edit_tool') throw new Error('Unknown tool')
  const parsed = editorInput.safeParse(input)
  if (!parsed.success) throw new Error('Invalid text editor command or arguments.')
  const cmd = parsed.data, path = local(root, cmd.path)
  const target = await confined(root, path)
  if (cmd.command === 'create') {
    const previous = await readFile(target).catch(error => { if (!missing(error)) throw error; return undefined })
    if (previous) await atomicWrite(root, '.editor-backups/' + randomUUID() + '/' + path, previous)
    await atomicWrite(root, path, cmd.file_text)
    return 'Created ' + path
  }
  if (cmd.command === 'view' && (await stat(target)).isDirectory()) return list(path)
  const source = await readFile(target, 'utf8')
  if (cmd.command === 'str_replace') {
    const first = source.indexOf(cmd.old_str)
    if (first < 0) throw new Error('No matching text.')
    if (source.indexOf(cmd.old_str, first + 1) !== -1) throw new Error('Multiple matches. Include surrounding text.')
    await atomicWrite(root, path, source.slice(0, first) + cmd.new_str + source.slice(first + cmd.old_str.length))
  } else {
    const lines = source.split(/\r?\n/)
    if (cmd.command === 'view') {
      const [start, last] = cmd.view_range ?? [1, -1]
      const end = last === -1 ? lines.length : last
      if (end < start || start > lines.length) throw new Error('Invalid line range.')
      return lines.slice(start - 1, end).map((line, i) => (start + i) + '\t' + line).join('\n')
    }
    if (cmd.insert_line > lines.length) throw new Error('Insertion line outside file.')
    const eol = source.includes('\r\n') ? '\r\n' : '\n'
    // Splice at the actual line boundary to retain even mixed original line endings.
    const endings = [...source.matchAll(/\n/g)]
    const offset = cmd.insert_line === 0 ? 0 : (endings[cmd.insert_line - 1]?.index ?? source.length - 1) + 1
    const prefix = offset > 0 && source[offset - 1] !== '\n' ? eol : ''
    await atomicWrite(root, path, source.slice(0, offset) + prefix + cmd.insert_text + (offset < source.length || source.endsWith('\n') ? eol : '') + source.slice(offset))
  }
  return 'Edited ' + path
}
