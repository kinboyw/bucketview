export const FILE_LIST_PAGE_SIZE = 200;
export const FILE_LIST_CACHE_LIMIT = 1000;
export const FILE_LIST_DOM_LIMIT = 200;
export const FILE_LIST_ROW_HEIGHT = 36;
export const FILE_LIST_CURSOR_LIMIT = 100;
export const FILE_SELECTION_LIMIT = 1000;

export interface FileListEntry {
  objectName: string;
  type?: string;
}

export type FilePageDirection = "reset" | "next" | "previous";
export interface FilePageRequest {
  readonly generation: number;
  readonly direction: FilePageDirection;
  readonly index: number;
  readonly cursor: string | null;
}

export interface FileListPage<Entry> {
  index: number;
  cursor: string | null;
  nextCursor: string | null;
  entries: Entry[];
}

export interface FileListWindow<Entry> {
  pages: FileListPage<Entry>[];
  checkpoints: { index: number; cursor: string | null }[];
  generation: number;
  pending: FilePageRequest | null;
  retryDirection: FilePageDirection | null;
  status: "idle" | "loading" | "partial" | "ready" | "error";
  errorCode: string | null;
}

export const fileEntryKey = (entry: FileListEntry): string => JSON.stringify([entry.type === "directory" ? "directory" : "file", entry.objectName]);

export function fileListViewport(length: number, scrollTop: number, height: number, rowHeight = FILE_LIST_ROW_HEIGHT) {
  const count = Math.min(FILE_LIST_DOM_LIMIT - 3, Math.max(1, Math.ceil(height / rowHeight) + 12));
  const start = Math.max(0, Math.min(Math.floor(scrollTop / rowHeight) - 6, length - count));
  const end = Math.min(length, start + count);
  return { start, end, before: start * rowHeight, after: (length - end) * rowHeight };
}

export const createFileListWindow = <Entry>(): FileListWindow<Entry> => ({
  pages: [], checkpoints: [], generation: 0, pending: null, retryDirection: null,
  status: "idle", errorCode: null,
});

export function fileListRows<Entry extends FileListEntry>(window: FileListWindow<Entry>): Entry[] {
  const unique = new Map<string, Entry>();
  for (const page of window.pages) for (const entry of page.entries) unique.set(fileEntryKey(entry), entry);
  return [...unique.values()];
}

export function previousFileCursor<Entry>(window: FileListWindow<Entry>) {
  const first = window.pages[0];
  return first ? window.checkpoints.find(checkpoint => checkpoint.index === first.index - 1) : undefined;
}

export const nextFileCursor = <Entry>(window: FileListWindow<Entry>): string | null => window.pages.at(-1)?.nextCursor ?? null;

export function beginFilePage<Entry>(window: FileListWindow<Entry>, direction: FilePageDirection): FilePageRequest | null {
  if (window.pending) return null;
  let index = 0;
  let cursor: string | null = null;
  if (direction === "next") {
    cursor = nextFileCursor(window);
    if (!cursor) return null;
    index = window.pages.at(-1)!.index + 1;
  } else if (direction === "previous") {
    const previous = previousFileCursor(window);
    if (!previous) return null;
    ({ index, cursor } = previous);
  }
  const request = Object.freeze({ generation: ++window.generation, direction, index, cursor });
  window.pending = request;
  window.retryDirection = direction;
  window.status = "loading";
  window.errorCode = null;
  return request;
}

export function failFilePage<Entry>(window: FileListWindow<Entry>, request: FilePageRequest, errorCode: string): boolean {
  if (window.pending !== request || window.generation !== request.generation) return false;
  window.pending = null;
  window.status = "error";
  window.errorCode = errorCode;
  return true;
}

export function cancelFilePage<Entry>(window: FileListWindow<Entry>): void {
  if (!window.pending) return;
  failFilePage(window, window.pending, "REQUEST_CANCELLED");
  window.generation += 1;
}

export function applyFilePage<Entry extends FileListEntry>(
  window: FileListWindow<Entry>, request: FilePageRequest, entries: Entry[], nextCursor: string | null,
): boolean {
  if (window.pending !== request || window.generation !== request.generation) return false;
  if (entries.length > 500 || entries.some(entry => !entry.objectName || (entry.type !== undefined && !["normal", "file", "directory"].includes(entry.type)))
    || (nextCursor !== null && (typeof nextCursor !== "string" || !nextCursor || nextCursor === request.cursor
      || (request.direction !== "reset" && window.checkpoints.some(checkpoint => checkpoint.index <= request.index && checkpoint.cursor === nextCursor))))) {
    failFilePage(window, request, "INVALID_FILE_PAGE");
    return false;
  }
  const unique = new Map(entries.map(entry => [fileEntryKey(entry), entry]));
  const page = { index: request.index, cursor: request.cursor, nextCursor, entries: [...unique.values()] };
  if (request.direction === "reset") {
    window.pages = [page];
    window.checkpoints = [];
  } else if (request.direction === "previous") window.pages.unshift(page);
  else window.pages.push(page);
  while (window.pages.reduce((total, cached) => total + cached.entries.length, 0) > FILE_LIST_CACHE_LIMIT || window.pages.length > FILE_LIST_CACHE_LIMIT / FILE_LIST_PAGE_SIZE) {
    if (request.direction === "previous") window.pages.pop();
    else window.pages.shift();
  }
  const remember = (index: number, cursor: string | null) => {
    window.checkpoints = window.checkpoints.filter(checkpoint => checkpoint.index !== index);
    window.checkpoints.push({ index, cursor });
  };
  remember(request.index, request.cursor);
  if (nextCursor) remember(request.index + 1, nextCursor);
  window.checkpoints.sort((first, second) => first.index - second.index);
  while (window.checkpoints.length > FILE_LIST_CURSOR_LIMIT) {
    if (request.direction === "previous") window.checkpoints.pop();
    else window.checkpoints.shift();
  }
  window.pending = null;
  window.retryDirection = null;
  window.status = nextFileCursor(window) ? "partial" : "ready";
  window.errorCode = null;
  return true;
}

export function mergeVisibleSelection(previous: readonly string[], visible: readonly FileListEntry[], selected: readonly string[]): string[] | null {
  const visibleKeys = new Set(visible.map(fileEntryKey));
  const keys = [...new Set([...previous.filter(key => !visibleKeys.has(key)), ...selected])];
  return keys.length <= FILE_SELECTION_LIMIT ? keys : null;
}
