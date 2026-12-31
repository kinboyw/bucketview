import type { DirectoryLocation } from '../common/directory-navigation';
import type { FoldedDirectoryHint } from '../common/directory-chain-fold';
import type { FileListWindow } from '../common/file-list-window';
import type { PaneSession } from '../common/workspace-session';
import type { PreviewItemView } from '../../electron/common/storage-workbench/run-ipc';
import type { S3DeletePreviewResponse, S3ExecuteDeleteResponse, S3HeadObjectResponse } from '../../electron/common/storage-workbench/s3-ops-ipc';

export type WorkbenchSection = 'files' | 'copy' | 'mounts';
export type TransferCenterTab = 'runs' | 'create' | 'templates';
export type RendererMode = 'existing' | 'tanstack';
export type SearchScopeMode = 'local' | 'remote';
export type CompareFilterMode = 'all' | 'onlySource' | 'different';
export type EntryDiffKind = 'onlySource' | 'different' | 'same' | 'onlyTarget';

export interface RemoteSearchState {
  status: 'idle' | 'scanning' | 'done' | 'error';
  query: string;
  requestId: string;
  entries: WorkbenchEntry[];
  scannedTotal: number;
  nextCursor: string | null;
  error: string;
}

export interface WorkbenchEntry {
  name: string;
  objectName: string;
  type?: 'directory';
  size: number;
  modified: string;
  bucket?: string;
}

export interface WorkbenchBrowserState {
  location: DirectoryLocation;
  window: FileListWindow<WorkbenchEntry>;
  selected: string[];
  search: string;
  scrollTop: number;
  history: DirectoryLocation[];
  historyIndex: number;
  sort: { key: 'name' | 'ext' | 'size' | 'modified' | null; direction: 'ascending' | 'descending' };
  foldedChains: Record<string, FoldedDirectoryHint>;
  searchMode?: SearchScopeMode;
  remoteSearch?: RemoteSearchState;
}

export type WorkbenchPane = PaneSession<WorkbenchBrowserState>;

export interface CopyDraftEndpoint {
  kind: 's3' | 'local';
  connectionId: string;
  bucket: string;
  prefix: string;
  localRootId: string;
  localSubpath: string;
  localGrantId?: string;
}

export interface CopySelectionItemDraft {
  name: string;
  kind: 'file' | 'directory';
}

export type TransferOperation = 'copy' | 'move' | 'sync';
export type TransferConflictPolicy = 'overwrite' | 'skipExisting' | 'updateNewer';

export interface CopyDraftOptions {
  transfers: number;
  bwlimitKbps: number | null;
  conflictPolicy: TransferConflictPolicy;
  includePatterns?: string[];
  excludePatterns?: string[];
}

export interface CopyDraft {
  operation: TransferOperation;
  source: CopyDraftEndpoint;
  destination: CopyDraftEndpoint;
  selection:
    | { kind: 'directory' }
    | { kind: 'file'; sourceName: string; destinationName: string }
    | { kind: 'items'; items: CopySelectionItemDraft[] };
  verification: 'default' | 'checksum' | 'readback';
  options: CopyDraftOptions;
}

export interface S3CreateFolderState {
  open: boolean;
  connectionId: string;
  expectedRevision: string;
  bucket: string;
  parentPrefix: string;
  folderName: string;
  submitting: boolean;
  error: string;
}

export interface S3DeleteModalState {
  open: boolean;
  connectionId: string;
  expectedRevision: string;
  bucket: string;
  parentPrefix: string;
  previewLoading: boolean;
  executeLoading: boolean;
  confirmed: boolean;
  error: string;
  preview: S3DeletePreviewResponse | null;
  result: S3ExecuteDeleteResponse | null;
}

export interface S3ShareModalState {
  open: boolean;
  connectionId: string;
  expectedRevision: string;
  connectionName: string;
  bucket: string;
  key: string;
  keys: string[];
  entryName: string;
  expiresInSeconds: number;
  disposition: 'inline' | 'attachment';
  loading: boolean;
  url: string;
  expiresAt: number;
  error: string;
}

export interface S3ObjectDetailModalState {
  open: boolean;
  connectionId: string;
  expectedRevision: string;
  connectionName: string;
  bucket: string;
  key: string;
  editable: boolean;
  loading: boolean;
  saving: boolean;
  error: string;
  saveError: string;
  editContentType: string;
  editCacheControl: string;
  editMetadataRows: { key: string; value: string }[];
  detail: S3HeadObjectResponse | null;
}

export interface S3RenameModalState {
  open: boolean;
  connectionId: string;
  expectedRevision: string;
  bucket: string;
  sourceKey: string;
  parentPrefix: string;
  originalName: string;
  newName: string;
  submitting: boolean;
  error: string;
}

export interface WorkbenchToastState {
  open: boolean;
  message: string;
  kind: 'success' | 'info' | 'error';
}

export interface ActivePreview {
  draftKey: string;
  previewId: string;
  action: TransferOperation;
  itemCount: number;
  totalBytes: number;
  deleteCount: number;
  overwriteCount: number;
  skipCount: number;
  emptySourceBlocked: boolean;
  completeness: 'complete' | 'incomplete';
  expiresAt: number;
  specDigest: string;
  items: readonly PreviewItemView[];
  truncated: boolean;
  parentRunId?: string | null;
}

export interface LegacyImportCandidate {
  key: string;
  selected: boolean;
  displayName: string;
  group: string;
  endpoint: string;
  region: string;
  useSSL: boolean;
  pathStyle: boolean;
  bucket: string;
  pathPrefix: string;
  accessKeyId: string;
  accessKeySecret: string;
  enabled: boolean;
  readonly: boolean;
  temporary: boolean;
  error: string | null;
}
