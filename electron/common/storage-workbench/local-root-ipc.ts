export const LOCAL_ROOT_IPC = Object.freeze({
  list: 'storage-workbench:list-local-roots',
  pick: 'storage-workbench:pick-local-root',
  pickUpload: 'storage-workbench:pick-local-upload',
  pickDownloadDir: 'storage-workbench:pick-local-download-dir',
  pickDefaultDownloadDir: 'storage-workbench:pick-default-download-dir',
  setDefaultDownloadDir: 'storage-workbench:set-default-download-dir',
  authorizeDefaultDownload: 'storage-workbench:authorize-default-download',
  authorizePaths: 'storage-workbench:authorize-local-paths',
  add: 'storage-workbench:add-local-root',
  remove: 'storage-workbench:remove-local-root',
  verify: 'storage-workbench:verify-local-root',
  listEntries: 'storage-workbench:list-local-root-entries',
  resolvePreviewFile: 'storage-workbench:resolve-local-preview-file',
})

export type SessionGrantSelection =
  | { readonly kind: 'directory' }
  | { readonly kind: 'file'; readonly sourceName: string; readonly destinationName: string }
  | { readonly kind: 'items'; readonly items: readonly { readonly name: string; readonly kind: 'file' | 'directory' }[] }

export interface SessionLocalGrantView {
  readonly grantId: string
  readonly access: 'read' | 'write'
  readonly basePath: string
  readonly label: string
  readonly selection: SessionGrantSelection
  readonly grantedAt: number
}

export interface LocalRootEntryView {
  readonly name: string
  readonly relativePath: string
  readonly type?: 'directory'
  readonly size?: number
  readonly lastModified?: string
}

export interface LocalRootEntriesPage {
  readonly generation: number
  readonly entries: readonly LocalRootEntryView[]
  readonly nextCursor: string | null
}

export interface LocalRootListEntriesRequest {
  readonly rootId: string
  readonly relativePath: string
  readonly cursor: string | null
  readonly pageSize: number
}

export interface LocalRootPreviewFileRequest {
  readonly rootId: string
  readonly relativePath: string
}

export interface LocalRootPreviewFileView {
  readonly name: string
  readonly fileUrl: string
  readonly size: number
}

export interface LocalRootView {
  readonly id: string
  readonly path: string
  readonly label: string
  readonly addedAt: number
  readonly verifiedAt: number
  readonly readable: boolean
  readonly writable: boolean
}

export interface LocalRootSnapshotView {
  readonly generation: number
  readonly platform: string
  readonly takenAt: number
  readonly roots: readonly LocalRootView[]
  readonly defaultDownloadDir?: string | null
}

export type LocalRootResult<Value> =
  | { readonly success: true; readonly value: Value }
  | { readonly success: false; readonly error: string }

export interface LocalRootBridge {
  list(): Promise<LocalRootResult<LocalRootSnapshotView>>
  pick(): Promise<LocalRootResult<LocalRootView | null>>
  pickUpload(request: { mode: 'files' | 'directory' }): Promise<LocalRootResult<SessionLocalGrantView | null>>
  pickDownloadDir(): Promise<LocalRootResult<SessionLocalGrantView | null>>
  pickDefaultDownloadDir(): Promise<LocalRootResult<LocalRootSnapshotView | null>>
  setDefaultDownloadDir(request: { path: string | null }): Promise<LocalRootResult<LocalRootSnapshotView>>
  authorizeDefaultDownload(): Promise<LocalRootResult<SessionLocalGrantView>>
  authorizePaths(request: { paths: readonly string[]; access: 'read' | 'write' }): Promise<LocalRootResult<SessionLocalGrantView>>
  extractDropPaths?: (files: FileList | readonly File[]) => readonly string[]
  add(request: { path: string; label?: string }): Promise<LocalRootResult<LocalRootView>>
  remove(request: { id: string }): Promise<LocalRootResult<LocalRootSnapshotView>>
  verify(request: { id: string }): Promise<LocalRootResult<LocalRootView>>
  listEntries(request: LocalRootListEntriesRequest): Promise<LocalRootResult<LocalRootEntriesPage>>
  resolvePreviewFile(request: LocalRootPreviewFileRequest): Promise<LocalRootResult<LocalRootPreviewFileView>>
}

declare global {
  interface Window { workbenchLocalRoots: LocalRootBridge }
}
