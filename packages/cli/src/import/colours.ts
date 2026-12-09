import { child, children, type Xml } from './package'
import { presetColours } from './presets'

export function themeFrom(root?: Xml, map?: Xml) {
  const elements = child(root, 'themeElements')
  const colors = new Map<string, string>()
  const aliases = { tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2', ...map?.attrs }
  const fonts = child(elements, 'fontScheme')
  const styles = child(elements, 'fmtScheme')
  const theme = { colors, lines: child(styles, 'lnStyleLst'), effects: child(styles, 'effectStyleLst'), fills: child(styles, 'fillStyleLst'),
    backgrounds: child(styles, 'bgFillStyleLst'), major: child(child(fonts, 'majorFont'), 'latin')?.attrs.typeface,
    minor: child(child(fonts, 'minorFont'), 'latin')?.attrs.typeface,
    majorEast: child(child(fonts, 'majorFont'), 'ea')?.attrs.typeface, minorEast: child(child(fonts, 'minorFont'), 'ea')?.attrs.typeface }
  for (const entry of child(elements, 'clrScheme')?.children ?? []) {
    const color = colourValue(entry, colors)
    if (color) colors.set(entry.tag, color)
  }
  for (const [alias, key] of Object.entries(aliases)) {
    const color = colors.get(key)
    if (color) colors.set(alias, color)
  }
  return theme
}
export type Theme = ReturnType<typeof themeFrom>
const clamp = (v: number) => Math.min(1, Math.max(0, v))
export function fraction(value?: string, fallback = 0) {
  if (!value) return fallback
  const n = value.endsWith('%') ? Number(value.slice(0, -1)) / 100 : Number(value) / 100000
  return Number.isFinite(n) ? n : fallback
}

// HSL luminance transforms preserve hue and saturation. Recover each channel
// from its distance to the old lightness using the ratio of the two chromas.
function luminance(rgb: number[], factor: number, offset: number) {
  const old = (Math.min(...rgb) + Math.max(...rgb)) / 2
  const next = clamp(old * factor + offset)
  const chroma = Math.min(old, 1 - old)
  return rgb.map(c => next + (chroma ? (c - old) * Math.min(next, 1 - next) / chroma : 0))
}
const linear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
const srgb = (c: number) => c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055

export function fill(node: Xml | undefined, theme: Theme, reference?: string): string | undefined {
  return colourValue(node, theme.colors, reference)
}
function colourValue(node: Xml | undefined, colors: Map<string, string>, reference?: string): string | undefined {
  const c = (child(node, 'solidFill') ?? node)?.children.find(c => ['srgbClr','sysClr','schemeClr','prstClr'].includes(c.tag))
  if (!c) return
  let base = c.attrs.lastClr ?? c.attrs.val ?? ''
  if (c.tag === 'schemeClr') base = (base === 'phClr' ? reference : colors.get(base)) ?? ''
  if (c.tag === 'prstClr') {
    const key = base.replace(/^dk/, 'dark').replace(/^lt/, 'light').replace(/^med(?=[A-Z])/, 'medium').toLowerCase()
    base = Object.hasOwn(presetColours, key) ? presetColours[key]! : ''
  }
  base = base.replace(/^#/, '')
  let rgb: number[]
  let alpha = 1
  if (/^[a-f\d]{6}$/i.test(base)) rgb = base.match(/../g)!.map(h => parseInt(h, 16) / 255)
  else {
    const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(base)
    if (!rgba) return
    rgb = rgba.slice(1, 4).map(v => Number(v) / 255)
    alpha = Number(rgba[4])
  }
  for (const mod of c.children) {
    const value = fraction(mod.attrs.val)
    if (mod.tag === 'alpha') alpha = clamp(value)
    if (mod.tag === 'lumMod') rgb = luminance(rgb, value, 0)
    if (mod.tag === 'lumOff') rgb = luminance(rgb, 1, value)
    if (mod.tag === 'shade' || mod.tag === 'tint') {
      rgb = rgb.map(v => srgb(linear(v) * clamp(value) + (mod.tag === 'tint' ? 1 - clamp(value) : 0)))
    }
  }
  const channels = rgb.map(v => Math.round(clamp(v) * 255))
  return alpha < 1 ? `rgba(${channels.join(', ')}, ${alpha})`
    : '#' + channels.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase()
}

export function gradient(paint: Xml, theme: Theme, reference?: string) {
  const stops = children(child(paint, 'gsLst'), 'gs').flatMap(stop => {
    const color = fill(stop, theme, reference)
    return color ? [color + ' ' + Number((100 * fraction(stop.attrs.pos)).toFixed(4)) + '%'] : []
  })
  if (!stops.length) return ''
  if (stops.length === 1) stops.push(stops[0]!)
  const angle = Number(child(paint, 'lin')?.attrs.ang ?? 0) / 60000
  const css = child(paint, 'path') ? 'radial-gradient(ellipse, ' : `linear-gradient(${90 + (Number.isFinite(angle) ? angle : 0)}deg, `
  return css + stops.join(', ') + ')'
}

export function background(props: Xml | undefined, theme: Theme, inherited?: Xml, reference?: string) {
  const paint = props?.children.find(c => c.tag.endsWith('Fill')) ?? inherited
  if (paint?.tag === 'noFill') return 'background-color:transparent'
  if (paint?.tag === 'gradFill') {
    const image = gradient(paint, theme, reference)
    return image ? 'background-image:' + image : ''
  }
  const color = fill(paint, theme, reference) ?? (inherited || !props ? reference : undefined)
  return color ? 'background-color:' + color : ''
}
