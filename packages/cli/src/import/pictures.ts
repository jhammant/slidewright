import { escape, imageExtension, type ImportAsset } from './deck'
import { child, descendant, type PresentationPackage, type Xml } from './package'
import { sanitizeSvg } from './svg'
import { fraction } from './colours'

export class Pictures {
  private names = new Map<string, string>()
  constructor(private pkg: PresentationPackage, private assets: ImportAsset[]) {}
  private asset(part?: string) {
    if (!part) return
    const existing = this.names.get(part)
    if (existing) return existing
    const ext = imageExtension(part)
    let bytes = this.pkg.bytes(part)
    if (ext === 'svg' && bytes) bytes = sanitizeSvg(bytes)
    if (!ext || !bytes?.length) return
    const name = 'image-' + (this.names.size + 1) + '.' + ext
    this.names.set(part, name)
    this.assets.push({ name, bytes })
    return name
  }
  render(shape: Xml, path: string, style: string, warn: (message: string) => void) {
    const paint = child(shape, 'blipFill'), blip = child(paint, 'blip')
    const embedded = (node?: Xml) => {
      const id = Object.entries(node?.attrs ?? {}).find(([key]) => key.endsWith(':embed'))?.[1]
      return id && this.pkg.rels(path).get(id)?.path
    }
    const vector = embedded(descendant(blip, 'svgBlip'))
    let name = vector && imageExtension(vector) === 'svg' ? this.asset(vector) : undefined
    if (!name) {
      name = this.asset(embedded(blip))
      if (vector && name) warn('A damaged SVG was replaced by its picture preview.')
    }
    if (!name) return
    const alt = escape(descendant(shape, 'cNvPr')?.attrs.descr ?? '')
    const image = `src="assets/${name}" alt="${alt}"`
    const crop = child(paint, 'srcRect')
    if (!crop) return `<img class="shape" style="${escape(style)}" ${image}>`
    const [l, t, r, b] = ['l','t','r','b'].map(key => fraction(crop.attrs[key])) as [number, number, number, number]
    const w = 1 - l - r, h = 1 - t - b
    if (w <= 0 || h <= 0) return `<img class="shape" style="${escape(style)}" ${image}>`
    const percent = (v: number) => Number((100 * v).toFixed(5)) + '%'
    const cropStyle = `position:absolute;left:${percent(-l/w)};top:${percent(-t/h)};width:${percent(1/w)};height:${percent(1/h)};max-width:none;max-height:none`
    return `<div class="shape" style="${escape(style)};overflow:hidden"><img style="${cropStyle}" ${image}></div>`
  }
}
