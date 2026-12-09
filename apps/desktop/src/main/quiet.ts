import { app, BrowserWindow } from 'electron'

const on = !app.isPackaged && !!process.env.SLIDEWRIGHT_TEST_QUIET
// Windows parked off screen must keep painting and running timers.
if (on) {
  app.commandLine.appendSwitch('disable-features', 'MacWebContentsOcclusion,CalculateNativeWinOcclusion')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}

/**
 * End-to-end tests run beside someone's work. With SLIDEWRIGHT_TEST_QUIET set (never in a packaged
 * app), windows are invisible and parked at the edge of the screen, the app never becomes the active one, and which window has
 * focus is tracked here instead of by the system. Call once the app is ready.
 */
export function quietWindows() {
  if (!on) return
  if (process.platform === 'darwin') { app.setActivationPolicy('accessory'); app.dock?.hide() }
  let current: BrowserWindow | null = null
  const proto = BrowserWindow.prototype
  const { showInactive: _show, setPosition, setBounds } = proto
  const spot = (win: BrowserWindow) => ({ x: -30000 + win.id * 40, y: 200 })
  // macOS keeps a strip of every window on a display, so the window is also see-through and lets clicks pass.
  const park = (win: BrowserWindow) => {
    if (win.isDestroyed()) return
    setPosition.call(win, spot(win).x, spot(win).y)
    win.setOpacity(0)
    win.setHasShadow(false)
    win.setIgnoreMouseEvents(true)
  }
  // The app sizes, centres and restores its windows as usual; only where they sit is overridden.
  proto.setPosition = function (this: BrowserWindow) { park(this) }
  proto.center = function (this: BrowserWindow) { park(this) }
  proto.setBounds = function (this: BrowserWindow, bounds, animate) { setBounds.call(this, { ...bounds, ...spot(this) }, animate) }
  const take = (win: BrowserWindow) => {
    if (current === win) return
    const before = current
    current = win
    if (before && !before.isDestroyed()) before.emit('blur')
    win.emit('focus')
  }
  proto.show = function (this: BrowserWindow) { park(this); _show.call(this); park(this); take(this) }
  proto.focus = function (this: BrowserWindow) { if (this.isVisible()) take(this) }
  proto.isFocused = function (this: BrowserWindow) { return current === this }
  proto.setFullScreen = function () { /* a full-screen window would take over the display */ }
  BrowserWindow.getFocusedWindow = () => current && !current.isDestroyed() ? current : null
  app.on('browser-window-created', (_, win) => {
    park(win)
    win.on('closed', () => {
      if (current !== win) return
      current = null
      // The system would hand focus to the next window of the app.
      const next = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.isVisible())
      if (next) take(next)
    })
  })
}
