import { stageElement } from './dom'
import { startAgent } from './editor'

const origin = document.currentScript?.getAttribute('data-editor-origin')
const main = stageElement()
if (origin && main && window.parent !== window) startAgent(origin, main)
