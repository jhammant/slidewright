import { saveUiValue } from '../../../shared/ui-storage'
import { useState } from 'react'

const acknowledged = 'slidewright.claude.data-notice.v1'

export function DataNotice({ settings = false }: { settings?: boolean }) {
  const [seen, setSeen] = useState(() => window.localStorage.getItem(acknowledged) === 'seen')
  if (seen && !settings) return null
  return <aside className="claude-data-notice"><p>Slidewright sends slide HTML, rendered slide images and source material you attach only to Anthropic, using your Claude Code login or your API key. You review edits before accepting them.</p>
    {!settings && <button type="button" onClick={() => { saveUiValue(acknowledged, 'seen'); setSeen(true) }}>Got it</button>}
  </aside>
}
