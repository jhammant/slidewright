export class WorkflowConflict extends Error { constructor(directory: string) }
export function servicesDirectory(): string
export function workflowContents(appPath: string): { '.slidewright-owner': string; 'Info.plist': string; 'document.wflow': string }
export function serviceInstalled(appPath: string, directory: string): Promise<boolean>
export function installService(appPath: string, directory: string, refresh?: () => Promise<unknown>): Promise<void>
export function removeService(directory: string, refresh?: () => Promise<unknown>): Promise<void>
