/** Insertion order also records focus order, so a Dock command can recover the last editor. */
export class WindowRegistry<T extends { readonly folder?: string; readonly closing: boolean }> {
  private windows = new Map<number, T>()

  add(id: number, window: T) { this.windows.set(id, window) }
  remove(id: number) { this.windows.delete(id) }
  get(id?: number) { return id === undefined ? undefined : this.windows.get(id) }
  all() { return [...this.windows.values()] }
  last() { return this.all().reverse().find(window => !window.closing) }
  /**
   * The window that menus and commands act on. A focused editor is that window. With no window focused
   * (another app is in front) it is the editor used most recently. While another window of this app has
   * focus (Settings, Stage, Presenter) there is none, so a shortcut typed there never edits a deck.
   */
  active(focused: number | undefined) { return focused === undefined ? this.last() : this.get(focused) }
  focus(id: number) {
    const window = this.get(id)
    if (window) { this.remove(id); this.add(id, window) }
  }

  target(folder: string, focused?: T) {
    const existing = this.all().find(window => window.folder === folder)
    if (existing) return existing
    if (focused && !focused.folder && !focused.closing && this.all().includes(focused)) return focused
  }
}
