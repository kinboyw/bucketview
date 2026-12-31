import type {
  CopyRunCursor,
  CopyRunDetail,
  CopyRunPage,
  CopyRunStats,
  RunLedgerFilter,
  RunLedgerPage,
} from './durable-copy'

export const RUN_IPC = Object.freeze({
  preview: 'storage-workbench:preview-copy',
  previewResume: 'storage-workbench:preview-resume-copy',
  start: 'storage-workbench:start-copy',
  cancel: 'storage-workbench:cancel-copy',
  get: 'storage-workbench:get-run',
  list: 'storage-workbench:list-runs',
  listLedger: 'storage-workbench:list-run-ledger',
  exportLedgerCsv: 'storage-workbench:export-run-ledger-csv',
  deleteRun: 'storage-workbench:delete-run',
  clearFinishedRuns: 'storage-workbench:clear-finished-runs',
  openDestination: 'storage-workbench:open-run-destination',
  exportDiagnostic: 'storage-workbench:export-run-diagnostic',
  changed: 'storage-workbench:run-changed',
})

export type RunResult<Value> =
  | { readonly success: true; readonly value: Value }
  | { readonly success: false; readonly error: string }

export interface PreviewItemView {
  readonly path: string
  readonly destinationPath: string
  readonly size: number
  readonly modTime: string | null
  readonly changeAction?: 'add' | 'update' | 'skip' | 'delete'
}

export type DiagnosticErrorCategory =
  | 'none'
  | 'permission'
  | 'scope'
  | 'network'
  | 'validation'
  | 'cancelled'
  | 'interrupted'
  | 'unknown'

export interface RunDiagnosticReport {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly runId: string
  readonly appVersion: string
  readonly engineVersion: string
  readonly operation: string
  readonly origin: string
  readonly status: string
  readonly errorCode: string | null
  readonly errorCategory: DiagnosticErrorCategory
  readonly sourceType: 's3' | 'local'
  readonly destinationType: 's3' | 'local'
  readonly timings: {
    readonly queueWaitMs: number | null
    readonly executionMs: number | null
    readonly totalMs: number | null
  }
  readonly stats: CopyRunStats | null
}

export interface RunPreviewPayload {
  readonly previewId: string
  readonly action: 'copy' | 'move' | 'sync'
  readonly itemCount: number
  readonly totalBytes: number
  readonly deleteCount: number
  readonly overwriteCount: number
  readonly skipCount: number
  readonly emptySourceBlocked: boolean
  readonly completeness: 'complete' | 'incomplete'
  readonly expiresAt: number
  readonly specDigest: string
  readonly items: readonly PreviewItemView[]
  readonly truncated: boolean
  readonly parentRunId?: string | null
  readonly specRequest?: unknown
}

export interface RunLedgerCsvExport {
  readonly fileName: string
  readonly rowCount: number
  readonly truncated: boolean
  readonly csv: string
}

export type OpenRunDestinationResult =
  | { readonly kind: 'local'; readonly opened: boolean }
  | { readonly kind: 's3'; readonly connectionId: string; readonly bucket: string; readonly prefix: string }

export interface RunBridge {
  preview(request: unknown): Promise<RunResult<RunPreviewPayload>>
  previewResume(request: { readonly runId: string; readonly conflictPolicy?: 'skipExisting' | 'updateNewer' | 'overwrite' }): Promise<RunResult<RunPreviewPayload>>
  start(request: { previewId: string; requestId: string }): Promise<RunResult<CopyRunDetail>>
  cancel(request: { runId: string }): Promise<RunResult<CopyRunDetail>>
  get(request: { runId: string }): Promise<RunResult<CopyRunDetail | null>>
  list(request: { limit?: number; cursor?: CopyRunCursor | null }): Promise<RunResult<CopyRunPage>>
  listLedger(request: { runId: string; filter?: RunLedgerFilter; query?: string; limit?: number; offset?: number }): Promise<RunResult<RunLedgerPage>>
  exportLedgerCsv(request: { runId: string; filter?: RunLedgerFilter; query?: string }): Promise<RunResult<RunLedgerCsvExport>>
  deleteRun(request: { runId: string }): Promise<RunResult<{ deleted: boolean }>>
  clearFinishedRuns(): Promise<RunResult<{ deletedCount: number }>>
  openDestination(request: { runId: string }): Promise<RunResult<OpenRunDestinationResult>>
  exportDiagnostic(request: { runId: string }): Promise<RunResult<RunDiagnosticReport>>
  onChanged(listener: (runId: string) => void): () => void
}

declare global {
  interface Window { workbenchRuns: RunBridge }
}
