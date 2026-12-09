import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { defaultOptions } from '../src/shared/export'
import { overflowWarnings, pagePlan, pngName, savedOptions, selectPages, verifyPdf } from '../src/main/features/export/plan'
import { writePngs } from '../src/main/features/export/png'

vi.mock('electron', () => ({ BrowserWindow: vi.fn() }))

const slides = [{ id: 'one', hidden: false, stepCount: 2 }, { id: 'spare', hidden: true, stepCount: 1 },
  { id: 'two', hidden: false, stepCount: 0 }]

it('loads sharing defaults and restores valid partial preferences', () => {
  expect(savedOptions(null)).toEqual(defaultOptions)
  expect(savedOptions({ format: 'png', scale: 2 })).toEqual({ ...defaultOptions, format: 'png', scale: 2 })
  expect(savedOptions({ stripNotes: 'off' })).toEqual(defaultOptions)
  expect(pagePlan(slides, defaultOptions)).toEqual([
    { id: 'one', step: null, notes: false }, { id: 'two', step: null, notes: false }
  ])
})

it('expands states zero through the last cue, followed by one notes page per slide', () => {
  const options = { ...defaultOptions, builds: true, notesPages: true, includeHidden: true }
  const pages = pagePlan(slides, options)
  expect(pages.map(p => [p.id, p.notes ? 'notes' : p.step])).toEqual([
    ['one', 0], ['one', 1], ['one', 2], ['one', 'notes'], ['spare', 0], ['spare', 1], ['spare', 'notes'],
    ['two', 0], ['two', 'notes']
  ])
  expect(selectPages(pages, '6, 2-4, 3')).toEqual({ pageRanges: '2-4,6', selected: [pages[1], pages[2], pages[3], pages[5]] })
  expect(pagePlan(slides, { ...options, format: 'png', pageRange: '300' })).toEqual(pagePlan(slides, defaultOptions))
})

it.each(['0', '2-1', '3', '1,', '1.5', 'one'])('rejects invalid page range %s', pageRange => {
  expect(() => selectPages(pagePlan(slides, defaultOptions), pageRange)).toThrow('range between 1 and 2')
})

it('shapes overflow into one warning per affected slide in deck order', () => {
  const warnings = overflowWarnings(['two', 'one', 'two'], [{ id: 'one', title: 'Intro' }, { id: 'two', title: 'Closing' }])
  expect(warnings).toEqual(['Content extends beyond the slide: Intro [one]', 'Content extends beyond the slide: Closing [two]'])
})

it('names images with sortable numbers and valid slide IDs', () => {
  expect(pngName(0, 9, 'intro')).toBe('01-intro.png')
  expect(pngName(98, 100, 'field-note')).toBe('099-field-note.png')
  expect(() => pngName(0, 1, '../out')).toThrow('Invalid slide ID')
})

it('rejects a PDF with the wrong page count before publishing', () => {
  const pdf = Buffer.from('%PDF-1.4\n<</Type /Pages /Count 1>>\n<</Type /Page>>')
  expect(() => verifyPdf(pdf, 1)).not.toThrow()
  expect(() => verifyPdf(pdf, 2)).toThrow('Expected 2 pages, found 1')
})

it('leaves previous PNGs in place on capture failure and restores replacements after a publish failure', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sw-images-'))
  const names = ['01-intro.png', '02-end.png']
  try {
    await writeFile(join(folder, names[0]!), 'before')
    await expect(writePngs(folder, names, [names[0]!], async i => {
      if (i === 1) throw new Error('Capture failed')
      return Buffer.from('captured')
    })).rejects.toThrow('Capture failed')
    expect(await readdir(folder)).toEqual([names[0]])
    await writeFile(join(folder, names[1]!), 'keep')
    await expect(writePngs(folder, names, [names[0]!], async () => Buffer.from('after'))).rejects.toThrow('Review')
    expect(await readFile(join(folder, names[0]!), 'utf8')).toBe('before')
    expect(await readFile(join(folder, names[1]!), 'utf8')).toBe('keep')
  } finally { await rm(folder, { recursive: true, force: true }) }
})

it('passes design inches, backgrounds, zero margins and final page ranges to the PDF printer', async () => {
  const { printPdf } = await import('../src/main/features/export/render')
  const size = { width: 1440, height: 960 }
  const pdf = Buffer.from('%PDF-1.4\n<</Type /Page>>')
  const printToPDF = vi.fn().mockResolvedValue(pdf)

  const result = await printPdf({ printToPDF } as unknown as WebContents, size, 1, '2')

  expect(result).toBe(pdf)
  expect(printToPDF).toHaveBeenCalledWith({ pageSize: { width: 15, height: 10 }, pageRanges: '2',
    printBackground: true, margins: { top: 0, right: 0, bottom: 0, left: 0 }, preferCSSPageSize: true })
})

it('exports each visible PowerPoint build and keeps speaker notes in the file by default', () => {
  const options = savedOptions({ format: 'pptx', builds: true, notesPages: true, includeHidden: true })

  const pages = pagePlan(slides, options)

  expect(options.speakerNotes).toBe(true)
  expect(pages.map(p => [p.id, p.step, p.notes])).toEqual([
    ['one', 0, false], ['one', 1, false], ['one', 2, false], ['two', 0, false]
  ])
})
