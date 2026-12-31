import { createMainFrameGuard } from './browse-handler'
import type { BrowseEvent, BrowseOwner } from './browse-handler'
import type { LocalRootRegistry } from './local-roots'

const ALLOWED = new Set(['FORBIDDEN', 'INVALID_LOCAL_ROOT', 'LOCAL_ROOT_NOT_FOUND', 'LOCAL_ROOT_NOT_DIRECTORY',
  'LOCAL_ROOT_ACCESS_DENIED', 'LOCAL_ROOT_OUTSIDE_SCOPE', 'LOCAL_ROOT_INVALID_CURSOR',
  'LOCAL_ROOT_OVERLAP', 'LOCAL_ROOT_LIMIT', 'LOCAL_ROOT_STORE_UNAVAILABLE', 'LOCAL_ROOT_STORE_WRITE_FAILED',
  'DEFAULT_DOWNLOAD_DIR_UNSET'])

export interface LocalRootPicker {
  pick(): Promise<string | null>
  pickUpload?(mode: 'files' | 'directory'): Promise<readonly string[] | null>
  pickDownloadDir?(): Promise<string | null>
}

export function createLocalRootHandlers(registry: LocalRootRegistry, picker: LocalRootPicker,
  getOwner: () => BrowseOwner | null, documentUrl: string) {
  const owner = createMainFrameGuard(getOwner, documentUrl)
  const run = async <Value>(event: BrowseEvent, action: () => Promise<Value> | Value) => {
    try {
      owner(event)
      return { success: true as const, value: await action() }
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      return { success: false as const, error: ALLOWED.has(code) ? code : 'LOCAL_ROOT_STORE_UNAVAILABLE' }
    }
  }
  return {
    list: (event: BrowseEvent) => run(event, () => registry.snapshot()),
    pick: (event: BrowseEvent) => run(event, async () => {
      const selected = await picker.pick()
      if (!selected) return null
      return registry.add({ path: selected })
    }),
    pickUpload: (event: BrowseEvent, request: unknown) => run(event, async () => {
      const req = request as { mode?: unknown }
      const mode = req?.mode === 'directory' ? 'directory' : 'files'
      const paths = picker.pickUpload ? await picker.pickUpload(mode) : null
      if (!paths || !paths.length) return null
      return registry.authorizeSessionPaths({ paths, access: 'read' })
    }),
    pickDownloadDir: (event: BrowseEvent) => run(event, async () => {
      const selected = picker.pickDownloadDir ? await picker.pickDownloadDir() : await picker.pick()
      if (!selected) return null
      return registry.authorizeSessionPaths({ paths: [selected], access: 'write' })
    }),
    pickDefaultDownloadDir: (event: BrowseEvent) => run(event, async () => {
      const selected = picker.pickDownloadDir ? await picker.pickDownloadDir() : await picker.pick()
      if (!selected) return null
      registry.setDefaultDownloadDir({ path: selected })
      return registry.snapshot()
    }),
    setDefaultDownloadDir: (event: BrowseEvent, request: unknown) => run(event, () => {
      registry.setDefaultDownloadDir(request)
      return registry.snapshot()
    }),
    authorizeDefaultDownload: (event: BrowseEvent) => run(event, () => registry.authorizeDefaultDownloadDir()),
    authorizePaths: (event: BrowseEvent, request: unknown) => run(event, () => registry.authorizeSessionPaths(request)),
    add: (event: BrowseEvent, request: unknown) => run(event, () => registry.add(request)),
    remove: (event: BrowseEvent, request: unknown) => run(event, () => {
      registry.remove(request)
      return registry.snapshot()
    }),
    verify: (event: BrowseEvent, request: unknown) => run(event, () => registry.verify(request)),
    listEntries: (event: BrowseEvent, request: unknown) => run(event, () => registry.listEntries(request)),
    resolvePreviewFile: (event: BrowseEvent, request: unknown) => run(event, () => registry.resolvePreviewFile(request)),
  }
}
