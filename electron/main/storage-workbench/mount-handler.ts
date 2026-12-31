import { createMainFrameGuard, type BrowseEvent, type BrowseOwner } from './browse-handler'
import { MountService, MountServiceError } from './mount-service'
import type { MountActionRequest, MountResult, SaveMountRequest } from '../../common/storage-workbench/mount-ipc'

const ALLOWED_CODES = new Set([
  'FORBIDDEN',
  'INVALID_MOUNT_REQUEST',
  'MOUNT_STORE_UNAVAILABLE',
  'MOUNT_NOT_FOUND',
  'MOUNT_BUSY',
  'MOUNT_NOT_ACTIVE',
  'MOUNT_POINT_OCCUPIED',
  'MOUNT_POINT_NOT_EMPTY',
  'CONNECTION_UNAVAILABLE',
  'SCOPE_DENIED',
  'WINFSP_UNAVAILABLE',
  'RCLONE_UNAVAILABLE',
  'DRIVE_DISCOVERY_UNAVAILABLE',
  'MOUNT_START_FAILED',
  'MOUNT_UNMOUNT_FAILED',
  'MOUNT_HAS_DIRTY_UPLOADS',
  'MOUNT_OWNERSHIP_UNVERIFIED',
])

function failResult(error: unknown, fallback: string): { readonly success: false; readonly error: string; readonly detail?: string } {
  if (error instanceof MountServiceError) {
    return {
      success: false,
      error: ALLOWED_CODES.has(error.code) ? error.code : fallback,
      ...(error.detail ? { detail: error.detail } : {}),
    }
  }
  const msg = error instanceof Error ? error.message : ''
  return {
    success: false,
    error: ALLOWED_CODES.has(msg) ? msg : fallback,
  }
}

export function createMountHandlers(
  service: MountService,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
  options?: {
    readonly openPath?: (targetPath: string) => Promise<string>
    readonly pickDirectory?: () => Promise<string | null>
  },
) {
  const checkOwner = createMainFrameGuard(getOwner, documentUrl)

  const runSync = <Value>(event: BrowseEvent, action: () => Value, fallback: string): MountResult<Value> => {
    try {
      checkOwner(event)
      return { success: true, value: action() }
    } catch (error) {
      return failResult(error, fallback)
    }
  }

  const runAsync = async <Value>(event: BrowseEvent, action: () => Promise<Value>, fallback: string): Promise<MountResult<Value>> => {
    try {
      checkOwner(event)
      return { success: true, value: await action() }
    } catch (error) {
      return failResult(error, fallback)
    }
  }

  return {
    list: (event: BrowseEvent) => runAsync(event, () => service.list(), 'MOUNT_STORE_UNAVAILABLE'),
    save: (event: BrowseEvent, request: unknown) => runSync(event, () => service.save(request as SaveMountRequest), 'INVALID_MOUNT_REQUEST'),
    remove: (event: BrowseEvent, request: unknown) => runSync(event, () => {
      const id = request && typeof request === 'object' ? (request as { id?: unknown }).id : null
      if (typeof id !== 'string' || !id) throw new MountServiceError('INVALID_MOUNT_REQUEST')
      service.remove(id)
    }, 'MOUNT_NOT_FOUND'),
    mount: (event: BrowseEvent, request: unknown) => runAsync(event, async () => {
      const id = request && typeof request === 'object' ? (request as { id?: unknown }).id : null
      if (typeof id !== 'string' || !id) throw new MountServiceError('INVALID_MOUNT_REQUEST')
      return await service.mount(id)
    }, 'MOUNT_START_FAILED'),
    unmount: (event: BrowseEvent, request: unknown) => runAsync(event, async () => {
      const rec = request && typeof request === 'object' ? (request as MountActionRequest) : null
      if (!rec || typeof rec.id !== 'string' || !rec.id) throw new MountServiceError('INVALID_MOUNT_REQUEST')
      return await service.unmount(rec.id, { confirmDiscardDirty: Boolean(rec.confirmDiscardDirty) })
    }, 'MOUNT_UNMOUNT_FAILED'),
    refreshVfs: (event: BrowseEvent, request: unknown) => runAsync(event, async () => {
      const rec = request && typeof request === 'object' ? (request as MountActionRequest) : null
      if (!rec || typeof rec.id !== 'string' || !rec.id) throw new MountServiceError('INVALID_MOUNT_REQUEST')
      return await service.refreshVfs(rec.id, typeof rec.dir === 'string' ? rec.dir : '')
    }, 'MOUNT_UNMOUNT_FAILED'),
    openInExplorer: (event: BrowseEvent, request: unknown) => runAsync(event, async () => {
      const rec = request && typeof request === 'object' ? (request as { id?: unknown }) : null
      if (!rec || typeof rec.id !== 'string' || !rec.id) throw new MountServiceError('INVALID_MOUNT_REQUEST')
      const snapshot = await service.list()
      const found = snapshot.entries.find(item => item.config.id === rec.id)
      if (!found) throw new MountServiceError('MOUNT_NOT_FOUND')
      if (found.status !== 'mounted') throw new MountServiceError('MOUNT_NOT_ACTIVE')
      if (!options?.openPath) throw new MountServiceError('MOUNT_STORE_UNAVAILABLE')
      const rawPoint = found.config.mountPoint
      const target = process.platform === 'win32' && /^[A-Za-z]:$/.test(rawPoint) ? `${rawPoint}\\` : rawPoint
      const errText = await options.openPath(target)
      if (errText) throw new MountServiceError('MOUNT_NOT_ACTIVE', errText)
    }, 'MOUNT_NOT_ACTIVE'),
    pickDirectory: (event: BrowseEvent) => runAsync(event, async () => {
      if (!options?.pickDirectory) return null
      return await options.pickDirectory()
    }, 'INVALID_MOUNT_REQUEST'),
    drives: (event: BrowseEvent) => runAsync(event, () => service.getEnvironmentSnapshot(), 'DRIVE_DISCOVERY_UNAVAILABLE'),
  }
}
