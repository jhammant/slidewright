import { randomBytes } from 'node:crypto'
import { audienceDocument } from '@slidewright/core'
import follow from './follow.js?raw'
import remote from './remote.html?raw'
import controller from './remote.js?raw'

export interface LinkPage { html: string; policy: string }
function page(build: (nonce: string) => string): LinkPage {
  const nonce = randomBytes(16).toString('base64')
  return { html: build(nonce), policy: "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
    "connect-src 'self'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline' data:; script-src 'nonce-" + nonce + "'" }
}
export const remotePage = () => page(nonce => remote.replace('REMOTE_NONCE', nonce).replace('REMOTE_SCRIPT', () => controller))
export const audiencePage = (html: string) => page(nonce => audienceDocument(html, nonce, '<script nonce="' + nonce + '">' + follow + '</script>'))
