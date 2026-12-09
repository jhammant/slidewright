/** A stalled renderer, provider or filesystem must not hold Electron's quit event indefinitely. */
export class CloseTimeout extends Error {}

export async function closeStep(label: string, work: Promise<unknown>, milliseconds: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new CloseTimeout('Timed out ' + label)), milliseconds)
    })])
  } finally { clearTimeout(timer) }
}

interface QuitDocument {
  readonly folder?: string
  close(): Promise<boolean>
  focus(): void
}

export async function quitDocuments(options: {
  opening: Promise<void>
  documents(): QuitDocument[]
  flushDrafts(): Promise<void>
  recents(): Promise<void>
  saveFolders(folders: string[]): Promise<void>
  warn(error: unknown): void
  exit(): void
}) {
  await closeStep('opening the deck', options.opening, 3000).catch(options.warn)
  await closeStep('saving editor drafts', options.flushDrafts(), 5000)
  const documents = options.documents()
  const folders = documents.flatMap(doc => doc.folder ? [doc.folder] : [])
  for (const doc of documents) {
    if (!await doc.close()) { doc.focus(); return }
  }
  // At this point all documents are saved and closed. Metadata is best effort.
  await Promise.all([
    closeStep('saving recent decks', options.recents(), 1500).catch(options.warn),
    closeStep('saving open decks', options.saveFolders(folders), 1500).catch(options.warn)
  ])
  options.exit()
}
