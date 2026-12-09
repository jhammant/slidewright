export function toolbarLayout(width: number) {
  const hidden: string[] = []
  if (width < 950) hidden.push('zoom', 'package')
  if (width < 845) hidden.push('text', 'image', 'addWithClaude', 'saveVersion')
  if (width < 740) hidden.push('export')
  return { labels: width >= 1080, hidden, history: width >= 1080 }
}
