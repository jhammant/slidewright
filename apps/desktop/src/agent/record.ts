import { fragmentMs, recordingFps } from '../shared/recording'
import type { PageReport, RecordCommand } from '../shared/presentation'

/** HTML-in-canvas (Chromium's CanvasDrawElement): the canvas paints its laid-out child on request. */
type ElementContext = CanvasRenderingContext2D & { drawElementImage?(element: Element, x: number, y: number, width: number, height: number): DOMMatrix }

const mimeTypes = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.640028', 'video/mp4']

function microphoneProblem(error: unknown) {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError') return 'Slidewright may not use the microphone. Allow it in System Settings > Privacy & Security > Microphone, then try again.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone is connected.'
  return 'The microphone could not start: ' + (error instanceof Error ? error.message : String(error))
}

/** The microphone whose name the editor chose, or the system default when it is not connected. */
async function microphone(name: string | undefined, cancelled: () => boolean) {
  const devices = navigator.mediaDevices
  let audio: MediaTrackConstraints | boolean = true
  if (name) {
    const list = await devices.enumerateDevices().catch(() => [])
    if (cancelled()) return undefined
    const match = list.find(d => d.kind === 'audioinput' && d.deviceId !== 'default' && (d.label === name || d.label.startsWith(name + ' (')))
    if (match) audio = { deviceId: { exact: match.deviceId } }
  }
  return devices.getUserMedia({ audio, video: false })
}

/**
 * With `?record=<width>x<height>` the Slides window shows the deck through a canvas that holds it, so
 * exactly the slide area can be recorded at that size: animations, steps, Morph, video and the camera
 * element included. Main sends `record` commands; the page reports progress and hands over the MP4 a
 * second at a time, so an interruption loses at most the last second. Clicks on the slide still
 * advance the talk, but slide content cannot be clicked while the deck is inside the canvas.
 */
export function recordingSurface(main: HTMLElement, report: (message: PageReport) => void) {
  const size = /^(\d{2,4})x(\d{2,4})$/.exec(new URLSearchParams(location.search).get('record') ?? '')
  if (!size) return undefined
  const width = Number(size[1]), height = Number(size[2])
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d') as ElementContext | null
  const drawable = !!context && typeof context.drawElementImage === 'function'
  if (drawable) {
    canvas.setAttribute('layoutsubtree', '')
    canvas.setAttribute('aria-hidden', 'true')
    canvas.width = width
    canvas.height = height
    // Nothing on the canvas scrolls or zooms, so a finger dragging the lens or drawing is never taken over by the browser.
    canvas.style.cssText = 'position:fixed;display:block;margin:0;touch-action:none'
    // The canvas paints an element without that element's own transform, and the deck's transform is its
    // fit to the window and, when it flies, the camera. So the deck sits in a window-sized view that the
    // canvas paints instead, and the recording shows the slide area exactly as the window lays it out.
    const view = document.createElement('div')
    view.style.cssText = 'position:absolute;left:0;top:0;contain:strict;overflow:hidden'
    main.before(canvas)
    canvas.append(view)
    view.append(main)
    // The player puts ink and the map's outline and label over the deck as children of the body, and puts the map's
    // back each time it opens. They move into the view as they arrive, so the video shows them where the window does.
    const overlays = () => { for (const layer of document.querySelectorAll('body > .deck-ink, body > .deck-map')) view.append(layer) }
    new MutationObserver(overlays).observe(document.body, { childList: true })
    let scale = 1
    const fit = () => {
      scale = Math.min(innerWidth / width, innerHeight / height)
      Object.assign(view.style, { width: innerWidth + 'px', height: innerHeight + 'px' })
      Object.assign(canvas.style, { width: width * scale + 'px', height: height * scale + 'px',
        left: (innerWidth - width * scale) / 2 + 'px', top: (innerHeight - height * scale) / 2 + 'px' })
    }
    fit()
    window.addEventListener('resize', fit)
    const blanked = () => document.querySelector<HTMLElement>('[data-presentation-blank]')?.style.display === 'block'
    const draw = () => {
      // The next frame is asked for first, so a frame that cannot be drawn (the deck not painted yet when the
      // window opens) is only one black frame, not a black picture for the rest of the talk.
      requestAnimationFrame(draw)
      context!.fillStyle = '#000'
      context!.fillRect(0, 0, width, height)
      if (!blanked()) {
        try {
          context!.drawElementImage!(view, (width - innerWidth / scale) / 2, (height - innerHeight / scale) / 2,
            innerWidth / scale, innerHeight / scale)
        } catch (error) {
          // "No cached paint record": the deck has not been painted into the canvas yet, so this frame stays black.
          if ((error as { name?: string } | null)?.name !== 'InvalidStateError') throw error
        }
      }
    }
    requestAnimationFrame(draw)
  }

  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  let starting = false
  let cancelled = false
  let stopReported = false
  let handOver = Promise.resolve()
  const send = (message: PageReport) => { handOver = handOver.then(() => report(message)) }
  const stopped = () => {
    if (stopReported) return
    stopReported = true
    stream?.getTracks().forEach(track => track.stop())
    stream = undefined
    recorder = undefined
    send({ type: 'recording', event: 'stopped' })
  }

  async function start(microphoneName?: string) {
    if (recorder || stream || starting || cancelled) return
    if (!drawable) { report({ type: 'recording', event: 'failed', message: 'This copy of Slidewright cannot record the slides.' }); return }
    const mimeType = mimeTypes.find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) { report({ type: 'recording', event: 'failed', message: 'This computer cannot record MP4 video.' }); return }
    starting = true
    let sound: MediaStream | undefined
    try { sound = await microphone(microphoneName, () => cancelled) }
    catch (error) {
      starting = false
      if (cancelled) stopped()
      else report({ type: 'recording', event: 'failed', message: microphoneProblem(error) })
      return
    }
    starting = false
    if (cancelled || !sound) {
      sound?.getTracks().forEach(track => track.stop())
      stopped()
      return
    }
    stream = canvas.captureStream(recordingFps)
    for (const track of sound.getAudioTracks()) stream.addTrack(track)
    const options = { mimeType, videoBitsPerSecond: height >= 1080 ? 8_000_000 : 5_000_000, audioBitsPerSecond: 128_000,
      // A key frame each second lets the MP4 arrive in one-second fragments.
      videoKeyFrameIntervalDuration: fragmentMs }
    const active = recorder = new MediaRecorder(stream, options)
    active.ondataavailable = event => {
      if (event.data.size) handOver = handOver.then(async () => report({ type: 'recordData', bytes: new Uint8Array(await event.data.arrayBuffer()) }))
    }
    active.onpause = () => send({ type: 'recording', event: 'paused' })
    active.onresume = () => send({ type: 'recording', event: 'resumed' })
    active.onerror = () => send({ type: 'recording', event: 'failed', message: 'Recording stopped unexpectedly.' })
    active.onstop = stopped
    active.start(fragmentMs)
    send({ type: 'recording', event: 'started' })
  }

  return (command: RecordCommand) => {
    switch (command.action) {
      case 'start': void start(command.microphone); break
      case 'pause': if (recorder?.state === 'recording') recorder.pause(); break
      case 'resume': if (recorder?.state === 'paused') recorder.resume(); break
      case 'stop':
        cancelled = true
        if (recorder && recorder.state !== 'inactive') recorder.stop()
        else if (starting) stopped()
        break
    }
  }
}
