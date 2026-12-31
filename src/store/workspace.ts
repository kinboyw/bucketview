import { defineStore } from "pinia";
import type { ObjectInfo } from "../../electron/preload/types";
import { WorkspaceSession } from "../common/workspace-session";
import type { FileListWindow } from "../common/file-list-window";

export interface BrowserSnapshot {
  tableSource: ObjectInfo[];
  listWindow: FileListWindow<ObjectInfo>;
  currentDirectory: string;
  searchDirectory: string;
  breadcrumbDirectory: string[];
  searchKeyword: string;
  nextContinuationToken: string | null;
  paginationCurrent: number;
  paginationPageSize: number;
  listLoadedPages: number;
  listScrollTop: number;
  selectedRowKeys: (string | number)[];
  bucket: string;
  history: { path: string; bucket: string }[];
  historyIndex: number;
  cachedAt: number;
}

export const useWorkspaceStore = defineStore("workspace", {
  state: () => ({ session: new WorkspaceSession<BrowserSnapshot>() }),
});
