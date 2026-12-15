import { useEffect, useRef, useState } from 'react'
import type { ElementRef, Op } from '@slidewright/core'
import type { FromAgent, Layer, Selection, ToAgent } from '../../shared/agent-protocol'
import { moveMany, selectionItems } from '../features/arrange/actions'
import { keyed } from '../../shared/element-ops'
import { imageAction } from '../elements'
import { connectAgent, sendToAgent } from '../agent'
import { registerStageEditor } from '../drafts'
import { agentKey, perform } from '../commands'
import { useEditor, type EditorState } from '../store'
import { receivePin, voiceAgentMessages } from '../features/voice/store'
import { DeckMap } from '../features/map/DeckMap'
import { LensChip } from '../features/lens/LensChip'
import { cameraMessage, useCamera } from '../features/camera/store'
import { forwardStageInput } from '../stage-input'
import { devices, receiveFrame } from '../features/frames/FramePanel'

/** Where the canvas goes: 'end' shows the slide whole, also in runtimes that build steps by script. */
const shown = (s: EditorState) => s.allSteps ? 'end' as const : s.step

function hasInspectorValues(value: Selection) {
  const strings = (map: Record<string, string>) => map && typeof map === 'object' &&
    Object.values(map).every(v => typeof v === 'string')
  return typeof value.tag === 'string' && typeof value.text === 'string' && value.offset && value.rect &&
    [value.offset.x, value.offset.y, value.rect.x, value.rect.y, value.rect.width, value.rect.height].every(Number.isFinite) &&
    strings(value.styles) && strings(value.swatches)
}

export function Stage() {
  const deferred = useRef<{ deck: string; slide: string | null; command: ToAgent }[]>([])
  const frame = useRef<HTMLIFrameElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const deck = useEditor(s => s.deck)!
  const [visibleUrl, showFrame] = useState('')
  const [fileOver, setFileOver] = useState(false)
  const drop = useRef<{ file: File; token: number; slide: string } | null>(null)
  const dropToken = useRef(0)
  const version = useEditor(s => s.previewVersion)
  const zoom = useEditor(s => s.zoom)
  const [bounds, setBounds] = useState({ width: 640, height: 360 })
  const { width, height } = deck.manifest.size!
  const fit = Math.min(bounds.width / width, bounds.height / height)
  useEffect(() => { useEditor.setState({ fitScale: fit }) }, [fit])
  const scale = zoom === 'Fit' ? fit : Number(zoom)
  const origin = 'deck://' + deck.id
  const url = origin + '/__page?mode=edit&r=' + deck.reload + '-' + version
  useEffect(() => {
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]!.contentRect
      setBounds({ width: Math.max(1, rect.width - 32), height: Math.max(1, rect.height - 32) })
    })
    observer.observe(container.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    let ready = false
    const own = frame.current
    const input = own && forwardStageInput(own, command => own.contentWindow?.postMessage(command, origin))
    const post = (message: ToAgent) => frame.current?.contentWindow?.postMessage(message, origin)
    let receivingPick = false
    const disconnect = connectAgent(command => {
      const state = useEditor.getState()
      if (state.deck?.id !== deck.id) return
      if (!ready || state.deck.reload !== deck.reload) {
        if (['select', 'selectRefs', 'beginTextEdit', 'selectAll'].includes(command.type)) {
          deferred.current.push({ deck: deck.id, slide: state.active, command })
        }
      } else post(command)
    })
    let editing = false
    let token = 0
    const pending = new Map<number, () => void>()
    const unregister = registerStageEditor(async () => {
      if (!ready || !editing) return
      const id = ++token
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Slide preview did not respond')) }, 2000)
        pending.set(id, () => { clearTimeout(timer); resolve() })
        post({ type: 'finishTextEdit', token: id })
      })
    })
    function message(e: MessageEvent<FromAgent>) {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow || !e.data) return
      const state = useEditor.getState()
      const msg = e.data
      const validRef = (ref: ElementRef) => ref && ref.slide === state.active &&
        (ref.k === undefined || typeof ref.k === 'string') && Array.isArray(ref.path) && ref.path.length > 0 &&
        ref.path.every(n => Number.isSafeInteger(n) && n >= 0)
      switch (msg.type) {
        case 'editing':
          editing = msg.value
          useEditor.setState({ editing })
          void window.slidewright.editing('stage', editing)
          break
        case 'editFinished':
          pending.get(msg.token)?.()
          pending.delete(msg.token)
          break
        case 'ready':
          ready = true
          post({ type: 'accent', color: document.documentElement.style.getPropertyValue('--system-accent') })
          post({ type: 'source', order: state.deck!.patch.order, html: state.html })
          if (state.deck?.dialect?.preview !== 'reload') post({ type: 'patch', order: state.deck!.patch.order, html: state.preview ?? state.html })
          post({ type: 'showAllSteps', value: state.allSteps })
          if (state.tryBlocks) post({ type: 'tryBlocks', value: true })
          if (useCamera.getState().show) post(cameraMessage(true))
          post({ type: 'dimSteps', value: state.inspector && state.tab === 'steps' })
          if (state.active) post({ type: 'goto', id: state.active, step: shown(state) })
          if (state.element) post({ type: 'selectRefs', refs: selectionItems(state.element).map(s => s.ref), fromLayers: state.elementFromLayers })
          voiceAgentMessages().forEach(post)
          for (const request of deferred.current.splice(0)) {
            if (request.deck === deck.id && request.slide === state.active) post(request.command)
          }
          input?.ready()
          showFrame(url)
          break
        case 'runtimeError':
          if (typeof msg.message === 'string') useEditor.setState({ notice: msg.message })
          break
        case 'stepCount':
          if (state.deck && state.active === msg.id) perform(window.slidewright.runtimeSteps(deck.id, deck.reload, msg.id, msg.count))
          break
        case 'layers': {
          const validLayers = (rows: Layer[], parent: number[]): boolean => Array.isArray(rows) && rows.every(row =>
            row && validRef(row.ref) && row.ref.path!.length === parent.length + 1 &&
            parent.every((n, i) => row.ref.path![i] === n) && typeof row.name === 'string' &&
            typeof row.hidden === 'boolean' && typeof row.locked === 'boolean' && validLayers(row.children, row.ref.path!))
          if (msg.slide === state.active && msg.root?.slide === state.active && Array.isArray(msg.root.path) &&
              validLayers(msg.layers, msg.root.path)) useEditor.setState({ layerTree: msg })
          break
        }
        case 'moveMany':
          if (Array.isArray(msg.moves) && msg.moves.every(m => m?.type === 'moveCommit' && validRef(m.ref))) perform(moveMany(msg.moves, 'Move elements'))
          break
        case 'select': case 'hover': {
          const valid = (s: Selection) => s && validRef(s.ref) && hasInspectorValues(s)
          const s = msg.selection
          if (s !== null && (!valid(s) || (s.members && (!Array.isArray(s.members) || !s.members.every(valid))))) break
          if (s?.linkText && (![s.linkText.start, s.linkText.end].every(n => Number.isSafeInteger(n) && n >= 0) ||
              typeof s.linkText.text !== 'string')) break
          if (msg.type === 'hover') { useEditor.setState({ hover: s }); break }
          receivingPick = true
          useEditor.setState({ element: s, elementFromLayers: msg.fromLayers,
            ...(s && !msg.fromLayers && !state.element && state.tab === 'slide' && { tab: 'format' }) })
          receivingPick = false
          break
        }
        case 'textCommit': {
          if (!msg.ref || !state.deck?.patch.order.includes(msg.ref.slide) || !Array.isArray(msg.ref.path) ||
              !msg.ref.path.length || !msg.ref.path.every(n => Number.isSafeInteger(n) && n >= 0) ||
              typeof ('html' in msg ? msg.html : msg.text) !== 'string') break
          const op: Op = 'html' in msg ? { type: 'setInnerHtml', ref: msg.ref, html: msg.html }
            : { type: 'setText', ref: msg.ref, text: msg.text }
          perform(window.slidewright.apply(keyed(op), 'Edit text'))
          break
        }
        case 'moveCommit': case 'resizeCommit': {
          if (!validRef(msg.ref)) break
          if (msg.type === 'moveCommit' && msg.duplicate) perform(moveMany([msg], 'Duplicate and move'))
          else perform(window.slidewright.geometry(deck.id, msg))
          break
        }
        case 'frameCommit':
          if (validRef(msg.ref) && devices.includes(msg.frame) && [msg.width, msg.height].every(n => Number.isFinite(n) && n > 0) &&
              [msg.offset?.x, msg.offset?.y].every(Number.isFinite)) receiveFrame(msg)
          break
        case 'fileDrag': setFileOver(true); break
        case 'dropTarget': {
          const pending = drop.current
          if (!pending || msg.token !== pending.token || pending.slide !== state.active) break
          drop.current = null
          if (msg.ref === null || validRef(msg.ref)) perform(imageAction(msg.ref, pending.file))
          break
        }
        case 'key': agentKey(msg.key, msg.mod, msg.shift); break
        case 'pin': case 'unpin': receivePin(msg, validRef); break
        case 'contextMenu': {
          const rect = frame.current!.getBoundingClientRect()
          useEditor.setState({ context: { x: rect.left + msg.x, y: rect.top + msg.y, stage: true } })
          break
        }
      }
    }
    window.addEventListener('message', message)
    const unsubscribe = useEditor.subscribe((s, prev) => {
      if (!ready || !s.deck || s.deck.id !== deck.id) return
      // The whole-slide switch goes first, so neither a patch nor a slide change shows a slide's first build for a moment.
      if (s.allSteps !== prev.allSteps) post({ type: 'showAllSteps', value: s.allSteps })
      if (s.deck !== prev.deck && Object.keys(s.deck.patch.html).length) post({ type: 'source', ...s.deck.patch })
      if (s.deck.dialect?.preview !== 'reload' && s.deck !== prev.deck && (Object.keys(s.deck.patch.html).length ||
          s.deck.patch.order.join(' ') !== prev.deck?.patch.order.join(' '))) post({ type: 'patch', ...s.deck.patch, html: s.deck.preview ?? s.deck.patch.html })
      if (s.active && (s.active !== prev.active || s.step !== prev.step || s.allSteps !== prev.allSteps)) post({ type: 'goto', id: s.active, step: shown(s) })
      if (s.tab !== prev.tab || s.inspector !== prev.inspector) post({ type: 'dimSteps', value: s.inspector && s.tab === 'steps' })
      if (s.tryBlocks !== prev.tryBlocks) post({ type: 'tryBlocks', value: s.tryBlocks })
      if (!receivingPick && !s.element && prev.element) post({ type: 'select', ref: null })
    })
    return () => {
      drop.current = null
      setFileOver(false)
      if (editing) {
        useEditor.setState({ editing: false })
        void window.slidewright.editing('stage', false)
      }
      disconnect()
      unregister()
      pending.forEach(done => done())
      unsubscribe()
      window.removeEventListener('message', message)
      input?.dispose()
    }
  }, [origin, url, deck.id])
  return <section className="stage" aria-label="Stage">
    <div className="stage-scroll" ref={container}><div className="stage-center">
      <div className="frame-wrap" onDragEnter={e => { if (e.dataTransfer.types.includes('Files')) setFileOver(true) }}>
        {(deck.dialect?.preview === 'reload' && visibleUrl && visibleUrl !== url && visibleUrl.startsWith(origin + '/')
          ? [visibleUrl, url] : [url]).map(src => <iframe key={src} ref={src === url ? frame : undefined} src={src}
          title={src === url ? 'Slide preview' : 'Previous preview'} sandbox="allow-scripts allow-same-origin" allow="camera"
          // The current frame takes pointer events once its agent is ready; until then they wait in forwardStageInput.
          style={{ width: width * scale, height: height * scale, ...(src === url && visibleUrl !== url && { pointerEvents: 'none' }),
            ...(src !== url && { position: 'absolute', inset: 0, zIndex: 1, pointerEvents: 'none' }) }} />)}
        <LensChip />
        {fileOver && <div className="file-drop" aria-label="Drop image on slide" onDragOver={e => e.preventDefault()}
          onDragLeave={() => setFileOver(false)} onDrop={e => {
            e.preventDefault()
            setFileOver(false)
            const file = e.dataTransfer.files[0], slide = useEditor.getState().active
            if (!file || !slide) return
            const rect = frame.current!.getBoundingClientRect()
            const token = ++dropToken.current
            drop.current = { file, token, slide }
            sendToAgent({ type: 'dropTarget', token, x: e.clientX - rect.left, y: e.clientY - rect.top })
          }} />}
      </div>
    </div></div>
    <DeckMap />
  </section>
}
