import { realpath } from 'node:fs/promises'
import { formatImportReport, importDeckFile } from 'slidewright/decks'
import { basename, extname, join } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { importPdfFile } from './pdf'
import { createFolder } from './create'

export function deckCommands(window: () => BrowserWindow, recent: () => string[], resources: string,
  open: (path: string) => Promise<void>, defaultFolder: () => string, pdfPreload: string,
  progress: (message: string | null) => void) {
  let importing: AbortController | undefined
  async function create(sample: boolean) {
    const result = await dialog.showSaveDialog(window(), { title: sample ? 'Save a copy of the sample deck' : 'Create deck folder',
      defaultPath: join(defaultFolder(), sample ? 'Slidewright Tour' : 'Untitled deck'), buttonLabel: 'Create Deck' })
    if (result.canceled || !result.filePath) return
    await createFolder(result.filePath, resources, sample)
    await open(result.filePath)
  }
  return {
    open: async (path?: string) => {
      if (path !== undefined) {
        if (!recent().includes(path)) throw new Error('Choose a deck from Open Recent')
        await open(path)
        return
      }
      const result = await dialog.showOpenDialog(window(), { title: 'Open deck folder or deck HTML', properties: ['openDirectory', 'openFile'], filters: [{ name: 'HTML deck', extensions: ['html', 'htm'] }] })
      if (!result.canceled && result.filePaths[0]) await open(result.filePaths[0])
    },
    async cancelImport() { importing?.abort() },
    async importDeck(file?: string) {
      if (!file) {
        const input = await dialog.showOpenDialog(window(), { title: 'Import a deck', properties: ['openFile'],
          filters: [{ name: 'Markdown, PowerPoint or PDF', extensions: ['md', 'markdown', 'pptx', 'pdf'] }] })
        file = input.filePaths[0]
        if (input.canceled || !file) return null
      }
      const destination = await dialog.showSaveDialog(window(), { title: 'Create imported deck folder',
        defaultPath: join(defaultFolder(), basename(file, extname(file))), buttonLabel: 'Import Deck' })
      if (destination.canceled || !destination.filePath) return null
      const pdf = extname(file).toLowerCase() === '.pdf'
      let issues
      if (pdf) {
        const controller = new AbortController()
        importing = controller
        const owner = window()
        const cancel = () => controller.abort()
        owner.once('closed', cancel)
        progress('Opening PDF…')
        try {
          issues = await importPdfFile(file, destination.filePath, owner, resources, pdfPreload, progress, controller.signal)
        } catch (error) {
          if (controller.signal.aborted) return null
          throw error
        } finally {
          owner.removeListener('closed', cancel)
          importing = undefined
          progress(null)
        }
      } else issues = await importDeckFile(file, destination.filePath)
      await open(destination.filePath)
      return { folder: await realpath(destination.filePath), pdf, issues: formatImportReport(issues) }
    },
    sample: () => create(true),
    newDeck: () => create(false)
  }
}
