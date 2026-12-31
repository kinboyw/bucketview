export const BOOKMARK_IPC = Object.freeze({
  list: 'storage-workbench:list-bookmarks',
  toggle: 'storage-workbench:toggle-bookmark',
  remove: 'storage-workbench:remove-bookmark',
})

export type BookmarkTargetKind = 'connection' | 'localRoot'

export interface PathBookmarkView {
  readonly id: string
  readonly targetKind: BookmarkTargetKind
  readonly targetId: string
  readonly bucket: string
  readonly prefix: string
  readonly label: string
  readonly createdAt: number
}

export interface ToggleBookmarkRequest {
  readonly targetKind: BookmarkTargetKind
  readonly targetId: string
  readonly bucket: string
  readonly prefix: string
  readonly label?: string
}

export interface ToggleBookmarkResponse {
  readonly added: boolean
  readonly bookmark: PathBookmarkView | null
  readonly items: readonly PathBookmarkView[]
}

export type BookmarkResult<Value> =
  | { readonly success: true; readonly value: Value }
  | { readonly success: false; readonly error: string }

export interface BookmarkBridge {
  list(): Promise<BookmarkResult<readonly PathBookmarkView[]>>
  toggle(request: ToggleBookmarkRequest): Promise<BookmarkResult<ToggleBookmarkResponse>>
  remove(request: { readonly id: string }): Promise<BookmarkResult<readonly PathBookmarkView[]>>
}

declare global {
  interface Window {
    workbenchBookmarks: BookmarkBridge
  }
}
