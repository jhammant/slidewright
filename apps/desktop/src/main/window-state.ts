import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { atomicWrite, missing } from './files'

const name = (dir: string) => 'windows/' + createHash('sha256').update(dir).digest('hex') + '.json'

async function read(profile: string, file: string): Promise<unknown> {
  try { return JSON.parse(await readFile(join(profile, file), 'utf8')) }
  catch (error) { if (!missing(error)) console.warn('Could not read ' + file) }
}

export async function saveWindow(win: BrowserWindow, profile: string, dir: string) {
  const bounds = JSON.stringify(win.getNormalBounds())
  await Promise.all([name(dir), 'windows/last.json'].map(file => atomicWrite(profile, file, bounds)))
}

function box(value: unknown): Rectangle | undefined {
  const rect = value as Rectangle | undefined
  if (rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) && rect.width >= 660 && rect.height >= 460) return rect
}

export async function restoreWindow(win: BrowserWindow, profile: string, dir: string, cascade?: Rectangle) {
  const saved = box(await read(profile, name(dir)))
  const size = saved ?? cascade ?? box(await read(profile, 'windows/last.json'))
  if (win.isDestroyed()) return
  const area = screen.getDisplayMatching(saved ?? cascade ?? win.getBounds()).workArea
  const width = Math.min(size?.width ?? 1320, area.width)
  const height = Math.min(size?.height ?? 830, area.height)
  const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(n)))
  win.setResizable(true)
  win.setMinimumSize(Math.min(660, area.width), Math.min(460, area.height))
  win.setBounds({ width, height,
    x: clamp(saved?.x ?? (cascade ? cascade.x + 24 : area.x + (area.width - width) / 2), area.x, area.x + area.width - width),
    y: clamp(saved?.y ?? (cascade ? cascade.y + 24 : area.y + (area.height - height) / 2), area.y, area.y + area.height - height) })
}

export async function startupFolders(profile: string, explicit: string[], reopen: boolean, testing: boolean) {
  if (explicit.length) return [...new Set(explicit)]
  if (!reopen || testing) return []
  const folders = await read(profile, 'open-decks.json')
  return Array.isArray(folders) ? [...new Set(folders.filter((p): p is string => typeof p === 'string' && isAbsolute(p)))] : []
}

export const saveOpenFolders = (profile: string, folders: string[]) =>
  atomicWrite(profile, 'open-decks.json', JSON.stringify(folders))
