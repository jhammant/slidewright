import { expect, it, vi } from 'vitest'
import { FocusedEdits } from '../src/main/focused-edits'

it('closes immediately with only a selection and requests no acknowledgement', async () => {
  const edits = new FocusedEdits()
  const request = vi.fn()

  await edits.finish(request, true)

  expect(request).not.toHaveBeenCalled()
})

it('bounds close even when the stage never acknowledges, and ignores a late acknowledgement', async () => {
  vi.useFakeTimers()
  try {
    const edits = new FocusedEdits()
    edits.set('stage', true)
    const request = vi.fn()
    let done = false
    const pending = edits.finish(request, true).then(() => { done = true })

    await vi.advanceTimersByTimeAsync(499)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await pending

    expect(done).toBe(true)
    edits.acknowledge(request.mock.calls[0]![0], 'Late acknowledgement')
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('keeps a dirty inspector field active when the stage blurs and flushes it before switching', async () => {
  const edits = new FocusedEdits()
  edits.set('field', true)
  edits.set('stage', false)
  const request = vi.fn((token: string) => edits.acknowledge(token))

  await edits.finish(request, false)
  edits.reset()
  await edits.finish(request, false)

  expect(request).toHaveBeenCalledTimes(1)
})

it('keeps the window open when the renderer reports a failed save', async () => {
  const edits = new FocusedEdits()
  edits.set('stage', true)

  const finish = edits.finish(token => edits.acknowledge(token, 'Disk full'), true)

  await expect(finish).rejects.toThrow('Disk full')
  expect(edits.hasDraft).toBe(true)
})
