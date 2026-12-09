import { useEffect, useRef, useState } from 'react'
import type { PageCommand } from '../../../shared/presentation'
import { glanceReady, useGlance } from './store'
import './thumbs.css'

/**
 * A live, scaled page showing one slide over its thumbnail. The page runs in present mode so step effects and
 * the deck's animations play; `control=glance` keeps it from looping and the control script keeps clicks and
 * keys out. It stays transparent until the page reports ready and has moved to the slide.
 */
export function LiveThumb({ session, id, steps, version }: { session: string; id: string; steps: number; version?: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const step = useGlance(s => s.step)
  const playing = useGlance(s => s.playing)
  const [ready, setReady] = useState(false)
  const origin = 'deck://' + session
  const src = origin + '/__page?mode=present&control=glance&blocks=static&v=' + (version ?? '') + '#' + encodeURIComponent(id)
  useEffect(() => {
    const post = (message: PageCommand) => frame.current?.contentWindow?.postMessage(message, origin)
    function message(event: MessageEvent) {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data?.type !== 'ready') return
      post({ type: 'jump', id, step: useGlance.getState().step })
      post({ type: 'blank', enabled: false })
      setReady(true)
    }
    window.addEventListener('message', message)
    return () => window.removeEventListener('message', message)
  }, [origin, id])
  useEffect(() => { if (ready && playing) glanceReady(id, steps) }, [ready, playing, id, steps])
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage({ type: 'jump', id, step } satisfies PageCommand, origin)
  }, [ready, origin, id, step])
  return <>
    <iframe ref={frame} className={'live-thumb' + (ready ? ' ready' : '')} src={src} title="Live slide" aria-hidden
      sandbox="allow-scripts allow-same-origin" tabIndex={-1} inert />
    {steps > 0 && <span className="live-step" role="status">{'Step ' + step + ' of ' + steps}</span>}
  </>
}
