export const DIAGNOSTICS_IPC = Object.freeze({
  query: 'storage-workbench:diagnostics-query',
  subscribe: 'storage-workbench:diagnostics-subscribe',
  unsubscribe: 'storage-workbench:diagnostics-unsubscribe',
  push: 'storage-workbench:diagnostics-push',
  getSettings: 'storage-workbench:diagnostics-get-settings',
  setTimedDebug: 'storage-workbench:diagnostics-set-timed-debug',
  exportBundle: 'storage-workbench:diagnostics-export',
  reportRendererError: 'storage-workbench:diagnostics-report-error',
  metrics: 'storage-workbench:diagnostics-metrics',
  quota: 'storage-workbench:diagnostics-quota',
})

export type DiagnosticProcessRole = 'main' | 'renderer' | 'preload' | 'worker' | 'rclone'

export interface DiagnosticRequestEvent {
  readonly kind: 'request'
  readonly schemaVersion: 1
  readonly sequence: number
  readonly operationId: string
  readonly requestId: string
  readonly parentRequestId: string | null
  readonly attempt: number
  readonly processRole: DiagnosticProcessRole
  readonly paneId: string | null
  readonly connectionId: string | null
  readonly connectionRevision: string | null
  readonly nodeId: string
  readonly runId: string | null
  readonly operation: string
  readonly sourceKind: 'sdk' | 'rc' | 'ipc' | 'cache'
  readonly cacheHit: boolean
  readonly status: 'started' | 'succeeded' | 'failed' | 'canceled'
  readonly errorCode: string | null
  readonly httpStatus: number | null
  readonly serviceRequestId: string | null
  readonly locationAlias: string | null
  readonly utcMs: number
  readonly monoMs: number
  readonly durationMs: number | null
}

export interface DiagnosticErrorEvent {
  readonly kind: 'error'
  readonly schemaVersion: 1
  readonly sequence: number
  readonly errorId: string
  readonly origin: DiagnosticProcessRole | 'sdk'
  readonly code: string
  readonly safeMessage: string
  readonly safeStack: string | null
  readonly requestId: string | null
  readonly operationId: string | null
  readonly runId: string | null
  readonly paneId: string | null
  readonly utcMs: number
  readonly monoMs: number
}

export type DiagnosticEventRecord = DiagnosticRequestEvent | DiagnosticErrorEvent

export interface DiagnosticQueryRequest {
  readonly kind?: 'all' | 'requests' | 'errors'
  readonly limit?: number
  readonly sinceSequence?: number
  readonly connectionId?: string
  readonly runId?: string
  readonly paneId?: string
  readonly status?: string
}

export interface DiagnosticQueryResponse {
  readonly events: readonly DiagnosticEventRecord[]
  readonly droppedEvents: number
  readonly latestSequence: number
  readonly gap: boolean
  readonly bufferedCount: number
  readonly bufferedBytes: number
}

export interface DiagnosticPushBatch {
  readonly events: readonly DiagnosticEventRecord[]
  readonly droppedEvents: number
  readonly latestSequence: number
  readonly gap: boolean
}

export interface DiagnosticSettingsSnapshot {
  readonly isPackaged: boolean
  readonly detailedRequestCapture: boolean
  readonly timedDebugEnabled: boolean
  readonly timedDebugExpiresAt: number | null
  readonly droppedEvents: number
  readonly bufferedCount: number
  readonly bufferedBytes: number
  readonly maxEvents: number
  readonly maxBytes: number
  readonly collectorErrors: number
}

export type MetricFreshness = 'live' | 'stale' | 'unknown'

export interface RunMetricView {
  readonly runId: string
  readonly status: string
  readonly nodeId: string
  readonly scope: 'run'
  readonly source: 'rclone-rc' | 'none'
  readonly payloadRateBps: number | null
  readonly completedBytes: number
  readonly totalBytes: number | null
  readonly serverSideCopiedBytes: number | null
  readonly retries: number
  readonly failures: number
  readonly freshness: MetricFreshness
  readonly sampledAt: number
  readonly note: string
}

export interface MetricsSummaryResponse {
  readonly sampledAt: number
  readonly runs: readonly RunMetricView[]
  readonly nodeId: string
  readonly nodeRateBps: number | null
  readonly nodeFreshness: MetricFreshness
  readonly requestCount: number
  readonly retryCount: number
  readonly failureCount: number
  readonly note: string
}

export interface QuotaQueryRequest {
  readonly connectionId: string
  readonly scopeKey?: string
  readonly refresh?: boolean
}

export interface QuotaSnapshot {
  readonly connectionId: string
  readonly connectionRevision: string
  readonly nodeId: string
  readonly instanceId: string
  readonly provider: string
  readonly capability: 'supported' | 'unsupported' | 'unknown'
  readonly readStatus: 'ready' | 'partial' | 'denied' | 'error' | 'stale'
  readonly scopeLabel: string
  readonly limitStatus: 'finite' | 'unlimited' | 'unknown'
  readonly usedBytes: string | null
  readonly limitBytes: string | null
  readonly availableBytes: string | null
  readonly objectCount: string | null
  readonly limitNature: 'hard' | 'soft' | 'informational' | 'none'
  readonly apiSource: string
  readonly sampledAt: number
  readonly expiresAt: number
  readonly note: string
}

export interface DiagnosticExportBundle {
  readonly schemaVersion: 1
  readonly exportedAt: string
  readonly settings: DiagnosticSettingsSnapshot
  readonly metrics: MetricsSummaryResponse
  readonly quotas: readonly QuotaSnapshot[]
  readonly query: DiagnosticQueryResponse
}

export interface DiagnosticsBridge {
  query(request?: DiagnosticQueryRequest): Promise<DiagnosticQueryResponse>
  subscribe(): Promise<{ subscribed: boolean }>
  unsubscribe(): Promise<void>
  onBatch(listener: (batch: DiagnosticPushBatch) => void): () => void
  getSettings(): Promise<DiagnosticSettingsSnapshot>
  setTimedDebug(request: { readonly enabled: boolean; readonly durationMinutes?: number }): Promise<DiagnosticSettingsSnapshot>
  exportBundle(request?: DiagnosticQueryRequest): Promise<DiagnosticExportBundle>
  reportRendererError(request: {
    readonly errorId?: string
    readonly origin?: 'renderer' | 'preload'
    readonly code?: string
    readonly message: string
    readonly stack?: string
    readonly paneId?: string
    readonly requestId?: string
    readonly operationId?: string
  }): Promise<void>
  metrics(): Promise<MetricsSummaryResponse>
  quota(request: QuotaQueryRequest): Promise<QuotaSnapshot>
}

declare global {
  interface Window { workbenchDiagnostics: DiagnosticsBridge }
}
