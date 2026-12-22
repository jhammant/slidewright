import { get, request } from 'node:http'
import { Readable } from 'node:stream'
import type { NetworkInterfaceInfo } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { shareHtml } from 'slidewright/decks'
import { nodeFiles } from '@slidewright/core/node'
import { PresentationLink, clientLimit, type RemoteState } from '../src/main/features/present/link'
import { lanAddresses, localPeer, parseSignature, selectAddress } from '../src/main/features/present/network'
import { audiencePage } from '../src/main/features/present/link-pages'

const loopback = { name: 'Loopback', address: '127.0.0.1', netmask: '255.0.0.0' }
const initial: RemoteState = { slideId: 'welcome', index: 0, step: 0, steps: 1, count: 2, title: 'Trail',
  nextTitle: 'Summit', notes: 'Wait for the signal', blank: false, running: false, elapsedMs: 0 }
let server: PresentationLink
async function start() {
  const state = { ...initial }
  const command = vi.fn(async () => {})
  server = new PresentationLink(loopback, () => state, command, () => {})
  await server.start()
  return { url: server.remoteUrl!, state, command }
}
afterEach(() => server?.stop())

function post(url: string, body: string, headers: Record<string, string> = {}) {
  return fetch(url + '/command', { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } })
}
function adapter(address: string, internal = false): NetworkInterfaceInfo[] {
  return [{ address, internal, netmask: '255.255.255.0', family: 'IPv4', mac: '00:11:22:33:44:55', cidr: address + '/24' }]
}

it('offers physical private LANs in a stable order and accepts peers only on the chosen subnet', () => {
  const interfaces = { utun3: adapter('10.0.1.5'), en4: adapter('172.20.4.2'), en8: adapter('198.51.100.8'),
    en0: adapter('192.168.3.4'), lo0: adapter('127.0.0.1', true), docker0: adapter('172.17.0.1'), wg0: adapter('10.1.0.1') }

  const networks = lanAddresses(interfaces)
  const wifi = selectAddress(networks)

  expect(networks.map(n => n.name)).toEqual(['en0', 'en4'])
  expect(wifi.mac).toBe('00:11:22:33:44:55')
  expect(selectAddress(networks, '172.20.4.2').name).toBe('en4')
  expect(() => selectAddress(networks, '0.0.0.0')).toThrow('no longer available')
  expect(() => selectAddress(lanAddresses({ en1: interfaces.en8 }))).toThrow('private Wi-Fi or Ethernet')
  expect(lanAddresses({}, true)).toEqual([loopback])
  expect(localPeer(wifi, '192.168.3.12')).toBe(true)
  for (const peer of ['192.168.4.12', '198.51.100.19', '127.0.0.1', '::1']) expect(localPeer(wifi, peer)).toBe(false)
})

it('tells networks apart by the router behind the chosen interface', () => {
  const service = (name: string, signature?: string) => '  State:/Network/Service/' + name + '-service/IPv4 : <dictionary> {\n' +
    '    Addresses : <array> {\n      0 : 192.168.1.5\n    }\n    ConfirmedInterfaceName : ' + name + '\n    InterfaceName : ' + name + '\n' +
    (signature ? '    NetworkSignature : ' + signature + '\n    NetworkSignatureHash : <data> 0x00\n' : '') + '  }\n'
  const home = 'IPv4.Router=192.168.1.1;IPv4.RouterHardwareAddress=00:11:22:33:44:55'
  const listing = '<dictionary> {\n' + service('en1', 'IPv4.Router=10.0.0.1') + service('utun4') + service('en0', home) + '}\n'

  expect(parseSignature(listing, 'en0')).toBe(home)
  expect(parseSignature(listing, 'utun4')).toBeUndefined()
  expect(parseSignature(listing, 'en4')).toBeUndefined()
})

it('requires exact paths and Host, and limits commands to the remote', async () => {
  const { url, command } = await start()
  server.setAudience(audiencePage('<body>Audience</body>'))
  const audience = server.audienceUrl!
  const origin = new URL(url).origin
  const next = '{"type":"next"}'

  // Use the native HTTP client to set Host verbatim, independent of Fetch header filtering.
  const badHost = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
    get(url, { headers: { Host: 'unrelated.invalid' } }, res => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    }).on('error', reject)
  })
  const denied = await Promise.all([fetch(origin), fetch(origin + '/r/wrong'), fetch(url + '/slides.html'),
    fetch(origin + '/.slidewright/history'), post(audience, next),
    post(url, next, { Origin: 'http://unrelated.invalid' })])
  const accepted = await post(url, next)

  expect(badHost).toEqual({ status: 404, body: '' })
  for (const response of denied) {
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.has('access-control-allow-origin')).toBe(false)
    expect(response.headers.has('set-cookie')).toBe(false)
  }
  expect(accepted.status).toBe(204)
  expect(command).toHaveBeenCalledExactlyOnceWith('next')
})

it('caps both announced and chunked command bodies and validates commands', async () => {
  const { url, command } = await start()
  const over = ' '.repeat(1024) + '{"type":"blank"}'

  const declared = await post(url, over)
  const chunked = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(url + '/command', { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    Readable.from([over.slice(0, 512), over.slice(512)]).pipe(req)
  })
  const invalid = await post(url, '{"type":"end"}')

  expect([declared.status, chunked, invalid.status]).toEqual([413, 413, 400])
  expect(command).not.toHaveBeenCalled()
})

it('serves a note-free visible deck, revokes the audience code, and leaves the remote live', async () => {
  const { url } = await start()
  const html = await shareHtml(nodeFiles('../../examples/hello-deck'), true, true)
  const page = audiencePage(html)
  server.setAudience(page)
  const address = server.audienceUrl!

  const response = await fetch(address)
  const content = await response.text()
  server.setAudience()
  server.setAudience(page)

  expect(response.status).toBe(200)
  expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
  expect(content).toContain('Salt Reed Inlet')
  expect(content).not.toContain('Invite the audience to follow')
  expect(content).not.toContain('The high-water route')
  expect(content).not.toContain(new URL(url).pathname)
  expect(server.audienceUrl).not.toBe(address)
  expect((await fetch(address)).status).toBe(404)
  expect((await fetch(url)).status).toBe(200)
})

async function subscribe(url: string) {
  const res = await fetch(url + '/events')
  expect(res.status).toBe(200)
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  async function next() {
    while (!buffered.includes('\n\n')) {
      const { done, value } = await reader.read()
      if (done) return null
      buffered += value
    }
    const end = buffered.indexOf('\n\n')
    const frame = buffered.slice(0, end)
    buffered = buffered.slice(end + 2)
    return JSON.parse(frame.slice('data: '.length))
  }
  return { next, reader }
}
it('sends an immediate snapshot and subsequent steps by role, and closes both streams and the port', async () => {
  const { url, state } = await start()
  server.setAudience(audiencePage('<body>Audience</body>'))
  const audience = await subscribe(server.audienceUrl!)
  const remote = await subscribe(url)
  expect(await remote.next()).toEqual(initial)
  expect(await audience.next()).toEqual({ slideId: 'welcome', step: 0 })

  state.step = 1
  state.route = 'short'
  server.publish()

  expect(await remote.next()).toMatchObject({ notes: initial.notes, step: 1 })
  expect(await audience.next()).toEqual({ slideId: 'welcome', step: 1, route: 'short' })
  state.hidden = true
  state.slideId = 'private-appendix'
  server.publish()
  expect(await remote.next()).toMatchObject({ slideId: 'private-appendix' })
  expect(await audience.next()).toEqual({ slideId: '', step: 0, route: 'short' })
  server.stop()
  expect(await audience.next()).toBeNull()
  expect(await remote.next()).toBeNull()
  await expect(fetch(url)).rejects.toThrow()
  const restarted = await start()
  expect(new URL(restarted.url).pathname).not.toBe(new URL(url).pathname)
})

it('bounds live event streams and releases a slot on disconnect', async () => {
  const { url } = await start()
  const clients = await Promise.all(Array.from({ length: clientLimit }, () => subscribe(url)))

  const extra = await fetch(url + '/events')
  await clients[0]!.reader.cancel()

  expect(extra.status).toBe(503)
  await vi.waitFor(() => expect(server.count).toBe(clientLimit - 1))
  const replacement = await subscribe(url)
  expect(await replacement.next()).toMatchObject({ slideId: 'welcome' })
})
