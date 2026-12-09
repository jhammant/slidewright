import { isAbsolute, resolve } from 'node:path'

export function folderFromUrl(raw: string) {
  try {
    const u = new URL(raw)
    const path = u.searchParams.get('path')
    if (u.protocol === 'slidewright:' && u.host === 'open' && !u.username && !u.password &&
      !u.pathname && path && isAbsolute(path) && !path.includes('\0')) return path
  } catch { /* Ignore unrelated launch URLs. */ }
}
export function pathsFromArgs(args: string[], cwd: string, devApp?: string) {
  const paths: string[] = []
  let positional = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!positional && arg === '--') { positional = true; continue }
    if (!positional && ['-r', '--require', '--user-data-dir', '--remote-debugging-port', '--inspect-port'].includes(arg)) { i++; continue }
    if (!arg || (!positional && arg.startsWith('-')) || arg.includes('\0')) continue
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(arg)) {
      const path = folderFromUrl(arg)
      if (path) paths.push(path)
      continue
    }
    const folder = resolve(cwd, arg)
    if (devApp && folder === devApp) { devApp = undefined; continue }
    paths.push(folder)
  }
  return paths
}

/** Environment and argv refer to the working directory of the process that launched us. */
export function launchPaths(environmentPath: unknown, args: string[], cwd: string, devApp?: string) {
  if (typeof environmentPath === 'string' && environmentPath) return [resolve(cwd, environmentPath)]
  return pathsFromArgs(args, cwd, devApp)
}
