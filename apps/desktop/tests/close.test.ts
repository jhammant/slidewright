import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shareUiStorage } from '../src/main/ui-storage'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { CloseTimeout, closeStep, quitDocuments } from '../src/main/close'
import { withPrintWindow } from '../src/main/features/export/render'
import { savedOptions } from '../src/main/features/export/plan'
import type { BrowserWindow } from 'electron'

const printWindows: PrintWindow[] = []
class PrintWindow extends EventEmitter {
  destroyed = false
  webContents = {
    debugger: { attach: vi.fn(), sendCommand: vi.fn() },
    executeJavaScript: async () => []
  }
  constructor() { super(); printWindows.push(this) }
  async loadURL() {}
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true; this.emit('closed') }
}
const ipc = new EventEmitter()
vi.mock('electron', () => ({ get ipcMain() { return ipc }, get BrowserWindow() { return PrintWindow } }))

it('releases a stalled Chromium capture when quit destroys the print window', async () => {
  let signalStart!: () => void
  const started = new Promise<void>(resolve => { signalStart = resolve })
  const pending = withPrintWindow({} as BrowserWindow, 'deck', { width: 640, height: 360 }, [], savedOptions({}),
    async (_wc, _overflow, untilClosed) => {
      signalStart()
      return untilClosed(new Promise<void>(() => {}))
    })
  await started

  printWindows[0]!.destroy()

  await expect(pending).rejects.toThrow('The print window closed')
})

it('bounds a stuck close step and propagates save errors from completed steps', async () => {
  vi.useFakeTimers()
  try {
    const stalled = closeStep('saving the deck', new Promise<void>(() => {}), 5000)
    const rejected = expect(stalled).rejects.toBeInstanceOf(CloseTimeout)

    await vi.advanceTimersByTimeAsync(5000)

    await rejected
    await expect(closeStep('saving the deck', Promise.reject(new Error('Disk full')), 5000)).rejects.toThrow('Disk full')
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

function quitOptions() {
  const doc = { folder: '/deck', close: vi.fn(async () => true), focus: vi.fn() }
  return { doc, options: { opening: Promise.resolve(), documents: () => [doc], flushDrafts: vi.fn(async () => {}),
    recents: vi.fn(async () => {}), saveFolders: vi.fn(async (_folders: string[]) => {}), warn: vi.fn(), exit: vi.fn() } }
}

it('bounds a stalled open and still respects the save checks on an open document', async () => {
  vi.useFakeTimers()
  try {
    const { doc, options } = quitOptions()
    options.opening = new Promise(() => {})
    doc.close.mockResolvedValue(false)

    const quit = quitDocuments(options)
    await vi.advanceTimersByTimeAsync(3000)
    await quit

    expect(options.warn).toHaveBeenCalledWith(expect.any(CloseTimeout))
    expect(options.flushDrafts).toHaveBeenCalledBefore(doc.close)
    expect(doc.focus).toHaveBeenCalledOnce()
    expect(options.exit).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('keeps every document open after a draft write fails and allows quit to be retried', async () => {
  const { doc, options } = quitOptions()
  options.flushDrafts.mockRejectedValueOnce(new Error('Disk full'))

  await expect(quitDocuments(options)).rejects.toThrow('Disk full')
  expect(doc.close).not.toHaveBeenCalled()
  await quitDocuments(options)

  expect(options.flushDrafts).toHaveBeenCalledTimes(2)
  expect(doc.close).toHaveBeenCalledOnce()
  expect(options.exit).toHaveBeenCalledOnce()
})

it('logs both metadata failures and exits once all documents have saved', async () => {
  const { doc, options } = quitOptions()
  options.recents.mockRejectedValue(new Error('recent.json'))
  options.saveFolders.mockRejectedValue(new Error('open-decks.json'))

  await quitDocuments(options)

  expect(doc.close).toHaveBeenCalledBefore(options.saveFolders)
  expect(options.saveFolders).toHaveBeenCalledWith(['/deck'])
  expect(options.warn.mock.calls.map(([error]) => error.message).sort()).toEqual(['open-decks.json', 'recent.json'])
  expect(options.exit).toHaveBeenCalledOnce()
})

it('retries a failed draft flush with the same contents without requiring another keystroke', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'sw-quit-drafts-'))
  const file = join(profile, 'editor-storage.json')
  const frame = { url: 'app://editor/index.html' }
  try {
    const flush = await shareUiStorage(profile, () => true, 'app://editor', vi.fn())
    ipc.emit('sw:saveUi', { senderFrame: frame, sender: { mainFrame: frame } }, 'slidewright:styles:deck', 'body {}')
    await mkdir(file)

    await expect(flush()).rejects.toThrow()
    await rm(file, { recursive: true })
    await flush()

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ 'slidewright:styles:deck': 'body {}' })
  } finally {
    ipc.removeAllListeners()
    await rm(profile, { recursive: true, force: true })
  }
})
