/** A camera element in deck markup: `<div data-camera …>`. */
export function hasCameraElement(source: string) {
  return /<[a-z][a-z0-9-]*\s(?:[^>]*\s)?data-camera(?=[\s=>/])/i.test(source)
}
