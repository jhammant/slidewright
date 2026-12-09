export type ExportFormat = 'pdf' | 'html' | 'png' | 'pptx'
export interface ExportOptions {
  route?: string
  format: ExportFormat
  includeHidden: boolean
  builds: boolean
  speakerNotes: boolean
  notesPages: boolean
  pageRange: string
  stripNotes: boolean
  present: boolean
  scale: 1 | 2
}
export const defaultOptions: ExportOptions = {
  format: 'pdf', includeHidden: false, builds: false, notesPages: false, pageRange: '',
  speakerNotes: true, stripNotes: true, present: true, scale: 1
}
export type ExportResult =
  | { status: 'review'; errors: string[]; warnings: string[] }
  | { status: 'done'; destination: string; message?: string }
