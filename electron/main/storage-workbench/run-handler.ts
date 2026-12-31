import { randomUUID } from 'node:crypto'
import type { CopyExecutionSpec, CopyValidationContext } from '../../common/storage-workbench/copy-spec'
import { createCopyExecutionSpec } from '../../common/storage-workbench/copy-spec'
import type {
  CopyRunDetail,
  CopyRunOrigin,
  CopyRunPage,
  RunLedgerFilter,
  RunLedgerItem,
  RunLedgerPage,
  SeedLedgerItemInput,
} from '../../common/storage-workbench/durable-copy'
import type {
  DiagnosticErrorCategory,
  OpenRunDestinationResult,
  RunDiagnosticReport,
  RunLedgerCsvExport,
} from '../../common/storage-workbench/run-ipc'
import type { PreviewPlan } from './copy-preview'
import type { CopyService } from './copy-service'
import { createMainFrameGuard } from './browse-handler'
import type { BrowseEvent, BrowseOwner } from './browse-handler'

export interface RunStore {
  recordApproval(input: unknown): Promise<{ approvalId: string; specDigest: string }>
  acceptCopy(input: unknown): Promise<CopyRunDetail>
  getRun(input: unknown): Promise<CopyRunDetail | null>
  listRuns(input: unknown): Promise<CopyRunPage>
  listLedger?(input: unknown): Promise<RunLedgerPage>
  deleteRun?(input: unknown): Promise<{ deleted: boolean }>
  clearFinishedRuns?(input: unknown): Promise<{ deletedCount: number }>
}

export interface RunTelemetryEvent {
  readonly requestId: string
  readonly operation: string
  readonly status: 'succeeded' | 'failed'
  readonly durationMs: number
  readonly errorCode: string | null
  readonly runId: string | null
}

export interface RunHandlerOptions {
  readonly actorId: string
  readonly service: CopyService
  readonly store: RunStore
  readonly context: () => CopyValidationContext
  readonly makeId?: () => string
  readonly appVersion?: string
  readonly openLocalDirectory?: (targetPath: string) => Promise<boolean>
  readonly report?: (event: RunTelemetryEvent) => void
}

export function escapeCsvCell(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : '0'
  let text = String(raw).replace(/\0/g, '')
  if (/^[ \t\r]*[=+\-@]|^[\t\r]/.test(text)) {
    text = `'${text}`
  }
  if (/[",\r\n']/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

function plannedActionCsvLabel(action: RunLedgerItem['plannedAction']): string {
  if (action === 'update') return '覆盖更新'
  if (action === 'skip') return '跳过同名'
  if (action === 'delete') return '同步清理'
  return '新增写入'
}

function outcomeCsvLabel(
  outcome: RunLedgerItem['outcome'],
  verification: CopyExecutionSpec['verification'],
): string {
  if (outcome === 'succeeded') {
    return verification === 'checksum' || verification === 'readback' ? '校验通过' : '已完成'
  }
  if (outcome === 'skipped') return '已跳过'
  if (outcome === 'failed') return '失败'
  if (outcome === 'unconfirmed') return '未确认'
  if (outcome === 'running') return '传输中'
  return '等待中'
}

function classifyDiagnosticError(status: string, errorCode: string | null): DiagnosticErrorCategory {
  if (status === 'cancelled') return 'cancelled'
  if (status === 'unknown') return 'interrupted'
  if (!errorCode && status === 'succeeded') return 'none'
  const code = (errorCode || '').toUpperCase()
  if (code.includes('DATA_READ_ONLY') || code.includes('FORBIDDEN') || code.includes('PERMISSION')) return 'permission'
  if (code.includes('SCOPE') || code.includes('OUTSIDE') || code.includes('PATH')) return 'scope'
  if (code.includes('EMPTY_SOURCE') || code.includes('INVALID') || code.includes('CONFLICT')) return 'validation'
  if (code.includes('TIMEOUT') || code.includes('NETWORK') || code.includes('RC_') || code.includes('ENDPOINT')) return 'network'
  return errorCode ? 'unknown' : 'none'
}

interface PendingPreview {
  readonly spec: CopyExecutionSpec
  readonly digest: string
  readonly plan: PreviewPlan
  readonly origin: CopyRunOrigin
  readonly definitionId: string | null
  readonly definitionRevision: number | null
  readonly parentRunId: string | null
}

const ALLOWED = new Set(['FORBIDDEN', 'INVALID_REQUEST', 'UNEXPECTED_FIELD', 'UNSUPPORTED_OPERATION',
  'UNSUPPORTED_POLICY', 'NODE_MISMATCH', 'CAPABILITY_UNAVAILABLE', 'CONNECTION_UNAVAILABLE',
  'CONNECTION_CHANGED', 'SCOPE_DENIED', 'INVALID_PATH', 'OVERLAPPING_LOCATIONS',
  'SYNC_EMPTY_SOURCE_BLOCKED', 'PREVIEW_FAILED', 'PREVIEW_TIMEOUT', 'PREVIEW_NOT_ACCEPTED',
  'PREVIEW_LIST_FAILED', 'PREVIEW_UNAVAILABLE', 'PREVIEW_EXPIRED', 'APPROVAL_UNAVAILABLE',
  'APPROVAL_EXPIRED', 'APPROVAL_CONFLICT', 'REQUEST_CONFLICT', 'DATABASE_UNAVAILABLE',
  'RUN_ALREADY_ACTIVE', 'RUN_NOT_FOUND', 'RUN_NOT_TERMINAL', 'PATH_UNAVAILABLE',
  'ENDPOINT_INVALID', 'REGION_INVALID', 'CREDENTIAL_INVALID',
  'SOURCE_ENDPOINT_MISSING', 'DESTINATION_ENDPOINT_MISSING', 'SOURCE_CREDENTIAL_MISSING',
  'DESTINATION_CREDENTIAL_MISSING'])

function safeError(error: unknown, fallback: string): string {
  const code = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : error instanceof Error
      ? error.message
      : ''
  return ALLOWED.has(code) ? code : fallback
}

export function createRunHandlers(options: RunHandlerOptions,
  getOwner: () => BrowseOwner | null, documentUrl: string) {
  const owner = createMainFrameGuard(getOwner, documentUrl)
  const makeId = options.makeId ?? randomUUID
  const previews = new Map<string, PendingPreview>()

  const run = async <Value>(
    event: BrowseEvent,
    action: () => Promise<Value>,
    fallback: string,
    telemetry?: { readonly operation: string; readonly runId?: string | null },
  ) => {
    const startedAt = performance.now()
    const requestId = randomUUID()
    try {
      owner(event)
      const value = await action()
      if (telemetry) {
        try {
          options.report?.({
            requestId,
            operation: telemetry.operation,
            status: 'succeeded',
            durationMs: Math.round(performance.now() - startedAt),
            errorCode: null,
            runId: telemetry.runId ?? null,
          })
        } catch {}
      }
      return { success: true as const, value }
    } catch (error) {
      const code = safeError(error, fallback)
      if (telemetry) {
        try {
          options.report?.({
            requestId,
            operation: telemetry.operation,
            status: 'failed',
            durationMs: Math.round(performance.now() - startedAt),
            errorCode: code,
            runId: telemetry.runId ?? null,
          })
        } catch {}
      }
      return { success: false as const, error: code }
    }
  }

  const createAttributedPreview = async (
    request: unknown,
    attribution: {
      readonly origin: CopyRunOrigin
      readonly definitionId: string | null
      readonly definitionRevision: number | null
      readonly parentRunId: string | null
    },
  ) => {
    const { spec, digest } = createCopyExecutionSpec(request, options.context())
    const plan = await options.service.preview(spec, digest)
    previews.set(plan.previewId, { spec, digest, plan, ...attribution })
    return { previewId: plan.previewId, action: plan.action, itemCount: plan.itemCount, totalBytes: plan.totalBytes,
      deleteCount: plan.deleteCount ?? 0, overwriteCount: plan.overwriteCount ?? 0,
      skipCount: plan.skipCount ?? 0, emptySourceBlocked: Boolean(plan.emptySourceBlocked),
      completeness: plan.completeness, expiresAt: plan.expiresAt, specDigest: digest,
      items: plan.items, truncated: plan.truncated,
      ...(attribution.parentRunId ? { parentRunId: attribution.parentRunId } : {}),
      ...(attribution.parentRunId ? { specRequest: request } : {}),
    }
  }

  return {
    preview: (event: BrowseEvent, request: unknown) => run(event, async () => {
      return createAttributedPreview(request, { origin: 'adHoc', definitionId: null, definitionRevision: null, parentRunId: null })
    }, 'PREVIEW_UNAVAILABLE', { operation: 'run.preview' }),

    previewResume: (event: BrowseEvent, request: unknown) => run(event, async () => {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as { runId?: unknown; conflictPolicy?: unknown }
      if (typeof input.runId !== 'string' || !input.runId) throw new Error('INVALID_REQUEST')
      const prior = await options.store.getRun({ actorId: options.actorId, runId: input.runId })
      if (!prior) throw new Error('INVALID_REQUEST')
      if (!['failed', 'partial', 'cancelled', 'unknown'].includes(prior.status)) throw new Error('INVALID_REQUEST')
      const ctx = options.context()
      const baseReq = specRequest(prior.spec, ctx)
      const conflictPolicy = input.conflictPolicy === 'updateNewer' || input.conflictPolicy === 'overwrite'
        ? input.conflictPolicy
        : 'skipExisting'
      const resumedRequest = {
        ...baseReq,
        options: {
          transfers: prior.spec.options?.transfers ?? 4,
          bwlimitKbps: prior.spec.options?.bwlimitKbps ?? null,
          conflictPolicy,
        },
      }
      return createAttributedPreview(resumedRequest, {
        origin: prior.origin,
        definitionId: prior.definitionId,
        definitionRevision: prior.definitionRevision,
        parentRunId: prior.runId,
      })
    }, 'PREVIEW_UNAVAILABLE', { operation: 'run.previewResume' }),

    previewAttributed: (
      event: BrowseEvent,
      request: unknown,
      attribution: { readonly definitionId: string; readonly definitionRevision: number },
    ) => run(event, async () => {
      return createAttributedPreview(request, {
        origin: 'savedDefinition',
        definitionId: attribution.definitionId,
        definitionRevision: attribution.definitionRevision,
        parentRunId: null,
      })
    }, 'PREVIEW_UNAVAILABLE', { operation: 'run.previewAttributed' }),

    start: (event: BrowseEvent, request: unknown) => run(event, async () => {
      if (!request || typeof request !== 'object') throw new Error('INVALID_REQUEST')
      const input = request as { previewId?: unknown; requestId?: unknown }
      if (typeof input.previewId !== 'string' || typeof input.requestId !== 'string' || !input.requestId) {
        throw new Error('INVALID_REQUEST')
      }
      const pending = previews.get(input.previewId)
      if (!pending) throw new Error('PREVIEW_UNAVAILABLE')
      if (Date.now() >= pending.plan.expiresAt) { previews.delete(input.previewId); throw new Error('PREVIEW_EXPIRED') }
      if (pending.plan.emptySourceBlocked) throw new Error('SYNC_EMPTY_SOURCE_BLOCKED')
      const rebuilt = createCopyExecutionSpec(specRequest(pending.spec), options.context())
      if (rebuilt.digest !== pending.digest) throw new Error('CONNECTION_CHANGED')
      const approvalId = makeId()
      await options.store.recordApproval({ actorId: options.actorId, approvalId,
        previewId: pending.plan.previewId, specDigest: pending.digest, expiresAt: pending.plan.expiresAt,
        request: specRequest(pending.spec), context: options.context(),
        origin: pending.origin, definitionId: pending.definitionId, definitionRevision: pending.definitionRevision,
        parentRunId: pending.parentRunId })
      const rawSeeds = pending.plan.seedItems ?? pending.plan.items ?? []
      const seedItems: SeedLedgerItemInput[] = rawSeeds.slice(0, 5000).map(item => ({
        relPath: item.path,
        size: typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? Math.floor(item.size) : 0,
        plannedAction: item.changeAction === 'update' || item.changeAction === 'skip' || item.changeAction === 'delete'
          ? item.changeAction
          : 'add',
      }))
      const totalPlannedCount = (pending.plan.itemCount ?? 0) + (pending.plan.deleteCount ?? 0)
      const detail = await options.store.acceptCopy({
        actorId: options.actorId,
        requestId: input.requestId,
        approvalId,
        specDigest: pending.digest,
        seedItems,
        ledgerTotalCount: Math.max(totalPlannedCount, seedItems.length),
        ledgerTruncated: totalPlannedCount > 5000,
      })
      previews.delete(input.previewId)
      void options.service.start(detail)
      return detail
    }, 'APPROVAL_UNAVAILABLE', { operation: 'run.start' }),

    cancel: (event: BrowseEvent, request: unknown) => {
      const runId = request && typeof request === 'object' && typeof (request as { runId?: unknown }).runId === 'string'
        ? (request as { runId: string }).runId
        : null
      return run(event, async () => {
        const input = request as { runId?: unknown }
        if (!input || typeof input.runId !== 'string') throw new Error('INVALID_REQUEST')
        return options.service.cancel(input.runId)
      }, 'DATABASE_UNAVAILABLE', { operation: 'run.cancel', runId })
    },

    get: (event: BrowseEvent, request: unknown) => run(event, async () => {
      const input = request as { runId?: unknown }
      if (!input || typeof input.runId !== 'string') throw new Error('INVALID_REQUEST')
      return options.store.getRun({ actorId: options.actorId, runId: input.runId })
    }, 'DATABASE_UNAVAILABLE'),

    list: (event: BrowseEvent, request: unknown) => run(event, async () => {
      const input = (request ?? {}) as { limit?: unknown; cursor?: unknown }
      const rawLimit = typeof input.limit === 'number' && Number.isInteger(input.limit) ? input.limit : 50
      const limit = Math.max(1, Math.min(200, rawLimit))
      const cursor = input.cursor && typeof input.cursor === 'object' && !Array.isArray(input.cursor)
        ? {
            acceptedAt: (input.cursor as { acceptedAt?: unknown }).acceptedAt,
            runId: (input.cursor as { runId?: unknown }).runId,
          }
        : undefined
      return options.store.listRuns({
        actorId: options.actorId,
        limit,
        ...(cursor && typeof cursor.acceptedAt === 'number' && typeof cursor.runId === 'string' ? { cursor } : {}),
      })
    }, 'DATABASE_UNAVAILABLE'),

    listLedger: (event: BrowseEvent, request: unknown) => run(event, async (): Promise<RunLedgerPage> => {
      if (!options.store.listLedger) throw new Error('DATABASE_UNAVAILABLE')
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as { runId?: unknown; filter?: unknown; query?: unknown; limit?: unknown; offset?: unknown }
      if (typeof input.runId !== 'string' || !input.runId) throw new Error('INVALID_REQUEST')
      const filter: RunLedgerFilter = input.filter === 'failed' || input.filter === 'changed' || input.filter === 'skipped'
        ? input.filter
        : 'all'
      const query = typeof input.query === 'string' ? input.query.trim().slice(0, 256) : ''
      const limit = typeof input.limit === 'number' && Number.isInteger(input.limit)
        ? Math.max(1, Math.min(5000, input.limit))
        : 500
      const offset = typeof input.offset === 'number' && Number.isInteger(input.offset) && input.offset >= 0
        ? input.offset
        : 0
      return options.store.listLedger({
        actorId: options.actorId,
        runId: input.runId,
        filter,
        query,
        limit,
        offset,
      })
    }, 'DATABASE_UNAVAILABLE'),

    exportLedgerCsv: (event: BrowseEvent, request: unknown) => run(event, async (): Promise<RunLedgerCsvExport> => {
      if (!options.store.listLedger) throw new Error('DATABASE_UNAVAILABLE')
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as { runId?: unknown; filter?: unknown; query?: unknown }
      if (typeof input.runId !== 'string' || !input.runId) throw new Error('INVALID_REQUEST')
      const detail = await options.store.getRun({ actorId: options.actorId, runId: input.runId })
      if (!detail) throw new Error('RUN_NOT_FOUND')
      const filter: RunLedgerFilter = input.filter === 'failed' || input.filter === 'changed' || input.filter === 'skipped'
        ? input.filter
        : 'all'
      const query = typeof input.query === 'string' ? input.query.trim().slice(0, 256) : ''
      const ledger = await options.store.listLedger({
        actorId: options.actorId,
        runId: input.runId,
        filter,
        query,
        limit: 5000,
        offset: 0,
      })
      const lines = ['序号,文件相对路径,计划动作,文件大小(字节),已传输(字节),执行结果,异常说明,更新时间']
      for (const item of ledger.items) {
        lines.push([
          escapeCsvCell(item.seq),
          escapeCsvCell(item.relPath),
          escapeCsvCell(plannedActionCsvLabel(item.plannedAction)),
          escapeCsvCell(item.size),
          escapeCsvCell(item.bytesTransferred),
          escapeCsvCell(outcomeCsvLabel(item.outcome, detail.spec.verification)),
          escapeCsvCell(item.errorMessage ?? ''),
          escapeCsvCell(new Date(item.updatedAt).toISOString()),
        ].join(','))
      }
      const stamp = new Date(detail.acceptedAt).toISOString().slice(0, 10)
      return {
        fileName: `transfer-ledger-${stamp}-${detail.runId.slice(0, 8)}.csv`,
        rowCount: ledger.items.length,
        truncated: ledger.ledgerTruncated,
        csv: `\uFEFF${lines.join('\r\n')}\r\n`,
      }
    }, 'DATABASE_UNAVAILABLE', { operation: 'run.exportLedgerCsv' }),

    deleteRun: (event: BrowseEvent, request: unknown) => run(event, async () => {
      if (!options.store.deleteRun) throw new Error('DATABASE_UNAVAILABLE')
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as { runId?: unknown }
      if (typeof input.runId !== 'string' || !input.runId) throw new Error('INVALID_REQUEST')
      return options.store.deleteRun({ actorId: options.actorId, runId: input.runId })
    }, 'DATABASE_UNAVAILABLE', { operation: 'run.deleteRun' }),

    clearFinishedRuns: (event: BrowseEvent) => run(event, async () => {
      if (!options.store.clearFinishedRuns) throw new Error('DATABASE_UNAVAILABLE')
      return options.store.clearFinishedRuns({ actorId: options.actorId })
    }, 'DATABASE_UNAVAILABLE', { operation: 'run.clearFinishedRuns' }),

    openDestination: (event: BrowseEvent, request: unknown) => run(event, async (): Promise<OpenRunDestinationResult> => {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as { runId?: unknown }
      if (typeof input.runId !== 'string' || !input.runId) throw new Error('INVALID_REQUEST')
      const detail = await options.store.getRun({ actorId: options.actorId, runId: input.runId })
      if (!detail) throw new Error('RUN_NOT_FOUND')
      if (detail.spec.destination.type === 's3') {
        return {
          kind: 's3',
          connectionId: detail.spec.destination.connectionId,
          bucket: detail.spec.destination.bucket,
          prefix: detail.spec.destination.prefix,
        }
      }
      if (!options.openLocalDirectory) throw new Error('CAPABILITY_UNAVAILABLE')
      const opened = await options.openLocalDirectory(detail.spec.destination.path)
      if (!opened) throw new Error('PATH_UNAVAILABLE')
      return { kind: 'local', opened: true }
    }, 'PATH_UNAVAILABLE', { operation: 'run.openDestination' }),

    exportDiagnostic: (event: BrowseEvent, request: unknown) => {
      const runId = request && typeof request === 'object' && typeof (request as { runId?: unknown }).runId === 'string'
        ? (request as { runId: string }).runId
        : null
      return run(event, async (): Promise<RunDiagnosticReport> => {
        const input = request as { runId?: unknown }
        if (!input || typeof input.runId !== 'string' || !input.runId) throw new Error('INVALID_REQUEST')
        const detail = await options.store.getRun({ actorId: options.actorId, runId: input.runId })
        if (!detail) throw new Error('INVALID_REQUEST')
        const queueWaitMs = detail.startedAt !== null ? Math.max(0, detail.startedAt - detail.acceptedAt) : null
        const executionMs = detail.startedAt !== null && detail.finishedAt !== null
          ? Math.max(0, detail.finishedAt - detail.startedAt)
          : null
        const totalMs = detail.finishedAt !== null ? Math.max(0, detail.finishedAt - detail.acceptedAt) : null
        return Object.freeze({
          schemaVersion: 1,
          generatedAt: new Date().toISOString(),
          runId: detail.runId,
          appVersion: options.appVersion || 'unknown',
          engineVersion: detail.spec.engineVersion,
          operation: detail.spec.operation,
          origin: detail.origin,
          status: detail.status,
          errorCode: detail.errorCode,
          errorCategory: classifyDiagnosticError(detail.status, detail.errorCode),
          sourceType: detail.spec.source.type,
          destinationType: detail.spec.destination.type,
          timings: Object.freeze({ queueWaitMs, executionMs, totalMs }),
          stats: detail.stats,
        })
      }, 'DATABASE_UNAVAILABLE', { operation: 'run.exportDiagnostic', runId })
    },

    invalidateConnection: (connectionId: string) => {
      for (const [previewId, entry] of previews) {
        if ((entry.spec.source.type === 's3' && entry.spec.source.connectionId === connectionId) ||
            (entry.spec.destination.type === 's3' && entry.spec.destination.connectionId === connectionId)) {
          previews.delete(previewId)
        }
      }
    },
  }
}

function specRequest(spec: CopyExecutionSpec, latestContext?: CopyValidationContext): Record<string, unknown> {
  const endpoint = (location: CopyExecutionSpec['source']): Record<string, unknown> => {
    if (location.type === 's3') {
      const latestConn = latestContext?.connections.find(c => c.id === location.connectionId)
      return {
        type: 's3',
        connectionId: location.connectionId,
        connectionRevision: latestConn ? latestConn.revision : location.connectionRevision,
        bucket: location.bucket,
        prefix: location.prefix,
      }
    }
    return { type: 'local', nodeId: location.nodeId, path: location.path }
  }
  return { operation: spec.operation, nodeId: spec.nodeId, source: endpoint(spec.source),
    destination: endpoint(spec.destination), selection: spec.selection,
    verification: spec.verification, routePolicy: spec.routePolicy,
    ...(spec.options ? { options: spec.options } : {}) }
}
