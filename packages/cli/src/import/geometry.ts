import { child, children, type Xml } from './package'
import { fill, gradient, type Theme } from './colours'

export const tree = (root?: Xml) => child(child(root, 'cSld'), 'spTree')
export const placeholder = (s?: Xml) => child(child(s?.children.find(n => n.tag.startsWith('nv')), 'nvPr'), 'ph')
const xfrm = (s?: Xml) => child(child(s, 'spPr') ?? child(s, 'grpSpPr'), 'xfrm') ?? child(s, 'xfrm')
export function inheritedTransform(shape: Xml, layout?: Xml, master?: Xml) {
  const transforms = [xfrm(shape), xfrm(layout), xfrm(master)].filter((t): t is Xml => !!t)
  const first = transforms[0]
  if (!first || transforms.length === 1) return first
  // Offset and extent can be overridden independently on a placeholder.
  return { ...first, children: transforms.flatMap(t => t.children) }
}
export function matchPlaceholder(root: Xml | undefined, ph: Xml | undefined, master = false) {
  if (!ph) return
  const shapes = children(tree(root), 'sp')
  const type = ph.attrs.type ?? 'obj'
  if (!master) {
    const index = shapes.find(s => (placeholder(s)?.attrs.idx ?? '0') === (ph.attrs.idx ?? '0') && placeholder(s))
    if (index) return index
  }
  const group = (type: string) => type === 'ctrTitle' ? 'title' : ['obj','subTitle','chart','tbl','pic'].includes(type) ? 'body' : type
  return shapes.find(s => placeholder(s) && group(placeholder(s)!.attrs.type ?? 'obj') === group(type))
}
export function num(node: Pick<Xml, 'attrs'> | undefined, key: string, fallback = 0) {
  const raw = node?.attrs[key]
  return raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : fallback
}
export const px = (n: number) => Number(n.toFixed(3)) + 'px'
const isOn = (v?: string) => v === '1' || v === 'true'

export function bounds(transform: Xml | undefined, scale: number) {
  const off = child(transform, 'off'), ext = child(transform, 'ext')
  const width = num(ext, 'cx', 320 / scale), height = num(ext, 'cy', 100 / scale)
  const rotate = num(transform, 'rot') / 60000
  let css = `left:${px(num(off, 'x') * scale)};top:${px(num(off, 'y') * scale)};width:${px(width * scale)};height:${px(height * scale)}`
  if (rotate || isOn(transform?.attrs.flipH) || isOn(transform?.attrs.flipV)) {
    css += `;transform:rotate(${rotate}deg) scale(${isOn(transform?.attrs.flipH) ? -1 : 1},${isOn(transform?.attrs.flipV) ? -1 : 1})`
  }
  return { css, width, height, y: num(off, 'y') * scale }
}

export function groupMapping(transform: Xml | undefined, box: ReturnType<typeof bounds>, scale: number) {
  const off = child(transform, 'chOff'), ext = child(transform, 'chExt')
  const sx = box.width / (num(ext, 'cx') || box.width || 1)
  const sy = box.height / (num(ext, 'cy') || box.height || 1)
  const x = -num(off, 'x') * scale, y = -num(off, 'y') * scale
  return { sy, y, css: `transform-origin:0 0;transform:scale(${sx},${sy}) translate(${px(x)},${px(y)})` }
}

export function corners(props: Xml | undefined, width: number, height: number) {
  const geom = child(props, 'prstGeom')
  if (geom?.attrs.prst === 'ellipse') return 'border-radius:50%'
  if (geom?.attrs.prst !== 'roundRect') return ''
  const formula = children(child(geom, 'avLst'), 'gd').find(g => g.attrs.name === 'adj')?.attrs.fmla
  const adjust = Number(/^val\s+(-?\d+)$/.exec(formula ?? '')?.[1] ?? 16667)
  return 'border-radius:' + px(Math.min(width, height) * Math.max(0, Math.min(50000, adjust)) / 100000)
}

export function outline(chain: (Xml | undefined)[], theme: Theme, scale: number, connector: boolean) {
  const declarations = chain.map(s => ({ line: child(child(s, 'spPr'), 'ln'), ref: child(child(s, 'style'), 'lnRef') }))
  // A nearer placeholder declaration takes precedence over a layout or master stroke.
  const local = declarations.find(d => d.line || d.ref)?.line
  const ref = declarations.find(d => d.ref)?.ref
  const idx = num(ref, 'idx')
  const themed = idx > 0 ? theme.lines?.children[idx - 1] : undefined
  const paint = local?.children.find(c => c.tag.endsWith('Fill'))
  const themePaint = themed?.children.find(c => c.tag.endsWith('Fill'))
  const source = paint ?? themePaint
  const property = connector ? 'border-top' : 'border'
  if (source?.tag === 'noFill') return property + ':none'
  const refColor = idx > 0 ? fill(ref, theme) : undefined
  const image = source?.tag === 'gradFill' ? gradient(source, theme, refColor) : ''
  const color = paint ? (paint.tag === 'solidFill' ? fill(paint, theme, refColor) : undefined) : refColor
  if (!color && !image) return ''
  const width = num(local, 'w', num(themed, 'w', 12700)) * scale
  const dash = (child(local, 'prstDash') ?? child(themed, 'prstDash'))?.attrs.val ?? 'solid'
  const pattern = /^(dot|sysDot)$/i.test(dash) ? 'dotted' : /dash/i.test(dash) ? 'dashed' : 'solid'
  const border = property + ':' + px(width) + ' ' + pattern + ' ' + (color ?? 'transparent')
  return image ? border + ';border-image:' + image + ' 1' : border
}

export function effects(props: Xml | undefined, inherited: Xml | undefined, theme: Theme, scale: number, warn: (s: string) => void, reference?: string) {
  // An explicitly empty list suppresses every inherited effect.
  const list = (node?: Xml) => node?.children.find(n => n.tag === 'effectLst' || n.tag === 'effectDag')
  const shadows: string[] = []
  for (const effect of (list(props) ?? list(inherited))?.children ?? []) {
    if (effect.tag === 'extLst') continue
    if (effect.tag !== 'outerShdw') { warn('A visual effect was left out.'); continue }
    const distance = num(effect, 'dist') * scale, angle = num(effect, 'dir') * Math.PI / 10800000
    shadows.push([px(distance * Math.cos(angle)), px(distance * Math.sin(angle)),
      px(num(effect, 'blurRad') * scale), fill(effect, theme, reference) ?? '#000000'].join(' '))
  }
  return shadows.length ? 'box-shadow:' + shadows.join(', ') : ''
}
