/** A native menu, window close, or deck switch can arrive before a focused editor blurs. */
let finishStage: (() => Promise<void>) | undefined
export function registerStageEditor(finish: () => Promise<void>) {
  finishStage = finish
  return () => { if (finishStage === finish) finishStage = undefined }
}
export async function finishEdits() {
  const field = document.activeElement
  if (field instanceof HTMLElement && field.matches('input,textarea,[contenteditable]')) field.blur()
  await finishStage?.()
}
