import { spawn, type ChildProcess } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { DeckSession } from '../../session'
import type { LinkStatus } from '../../../shared/presentation'
import { PresentationLink, type RemoteState, type RemoteCommand } from './link'
import { audiencePage } from './link-pages'
import { lanAddresses, networkSignature, selectAddress, type LanAddress } from './network'

/** A trusted exporter gets one revision. Asset references cannot inline private/source files. */
async function exportAudience(session: DeckSession) {
  const files = session.files
  const root = await realpath(session.dir)
  // A deck can link to arbitrary files. Keep the audience copy within portable, public inputs.
  async function publicPath(path: string) {
    const parts = path.split('/')
    if (parts.some(part => !part || part.startsWith('.')) || path.includes('\\') || path.includes(':'))
      throw new Error('The audience export references a file outside the portable deck.')
    const target = await realpath(resolve(root, path))
    if (target !== resolve(root, path))
      throw new Error('The audience export references a linked or private file.')
  }
  const deck = await session.openCopy({ ...files,
    write: async () => { throw new Error('The audience copy is read-only.') },
    read: async path => { await publicPath(path); return files.read(path) },
    readBytes: async path => {
      await publicPath(path)
      if (session.dialect.id === 'slidewright' && !/\.(?:png|jpe?g|gif|webp|svg|ico|bmp|apng|avif|mp4|m4v|webm|og[agv]|mov|mp3|wav|m4a|flac|vtt|woff2?|otf|ttf)$/i.test(path))
        throw new Error('The audience export can embed only deck media and fonts.')
      return files.readBytes(path)
    }
  }, session.dir)
  if (!deck.exportHtml) throw new Error('This deck cannot produce a single-file HTML page.')
  return audiencePage(await deck.exportHtml({ stripNotes: true, present: true }))
}

export class PhoneRemote {
  private link?: PresentationLink
  private monitor?: ReturnType<typeof setInterval>
  private networkChange?: ChildProcess
  private address?: string
  private audienceEnabled = false
  private generation = 0
  private failure?: string
  private networks = () => lanAddresses(undefined, !!process.env.SLIDEWRIGHT_TEST_CLAUDE)

  constructor(private session: DeckSession, private state: () => RemoteState,
    private command: (action: RemoteCommand) => Promise<void>, private changed: (status: LinkStatus) => void) {}

  status() {
    this.changed({ addresses: this.networks().map(({ name, address }) => ({ name, address })),
      address: this.address, count: this.link?.count ?? 0, remoteUrl: this.link?.remoteUrl, audienceUrl: this.link?.audienceUrl,
      audienceEnabled: this.audienceEnabled,
      audienceReason: !this.session.deck.exportHtml ? 'This deck cannot produce a single-file HTML page.' : undefined,
      audienceError: this.failure })
  }

  private watch(network: LanAddress, link: PresentationLink) {
    const revoke = () => {
      if (this.link !== link) return
      this.stop()
      this.status()
    }
    // macOS can switch Wi-Fi networks between polls with identical interface details. Its notification also
    // covers unrelated changes, such as a VPN or a projector's dock, so compare the network itself.
    // Losing the watcher, or not knowing which network this is, revokes the codes.
    if (process.platform === 'darwin' && network.address !== '127.0.0.1') {
      const listen = () => {
        const watcher = this.networkChange = spawn('/usr/bin/notifyutil', ['-q', '-1', 'com.apple.system.config.network_change'], { stdio: 'ignore' })
        watcher.once('error', revoke)
        watcher.once('exit', code => {
          if (this.link !== link) return
          if (code !== 0) return revoke()
          // Listen again before reading, so a change during the check is not missed.
          listen()
          void Promise.all([original, networkSignature(network.name)]).then(([before, now]) => { if (!before || before !== now) revoke() })
        })
      }
      listen()
      const original = networkSignature(network.name)
    }
    this.monitor = setInterval(() => {
      const unchanged = this.networks().some(entry => entry.name === network.name && entry.mac === network.mac &&
        entry.address === network.address && entry.netmask === network.netmask)
      if (!unchanged) revoke()
    }, 1000)
    this.monitor.unref()
  }

  async start(address?: string) {
    const selected = selectAddress(this.networks(), address)
    if (this.link && this.address === selected.address) return
    this.stop()
    this.address = selected.address
    const link = this.link = new PresentationLink(selected, this.state, this.command, () => this.status())
    try { this.watch(selected, link); await link.start() }
    catch {
      if (this.link !== link) return
      this.stop()
      throw new Error('Could not listen on the selected network. Check the network and firewall settings.')
    }
    if (this.link === link) this.status()
  }
  publish() { this.link?.publish() }
  async audience(enabled: boolean) {
    const link = this.link
    if (!link?.remoteUrl) throw new Error('Turn on Phone Remote first.')
    const generation = ++this.generation
    this.audienceEnabled = enabled
    this.failure = undefined
    if (!enabled) { link.setAudience(); this.status(); return }
    link.suspendAudience()
    this.status()
    try {
      const page = await this.session.withSavedSource(async () =>
        generation === this.generation ? exportAudience(this.session) : undefined)
      if (generation !== this.generation || !page) return
      link.setAudience(page)
    } catch {
      if (generation !== this.generation) return
      this.audienceEnabled = false
      this.failure = 'Could not prepare a self-contained audience copy. Check the deck’s files and media.'
      link.setAudience()
    }
    this.status()
  }
  deckChanged() {
    if (this.audienceEnabled) void this.audience(true)
    else if (this.link) { this.failure = undefined; this.status() }
  }
  stop() {
    clearInterval(this.monitor)
    this.monitor = undefined
    this.networkChange?.kill()
    this.networkChange = undefined
    ++this.generation
    this.audienceEnabled = false
    this.failure = undefined
    this.link?.stop()
    this.link = undefined
    this.address = undefined
  }
}
