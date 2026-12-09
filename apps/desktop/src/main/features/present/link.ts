import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { localPeer, type LanAddress } from './network'
import { remotePage, type LinkPage } from './link-pages'

const token = () => randomBytes(16).toString('base64url')
export const clientLimit = 24
export type RemoteCommand = 'prev' | 'next' | 'blank'
export interface RemoteState {
  route?: string; hidden?: boolean
  slideId: string; index: number; step: number; steps: number; count: number
  title: string; nextTitle: string | null; notes: string; elapsedMs: number; running: boolean; blank: boolean
}

function finish(response: ServerResponse, status: number) {
  response.statusCode = status
  response.setHeader('Connection', 'close')
  response.end()
}

export class PresentationLink {
  private readonly remotePath = '/r/' + token()
  private audiencePath = '/a/' + token()
  private readonly remote = remotePage()
  private audience?: LinkPage
  private host = ''
  private stopped = false
  private clients = new Map<ServerResponse, 'remote' | 'audience'>()
  private heartbeat?: ReturnType<typeof setInterval>
  private server = createServer({ maxHeaderSize: 8192, requestTimeout: 10000, headersTimeout: 10000,
    connectionsCheckingInterval: 1000 }, (req, res) => this.route(req, res))

  constructor(private network: LanAddress, private state: () => RemoteState,
    private command: (action: RemoteCommand) => Promise<void>, private countsChanged: () => void) {}

  async start() {
    const server = this.server
    // Leave room for page loads and short command requests alongside long-lived streams.
    server.maxConnections = clientLimit + 8
    server.on('connection', socket => {
      if (!localPeer(this.network, socket.remoteAddress)) socket.destroy()
    })
    // An expectation must not trigger Node's automatic interim response for an unknown path.
    server.on('checkContinue', (req, res) => this.route(req, res))
    server.on('checkExpectation', (req, res) => this.route(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, this.network.address, () => { server.off('error', reject); resolve() })
    })
    if (this.stopped) { if (server.listening) server.close(); return }
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Could not listen on this network.')
    this.host = this.network.address + ':' + address.port
    this.heartbeat = setInterval(() => {
      for (const response of this.clients.keys()) this.write(response, ': heartbeat\n\n')
    }, 15000)
  }

  get remoteUrl() { return this.host ? 'http://' + this.host + this.remotePath : undefined }
  get audienceUrl() { return this.host && this.audience ? 'http://' + this.host + this.audiencePath : undefined }
  get count() { return this.clients.size }

  suspendAudience() { this.audience = undefined }
  setAudience(page?: LinkPage) {
    this.audience = page
    if (page) {
      for (const [res, role] of this.clients) if (role === 'audience') this.write(res, 'event: reload\ndata: {}\n\n')
    } else {
      this.audiencePath = '/a/' + token()
      for (const [res, role] of this.clients) {
        if (role !== 'audience') continue
        this.clients.delete(res)
        res.end('event: off\ndata: {}\n\n')
      }
    }
  }

  private route(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (this.stopped || req.headers.host !== this.host || !localPeer(this.network, req.socket.remoteAddress)) return finish(res, 404)
    const path = req.url
    const remote = path === this.remotePath || path === this.remotePath + '/events'
    const audience = this.audience && (path === this.audiencePath || path === this.audiencePath + '/events')
    if (req.method === 'POST' && path === this.remotePath + '/command') {
      if (req.headers.origin !== undefined && req.headers.origin !== 'http://' + this.host) return finish(res, 404)
      return this.readCommand(req, res)
    }
    if (req.method !== 'GET' || (!remote && !audience)) return finish(res, 404)
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) return finish(res, 413)
    if (path!.endsWith('/events')) {
      if (this.count >= clientLimit) return finish(res, 503)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close', 'X-Accel-Buffering': 'no' })
      const role = remote ? 'remote' : 'audience'
      this.clients.set(res, role)
      res.once('close', () => { if (this.clients.delete(res)) this.countsChanged() })
      this.countsChanged()
      this.send(res, role, this.state())
    } else {
      const page = remote ? this.remote : this.audience!
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': page.policy }).end(page.html)
    }
  }

  private readCommand(req: IncomingMessage, res: ServerResponse) {
    if (Number(req.headers['content-length']) > 1024) return finish(res, 413)
    if (req.headers.expect && req.headers.expect.toLowerCase() !== '100-continue') return finish(res, 417)
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') return finish(res, 415)
    if (req.headers.expect) res.writeContinue()
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      if (res.writableEnded) return
      size += chunk.length
      if (size > 1024) return finish(res, 413)
      chunks.push(chunk)
    })
    req.on('error', () => res.destroy())
    req.on('end', () => {
      if (res.writableEnded || this.stopped) return
      let type: unknown
      try { type = JSON.parse(Buffer.concat(chunks).toString()).type } catch { return finish(res, 400) }
      if (type !== 'prev' && type !== 'next' && type !== 'blank') return finish(res, 400)
      void this.command(type).then(() => finish(res, 204), () => finish(res, 503))
    })
  }

  private write(res: ServerResponse, frame: string) {
    // A stalled phone reconnects with a fresh snapshot instead of accumulating every step.
    if (res.writableNeedDrain) res.destroy()
    else res.write(frame)
  }
  private send(res: ServerResponse, role: 'remote' | 'audience', state: RemoteState) {
    const payload = role === 'remote' ? state : { route: state.route, slideId: state.hidden ? '' : state.slideId, step: state.hidden ? 0 : state.step }
    this.write(res, 'data: ' + JSON.stringify(payload) + '\n\n')
  }
  publish() {
    if (!this.count) return
    const state = this.state()
    for (const [res, role] of this.clients) this.send(res, role, state)
  }
  stop() {
    this.stopped = true
    clearInterval(this.heartbeat)
    for (const response of this.clients.keys()) response.end()
    this.clients.clear()
    if (this.server.listening) this.server.close()
    this.server.closeAllConnections()
    this.host = ''
    this.audience = undefined
  }
}
