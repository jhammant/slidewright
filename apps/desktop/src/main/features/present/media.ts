import type { Session, WebContents } from 'electron'

export type MediaKind = 'audio' | 'video'
/** Decides whether a deck page in this partition may use the camera or microphone. */
export type MediaRule = (contents: WebContents, url: string, kinds: MediaKind[]) => boolean

function kindsOf(types: readonly string[] | undefined): MediaKind[] {
  const kinds = (types ?? []).filter((t): t is MediaKind => t === 'audio' || t === 'video')
  return kinds.length ? kinds : ['audio', 'video']
}

/**
 * Every other permission stays refused. A deck page gets the camera or microphone only when `rule`
 * says so. The app's own pages (`origin`) may read device names to offer a choice, but never capture.
 */
export function allowMedia(partition: Session, origin: string, rule: MediaRule) {
  partition.setPermissionRequestHandler((contents, permission, callback, details) => {
    const url = details.requestingUrl ?? ''
    const types = 'mediaTypes' in details ? details.mediaTypes : undefined
    callback(permission === 'media' && url.startsWith('deck://') && rule(contents, url, kindsOf(types)))
  })
  partition.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (permission !== 'media' || !contents) return false
    if (requestingOrigin === origin) return details.isMainFrame !== false
    const url = details.requestingUrl ?? requestingOrigin + '/'
    if (!url.startsWith('deck://')) return false
    const kind = details.mediaType === 'audio' || details.mediaType === 'video' ? [details.mediaType] : undefined
    return kind ? rule(contents, url, kind) : rule(contents, url, ['video']) || rule(contents, url, ['audio'])
  })
}
