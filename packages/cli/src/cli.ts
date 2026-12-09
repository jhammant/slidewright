import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { DeckDoc, onRoute, lintDeck, parseManifest, type LintIssue } from '@slidewright/core'
import { nodeFiles } from '@slidewright/core/node'
import { createStarter, formatImportReport, importDeckFile, shareHtml, writeExportFile } from './decks'

import { openDeck } from './open'

const usage = [
  'slidewright open [folder]',
  'slidewright lint <deck> [--json]',
  'slidewright build <deck> --out file.html [--keep-notes]',
  'slidewright import <file.md|file.pptx> --out <folder> [--title "..."]',
  'slidewright export <deck> --out file.html [--route id] [--keep-notes]',
  'slidewright info <deck> [--route id]',
  'slidewright new <folder> --title "..."'
].join('\n')

function describe(issue: LintIssue) {
  return `${issue.file}:${issue.line ?? 1}${issue.slide ? ' [' + issue.slide + ']' : ''} ${issue.severity} ${issue.message}`
}

export async function run([command, ...args]: string[]) {
  if (!command || command === '--help' || command === '-h') {
    console.log(usage)
    return command ? 0 : 1
  }
  if (command === 'open') { await openDeck(args); return 0 }
  const definitions: Record<string, ParseArgsOptionsConfig> = {
    lint: { json: { type: 'boolean' } },
    build: { route: { type: 'string' }, out: { type: 'string' }, 'keep-notes': { type: 'boolean' } },
    import: { out: { type: 'string' }, title: { type: 'string' } },
    info: { route: { type: 'string' } },
    new: { title: { type: 'string' } }
  }
  definitions.export = definitions.build!
  if (!Object.hasOwn(definitions, command)) throw new Error(usage)
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: definitions[command]! })
  const [dir] = positionals
  if (!dir || positionals.length !== 1) throw new Error(usage)
  const files = nodeFiles(dir)

  const route = typeof values.route === 'string' ? values.route : undefined
  if (route !== undefined && !parseManifest(await files.read('deck.json')).routes?.some(r => r.id === route)) {
    throw new Error('Unknown route ' + route)
  }

  switch (command) {
    case 'import': {
      if (/\.pdf$/i.test(dir)) throw new Error('PDF import needs the Slidewright app (File > Import…).')
      if (typeof values.out !== 'string' || !values.out.trim()) throw new Error(usage)
      const report = await importDeckFile(dir, values.out, typeof values.title === 'string' ? values.title : undefined)
      console.log('Imported deck into ' + values.out)
      for (const line of formatImportReport(report)) console.log(line)
      return 0
    }
    case 'lint': {
      const issues = await lintDeck(files)
      console.log(values.json ? JSON.stringify(issues) : issues.map(describe).join('\n') || 'No issues found.')
      return issues.some(issue => issue.severity === 'error') ? 1 : 0
    }
    case 'info': {
      const manifest = parseManifest(await files.read('deck.json'))
      const all = DeckDoc.parse(await files.read('slides.html')).slides()
      const slides = route ? all.filter(slide => onRoute(slide, route)) : all
      const hidden = all.filter(slide => slide.hidden)
      console.log([manifest.title, 'Slides: ' + slides.length, 'Steps: ' + slides.reduce((n, s) => n + s.stepCount, 0),
        'Hidden slides: ' + hidden.length + (hidden.length ? ' (' + hidden.map(s => s.id).join(', ') + ')' : ''),
        ...(route ? ['Left out of this route: ' + (all.length - hidden.length - slides.length)] : [])].join('\n'))
      return 0
    }
    case 'new':
      if (typeof values.title !== 'string') throw new Error(usage)
      await createStarter(dir, values.title)
      console.log('Created ' + dir)
      return 0
    default: {
      if (typeof values.out !== 'string' || !values.out.trim()) throw new Error(usage)
      const issues = await lintDeck(files)
      issues.forEach(issue => console.error(describe(issue)))
      if (issues.some(issue => issue.severity === 'error')) return 1
      if (command === 'export' && !/\.html?$/i.test(values.out)) {
        throw new Error('Use an .html output path for CLI export. Choose PDF, PNG or PowerPoint in the desktop export sheet.')
      }
      const html = await shareHtml(files, !values['keep-notes'], true, route)
      const target = await writeExportFile(dir, values.out, html)
      console.log('Wrote ' + target + '\nFor PDF, open the deck in Slidewright and choose File → Export… → PDF…')
      return 0
    }
  }
}
