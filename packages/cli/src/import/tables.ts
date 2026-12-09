import { child, children, type Xml } from './package'
import { background } from './colours'
import { bodyProperties, paragraphs, renderParagraph, type TextContext } from './text'

export function tableHtml(table: Xml, ctx: TextContext) {
  const rows = children(table, 'tr').map(row => children(row, 'tc').map(cell => {
    const style = background(child(cell, 'tcPr'), ctx.theme)
    const body = child(cell, 'txBody')
    const fit = child(body, 'bodyPr') && bodyProperties([body], ctx.scale, ctx.warn)
    const text = paragraphs(body, ctx, [], fit).map(p => renderParagraph(p)).join('')
    const content = fit ? `<div style="${fit.css}">${text}</div>` : text
    return `<td${style ? ' style="' + style + '"' : ''}>${content}</td>`
  }).join(''))
  return '<table>' + rows.map(row => '<tr>' + row + '</tr>').join('') + '</table>'
}
