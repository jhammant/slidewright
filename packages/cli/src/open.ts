import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

type Launcher = (program: string, args: string[]) => Promise<unknown>
/** Where a built app is installed. A named path wins over the app name, which macOS may resolve to a stray build folder. */
export const installedApps = () => [join(homedir(), 'Applications/Slidewright.app'), '/Applications/Slidewright.app']

export async function openDeck(args: string[], cwd = process.cwd(), launch: Launcher = promisify(execFile), platform: string = process.platform,
  installed: string[] = installedApps()) {
  if (args.length > 1) throw new Error('Usage: slidewright open [folder]')
  const folder = resolve(cwd, args[0] ?? '.')
  for (const file of ['deck.json', 'slides.html']) {
    if (!(await stat(join(folder, file)).catch(() => null))?.isFile()) throw new Error('Choose a Slidewright deck folder containing deck.json and slides.html: ' + folder)
  }
  const url = new URL('slidewright://open')
  url.searchParams.set('path', folder)
  try {
    if (platform === 'darwin') {
      // The document argument also reaches an already running app through open-file.
      let app = 'Slidewright'
      for (const path of installed) if ((await stat(path).catch(() => null))?.isDirectory()) { app = path; break }
      try { await launch('/usr/bin/open', ['-a', app, folder, '--args', folder]); return }
      catch { await launch('/usr/bin/open', [url.href]); return }
    }
    if (platform === 'win32') await launch('rundll32.exe', ['url.dll,FileProtocolHandler', url.href])
    else await launch('xdg-open', [url.href])
  } catch { throw new Error('Could not open Slidewright. On a Mac, run pnpm --filter @slidewright/desktop package and pnpm --filter @slidewright/desktop install:local. For development, run pnpm --filter @slidewright/desktop dev, then choose Open Deck.') }
}
