import type { Connection, ListObjectsOptions, ListObjectsResponse, PreloadStorage } from '../../electron/preload/types';

export interface StorageBrowserTransport {
  open(connection: Connection): string;
  close(sessionId: string): void;
  list(sessionId: string, prefix: string, cursor: string | null, options: ListObjectsOptions): Promise<ListObjectsResponse>;
}

export function createStorageBrowserTransport(storage: Pick<PreloadStorage,
  'openBrowseSession' | 'closeBrowseSession' | 'listBrowseObjects'>): StorageBrowserTransport {
  return Object.freeze({
    open: (connection: Connection) => storage.openBrowseSession(connection),
    close: (sessionId: string) => storage.closeBrowseSession(sessionId),
    list: (sessionId: string, prefix: string, cursor: string | null, options: ListObjectsOptions) =>
      storage.listBrowseObjects(sessionId, prefix, cursor, options),
  });
}
