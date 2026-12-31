export const BROWSE_IPC = Object.freeze({
  connections: 'storage-workbench:browse-connections',
  open: 'storage-workbench:browse-open',
  list: 'storage-workbench:browse-list',
  search: 'storage-workbench:browse-search',
  cancelSearch: 'storage-workbench:browse-cancel-search',
  close: 'storage-workbench:browse-close',
})

export interface BrowseEntry {
  readonly name: string
  readonly objectName: string
  readonly type?: 'directory'
  readonly size?: number
  readonly lastModified?: string
}

export interface BrowsePage {
  readonly entries: readonly BrowseEntry[]
  readonly nextCursor: string | null
}

export interface BrowseLocation {
  readonly bucket: string
  readonly rawPath: string
}

export interface BrowseSearchRequest {
  readonly sessionId: string
  readonly searchId: string
  readonly location: BrowseLocation
  readonly query: string
  readonly cursor: string | null
  readonly maxScanned?: number
}

export interface BrowseSearchPage {
  readonly entries: readonly BrowseEntry[]
  readonly scannedCount: number
  readonly nextCursor: string | null
  readonly aborted: boolean
}

export interface BrowseBridge {
  connections(): Promise<readonly import('../../../src/common/storage-connection').S3StorageConnection[]>
  open(connectionId: string, revision: string): Promise<string>
  list(sessionId: string, location: BrowseLocation, cursor: string | null, pageSize: number): Promise<BrowsePage>
  search(request: BrowseSearchRequest): Promise<BrowseSearchPage>
  cancelSearch(sessionId: string, searchId: string): Promise<void>
  close(sessionId: string): Promise<void>
}

declare global {
  interface Window { workbenchBrowse: BrowseBridge }
}
