import { execFile } from 'node:child_process'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'

export interface LanAddress { name: string; address: string; netmask: string; mac?: string }
const loopback = { name: 'Loopback', address: '127.0.0.1', netmask: '255.0.0.0' }

function privateAddress(ip: string) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
}

// Use conventional physical Wi-Fi / Ethernet interface names. Unknown adapters fail closed.
export function lanAddresses(interfaces = networkInterfaces(), testMode = false): LanAddress[] {
  if (testMode) return [loopback]
  const result: LanAddress[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!/^(?:en\d+|eth\d+|(?:en|wl)(?:p\d+[a-z\d]*|x[\da-f]{12}|o\d+|s\d+[a-z\d]*)|wlan\d+|wi-fi(?: \d+)?|ethernet(?: \d+)?)$/i.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || !privateAddress(entry.address) ||
        !isIPv4(entry.netmask) || ['0.0.0.0', '255.255.255.255'].includes(entry.netmask)) continue
      result.push({ name, address: entry.address, netmask: entry.netmask, mac: entry.mac })
    }
  }
  const preferred = (name: string) => /^(en0|wi-fi|wl)/i.test(name) ? 0 : 1
  return result.sort((a, b) => preferred(a.name) - preferred(b.name) || a.name.localeCompare(b.name, 'en', { numeric: true }) ||
    a.address.localeCompare(b.address))
}

export function selectAddress(addresses: LanAddress[], requested?: string) {
  if (!addresses.length) throw new Error('Connect to a private Wi-Fi or Ethernet network to use Phone Remote.')
  const selected = requested === undefined ? addresses[0] : addresses.find(entry => entry.address === requested)
  if (!selected) throw new Error('That network address is no longer available.')
  return selected
}

/** Read an interface's network signature out of `scutil`'s listing of the active network services. */
export function parseSignature(listing: string, name: string) {
  const field = (service: string, key: string) => new RegExp('^ +' + key + ' : (.+)$', 'm').exec(service)?.[1]
  return listing.split(/^ +State:/m).filter(service => field(service, 'InterfaceName') === name)
    .map(service => field(service, 'NetworkSignature')).filter(Boolean).sort().join(' ') || undefined
}

/** What macOS calls the network an interface is on: the router's address and hardware address. */
export function networkSignature(name: string) {
  return new Promise<string | undefined>(resolve => {
    const child = execFile('/usr/sbin/scutil', { timeout: 2000 }, (error, stdout) => resolve(error ? undefined : parseSignature(stdout, name)))
    child.stdin?.on('error', () => {})
    child.stdin?.end('show State:/Network/Service/[^/]+/IPv4 pattern\n')
  })
}

export function localPeer(network: LanAddress, peer = '') {
  if (network.address === loopback.address) return peer === loopback.address
  if (!privateAddress(peer)) return false
  const octets = (ip: string) => ip.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0)
  return ((octets(peer) ^ octets(network.address)) & octets(network.netmask)) === 0
}
