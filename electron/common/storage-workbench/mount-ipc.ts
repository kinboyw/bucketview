export const MOUNT_IPC = Object.freeze({
  list: 'storage-workbench:mount-list',
  save: 'storage-workbench:mount-save',
  remove: 'storage-workbench:mount-remove',
  mount: 'storage-workbench:mount-start',
  unmount: 'storage-workbench:mount-stop',
  refreshVfs: 'storage-workbench:mount-refresh-vfs',
  openInExplorer: 'storage-workbench:mount-open-explorer',
  pickDirectory: 'storage-workbench:mount-pick-dir',
  drives: 'storage-workbench:mount-drives',
  changed: 'storage-workbench:mount-changed',
})

export type VfsCacheMode = 'off' | 'minimal' | 'writes' | 'full'

export type MountRuntimeStatus =
  | 'unmounted'
  | 'mounting'
  | 'mounted'
  | 'unmounting'
  | 'needsAttention'
  | 'error'

export interface MountTargetConfig {
  readonly id: string
  readonly name: string
  readonly connectionId: string
  readonly bucket: string
  readonly pathPrefix: string
  readonly mountPoint: string
  readonly vfsCacheMode: VfsCacheMode
  readonly cacheDir: string | null
  readonly readOnly: boolean
  readonly autoMount: boolean
  readonly nodeId: 'local-desktop'
  readonly createdAt: string
  readonly updatedAt: string
}

export interface MountVfsStats {
  readonly uploadsInProgress: number
  readonly uploadsQueued: number
  readonly bytesUsed: number
  readonly diskCacheFiles: number
}

export interface MountRefreshStatus {
  readonly at: string
  readonly dir: string
  readonly ok: boolean
  readonly message: string | null
}

export interface MountEntryView {
  readonly config: MountTargetConfig
  readonly status: MountRuntimeStatus
  readonly effectiveReadOnly: boolean
  readonly pid: number | null
  readonly rcPort: number | null
  readonly statusNote: string | null
  readonly vfsStats: MountVfsStats | null
  readonly lastRefresh: MountRefreshStatus | null
}

export interface MountEnvironmentSnapshot {
  readonly platform: 'win32' | 'posix'
  readonly driveStatus: 'complete' | 'unavailable'
  readonly usedLetters: readonly string[]
  readonly availableLetters: readonly string[]
  readonly winfspInstalled: boolean
  readonly fuseDriverLabel?: string
  readonly defaultMountRoot?: string
  readonly nodeId: 'local-desktop'
}

export interface SaveMountRequest {
  readonly id?: string
  readonly name?: string
  readonly connectionId: string
  readonly bucket: string
  readonly pathPrefix?: string
  readonly mountPoint: string
  readonly vfsCacheMode?: VfsCacheMode
  readonly cacheDir?: string | null
  readonly readOnly?: boolean
  readonly autoMount?: boolean
}

export interface MountActionRequest {
  readonly id: string
  readonly confirmDiscardDirty?: boolean
  readonly dir?: string
}

export type MountResult<Value> =
  | { readonly success: true; readonly value: Value }
  | { readonly success: false; readonly error: string; readonly detail?: string }

export interface MountListResponse {
  readonly entries: readonly MountEntryView[]
  readonly environment: MountEnvironmentSnapshot
}

export interface MountBridge {
  list(): Promise<MountResult<MountListResponse>>
  save(request: SaveMountRequest): Promise<MountResult<MountEntryView>>
  remove(request: { readonly id: string }): Promise<MountResult<void>>
  mount(request: { readonly id: string }): Promise<MountResult<MountEntryView>>
  unmount(request: { readonly id: string; readonly confirmDiscardDirty?: boolean }): Promise<MountResult<MountEntryView>>
  refreshVfs(request: { readonly id: string; readonly dir?: string }): Promise<MountResult<MountEntryView>>
  openInExplorer(request: { readonly id: string }): Promise<MountResult<void>>
  pickDirectory(): Promise<MountResult<string | null>>
  drives(): Promise<MountResult<MountEnvironmentSnapshot>>
  onChanged(listener: (mountId: string) => void): () => void
}

declare global {
  interface Window { workbenchMounts: MountBridge }
}
