import type {
  CopyExecutionSpec,
  CopySelection,
  CopyValidationContext,
  TransferExecutionOptions,
  TransferOperation,
} from './copy-spec'

export type CopyStoreErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_SPEC'
  | 'DATABASE_UNAVAILABLE'
  | 'DATABASE_INCOMPATIBLE'
  | 'APPROVAL_CONFLICT'
  | 'APPROVAL_UNAVAILABLE'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_CONSUMED'
  | 'APPROVAL_MISMATCH'
  | 'REQUEST_CONFLICT'
  | 'TASK_NOT_FOUND'
  | 'PRESET_NOT_FOUND'
  | 'RUN_NOT_FOUND'
  | 'RUN_NOT_TERMINAL'

export type CopyRunOrigin = 'adHoc' | 'savedDefinition'

export type TaskEndpoint =
  | Readonly<{
      type: 's3'
      connectionId: string
      bucket: string
      prefix: string
    }>
  | Readonly<{
      type: 'local'
      nodeId: string
      path: string
    }>

export interface TaskDefinition {
  readonly taskId: string
  readonly revision: number
  readonly name: string
  readonly operation: TransferOperation
  readonly nodeId: string
  readonly source: TaskEndpoint
  readonly destination: TaskEndpoint
  readonly selection: CopySelection
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly options: TransferExecutionOptions
  readonly createdAt: number
  readonly updatedAt: number
}

export interface SaveTaskInput {
  readonly actorId: string
  readonly taskId?: string
  readonly name: string
  readonly operation: TransferOperation
  readonly nodeId: string
  readonly source: TaskEndpoint
  readonly destination: TaskEndpoint
  readonly selection: CopySelection
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly options: TransferExecutionOptions
}

export interface PolicyPreset {
  readonly presetId: string
  readonly name: string
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly options: TransferExecutionOptions
  readonly createdAt: number
  readonly updatedAt: number
}

export interface SavePolicyPresetInput {
  readonly actorId: string
  readonly presetId?: string
  readonly name: string
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly options: TransferExecutionOptions
}

export interface CopyApprovalRecordInput {
  readonly actorId: string
  readonly approvalId: string
  readonly previewId: string
  readonly specDigest: string
  readonly expiresAt: number
  readonly request: unknown
  readonly context: CopyValidationContext
  readonly origin?: CopyRunOrigin
  readonly definitionId?: string | null
  readonly definitionRevision?: number | null
  readonly parentRunId?: string | null
}

export type RunEndpointSummary =
  | Readonly<{
      type: 's3'
      connectionId: string
      bucket: string
      prefix: string
    }>
  | Readonly<{
      type: 'local'
      nodeId: string
      path: string
    }>

export type RunLedgerPlannedAction = 'add' | 'update' | 'skip' | 'delete'
export type RunLedgerOutcome = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'unconfirmed'
export type RunLedgerFilter = 'all' | 'failed' | 'changed' | 'skipped'

export interface SeedLedgerItemInput {
  readonly relPath: string
  readonly size: number
  readonly plannedAction: RunLedgerPlannedAction
}

export interface ReconcileLedgerItemInput {
  readonly relPath: string
  readonly size?: number
  readonly plannedAction?: RunLedgerPlannedAction
  readonly outcome: 'running' | 'succeeded' | 'failed' | 'skipped'
  readonly bytesTransferred?: number
  readonly errorCode?: string | null
  readonly errorMessage?: string | null
}

export interface RunLedgerItem {
  readonly seq: number
  readonly relPath: string
  readonly size: number
  readonly plannedAction: RunLedgerPlannedAction
  readonly outcome: RunLedgerOutcome
  readonly bytesTransferred: number
  readonly errorCode: string | null
  readonly errorMessage: string | null
  readonly updatedAt: number
}

export interface RunLedgerPage {
  readonly items: readonly RunLedgerItem[]
  readonly totalMatched: number
  readonly storedCount: number
  readonly ledgerTotalCount: number | null
  readonly ledgerTruncated: boolean
  readonly counts: {
    readonly all: number
    readonly failed: number
    readonly changed: number
    readonly skipped: number
  }
}

export interface CopyAcceptanceInput {
  readonly actorId: string
  readonly requestId: string
  readonly approvalId: string
  readonly specDigest: string
  readonly seedItems?: readonly SeedLedgerItemInput[]
  readonly ledgerTotalCount?: number
  readonly ledgerTruncated?: boolean
}

export interface CopyRunSummary {
  readonly runId: string
  readonly origin: CopyRunOrigin
  readonly definitionId: string | null
  readonly definitionRevision: number | null
  readonly definitionName?: string | null
  readonly parentRunId: string | null
  readonly requestId: string
  readonly specDigest: string
  readonly nodeId: string
  readonly status: CopyRunStatus
  readonly acceptedAt: number
  readonly submittedAt: number | null
  readonly startedAt: number | null
  readonly finishedAt: number | null
  readonly engineJobId: string | null
  readonly errorCode: string | null
  readonly operation?: TransferOperation
  readonly selectionKind?: 'directory' | 'file' | 'items'
  readonly primaryItemName?: string | null
  readonly selectedItemCount?: number
  readonly verification?: 'default' | 'checksum' | 'readback'
  readonly conflictPolicy?: 'overwrite' | 'skipExisting' | 'updateNewer'
  readonly sourceEndpoint?: RunEndpointSummary
  readonly destinationEndpoint?: RunEndpointSummary
  readonly stats?: CopyRunStats | null
  readonly ledgerTotalCount?: number | null
  readonly ledgerTruncated?: boolean
}

export type CopyRunStatus =
  | 'queued'
  | 'submitting'
  | 'running'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelling'
  | 'cancelled'
  | 'reconciling'
  | 'unknown'

export interface CopyRunStats {
  readonly bytes: number
  readonly transfers: number
  readonly checks: number
  readonly errors: number
  readonly speed: number
  readonly eta: number | null
  readonly elapsed: number
}

export interface CopyRunDetail extends CopyRunSummary {
  readonly spec: CopyExecutionSpec
  readonly approvalId: string
  readonly stageId: string
  readonly stageRequestId: string
  readonly submissionPhase: 'notSubmitted' | 'submitted' | 'unknown'
  readonly stats: CopyRunStats | null
}

export interface CopyRunCursor {
  readonly acceptedAt: number
  readonly runId: string
}

export interface CopyRunPage {
  readonly items: readonly CopyRunSummary[]
  readonly nextCursor: CopyRunCursor | null
}

export type CopyStoreCommand =
  | { readonly id: number; readonly action: 'recordApproval'; readonly input: CopyApprovalRecordInput }
  | { readonly id: number; readonly action: 'acceptCopy'; readonly input: CopyAcceptanceInput }
  | { readonly id: number; readonly action: 'claimQueued'; readonly input: { readonly actorId: string; readonly runId: string } }
  | { readonly id: number; readonly action: 'markSubmitted'; readonly input: { readonly actorId: string; readonly runId: string; readonly engineJobId: string } }
  | { readonly id: number; readonly action: 'markRunning'; readonly input: { readonly actorId: string; readonly runId: string } }
  | { readonly id: number; readonly action: 'markProgress'; readonly input: { readonly actorId: string; readonly runId: string; readonly stats: CopyRunStats } }
  | { readonly id: number; readonly action: 'markFinished'; readonly input: { readonly actorId: string; readonly runId: string; readonly status: 'succeeded' | 'partial' | 'failed' | 'cancelled'; readonly errorCode: string | null } }
  | { readonly id: number; readonly action: 'markUnknown'; readonly input: { readonly actorId: string; readonly runId: string; readonly errorCode: string | null } }
  | { readonly id: number; readonly action: 'requestCancel'; readonly input: { readonly actorId: string; readonly runId: string } }
  | { readonly id: number; readonly action: 'markCancelled'; readonly input: { readonly actorId: string; readonly runId: string } }
  | { readonly id: number; readonly action: 'recoverInterrupted'; readonly input: { readonly actorId: string } }
  | { readonly id: number; readonly action: 'getRun'; readonly input: { readonly actorId: string; readonly runId: string } }
  | { readonly id: number; readonly action: 'listRuns'; readonly input: { readonly actorId: string; readonly limit?: number; readonly cursor?: CopyRunCursor } }
  | { readonly id: number; readonly action: 'listTasks'; readonly input: { readonly actorId: string } }
  | { readonly id: number; readonly action: 'getTask'; readonly input: { readonly actorId: string; readonly taskId: string } }
  | { readonly id: number; readonly action: 'saveTask'; readonly input: SaveTaskInput }
  | { readonly id: number; readonly action: 'deleteTask'; readonly input: { readonly actorId: string; readonly taskId: string } }
  | { readonly id: number; readonly action: 'listPresets'; readonly input: { readonly actorId: string } }
  | { readonly id: number; readonly action: 'savePreset'; readonly input: SavePolicyPresetInput }
  | { readonly id: number; readonly action: 'deletePreset'; readonly input: { readonly actorId: string; readonly presetId: string } }
  | { readonly id: number; readonly action: 'hasActiveCredentialReference'; readonly input: { readonly actorId: string; readonly credentialRevisions: readonly string[] } }
  | { readonly id: number; readonly action: 'upsertLedgerItems'; readonly input: { readonly actorId: string; readonly runId: string; readonly items: readonly ReconcileLedgerItemInput[]; readonly totalObservedCount?: number } }
  | { readonly id: number; readonly action: 'finalizeLedger'; readonly input: { readonly actorId: string; readonly runId: string; readonly runOutcome: 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'unknown'; readonly errorCode?: string | null; readonly errorMessage?: string | null } }
  | { readonly id: number; readonly action: 'listLedger'; readonly input: { readonly actorId: string; readonly runId: string; readonly filter?: RunLedgerFilter; readonly query?: string; readonly limit?: number; readonly offset?: number } }
  | { readonly id: number; readonly action: 'deleteRun'; readonly input: { readonly actorId: string; readonly runId: string } }
  | { readonly id: number; readonly action: 'clearFinishedRuns'; readonly input: { readonly actorId: string } }
  | { readonly id: number; readonly action: 'close' }
