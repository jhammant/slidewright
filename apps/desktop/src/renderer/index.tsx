import { Presenter } from './features/presenter/Presenter'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { SettingsWindow } from './settings'
import './style.css'

const presenter = new URLSearchParams(location.search).has('presenter')
const settings = location.hash.startsWith('#settings/')
const Window = presenter ? Presenter : settings ? SettingsWindow : App
createRoot(document.getElementById('root')!).render(<Window />)
