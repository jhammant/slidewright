import { clipboard, ClipboardItem } from 'electron'
import { z } from 'zod'
import type { ElementRef } from '@slidewright/core'
import type { DeckSession } from './session'

// A native clipboard format keeps selected markup and media together in one clipboard item.
const type = 'electron application/osclipboard;format="org.slidewright.slides"'
const payload = z.object({
  version: z.literal(1), kind: z.enum(['slides', 'elements']).default('slides'), source: z.string(), html: z.array(z.string()),
  assets: z.array(z.tuple([z.string(), z.base64()]))
})

// A slow image read in one document must not overwrite a newer copy from another.
let writes = Promise.resolve()
export const hasDeckContent = async () => { await writes; return clipboard.has(type) }

export function copyToClipboard(session: DeckSession, ids: string[], elements?: ElementRef[]) {
  const hasSelection = !!(elements ?? ids).length
  const snapshot = hasSelection ? session.copy(ids, elements) : undefined
  const write = Promise.allSettled([writes, snapshot] as const).then(async ([, selection]) => {
    if (selection.status === 'rejected') throw selection.reason
    const copy = selection.value
    if (!copy) { await clipboard.clear(); return }
    const assets = [...copy.assets].map(([path, bytes]) => [path, bytes.toString('base64')])
    const kind = elements ? 'elements' : 'slides'
    await clipboard.write([new ClipboardItem({
      [type]: JSON.stringify({ version: 1, kind, source: session.id, html: copy.html, assets }),
      'text/html': copy.html.join('\n')
    })])
  })
  writes = write.catch(() => {})
  return write.then(() => hasSelection)
}

export async function readContent() {
  await writes
  for (const item of await clipboard.read()) {
    if (!item.types.includes(type)) continue
    const blob = await item.getType(type)
    const value = payload.parse(JSON.parse(await blob.text()))
    return { kind: value.kind, source: value.source, html: value.html,
      assets: new Map(value.assets.map(([path, bytes]) => [path, Buffer.from(bytes, 'base64')])) }
  }
}
