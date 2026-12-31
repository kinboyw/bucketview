import { randomUUID } from 'node:crypto'
import type { S3StorageConnection } from '../../../src/common/storage-connection'
import { DIAGNOSTICS_IPC, type DiagnosticPushBatch, type DiagnosticQueryRequest, type QuotaQueryRequest } from '../../common/storage-workbench/diagnostics-ipc'
import { createMainFrameGuard, type BrowseEvent, type BrowseOwner } from './browse-handler'
import type { DiagnosticsService } from './diagnostics-service'

export interface DiagnosticsHandlerOptions {
  readonly service: DiagnosticsService
  readonly resolveConnection: (connectionId: string) => S3StorageConnection | null
  readonly pushToOwner?: (ownerId: number, channel: string, batch: DiagnosticPushBatch) => void
}

function asOptionalText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLen) : undefined
}

function parseQueryRequest(raw: unknown): DiagnosticQueryRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const kind = rec.kind === 'requests' || rec.kind === 'errors' ? rec.kind : 'all'
  const limit = typeof rec.limit === 'number' && Number.isFinite(rec.limit) ? rec.limit : undefined
  const sinceSequence = typeof rec.sinceSequence === 'number' && Number.isFinite(rec.sinceSequence) ? rec.sinceSequence : undefined
  return {
    kind,
    ...(limit !== undefined ? { limit } : {}),
    ...(sinceSequence !== undefined ? { sinceSequence } : {}),
    connectionId: asOptionalText(rec.connectionId, 64),
    runId: asOptionalText(rec.runId, 64),
    paneId: asOptionalText(rec.paneId, 64),
    status: asOptionalText(rec.status, 32),
  }
}

export function createDiagnosticsHandlers(
  options: DiagnosticsHandlerOptions,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
) {
  const checkOwner = createMainFrameGuard(getOwner, documentUrl)

  return {
    query: (event: BrowseEvent, rawRequest?: unknown) => {
      checkOwner(event)
      return options.service.query(parseQueryRequest(rawRequest))
    },
    subscribe: (event: BrowseEvent) => {
      const ownerId = checkOwner(event)
      return options.service.subscribe(ownerId, (batch) => {
        if (options.pushToOwner) {
          options.pushToOwner(ownerId, DIAGNOSTICS_IPC.push, batch)
        } else {
          const owner = getOwner() as (BrowseOwner & { send?: (ch: string, data: unknown) => void }) | null
          if (owner && !owner.isDestroyed() && owner.id === ownerId && typeof owner.send === 'function') {
            owner.send(DIAGNOSTICS_IPC.push, batch)
          }
        }
      })
    },
    unsubscribe: (event: BrowseEvent) => {
      const ownerId = checkOwner(event)
      options.service.unsubscribe(ownerId)
    },
    getSettings: (event: BrowseEvent) => {
      checkOwner(event)
      return options.service.getSettings()
    },
    setTimedDebug: (event: BrowseEvent, rawRequest: unknown) => {
      checkOwner(event)
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
        throw new Error('INVALID_DIAGNOSTICS_REQUEST')
      }
      const rec = rawRequest as Record<string, unknown>
      if (typeof rec.enabled !== 'boolean') throw new Error('INVALID_DIAGNOSTICS_REQUEST')
      const duration = typeof rec.durationMinutes === 'number' && Number.isFinite(rec.durationMinutes)
        ? rec.durationMinutes
        : undefined
      return options.service.setTimedDebug(rec.enabled, duration)
    },
    exportBundle: (event: BrowseEvent, rawRequest?: unknown) => {
      checkOwner(event)
      return options.service.exportBundle(parseQueryRequest(rawRequest))
    },
    reportRendererError: (event: BrowseEvent, rawRequest: unknown) => {
      checkOwner(event)
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) return
      const rec = rawRequest as Record<string, unknown>
      const message = typeof rec.message === 'string' ? rec.message : 'Renderer error'
      options.service.recordError({
        errorId: asOptionalText(rec.errorId, 64) || randomUUID(),
        origin: rec.origin === 'preload' ? 'preload' : 'renderer',
        code: asOptionalText(rec.code, 80) || 'RENDERER_EXCEPTION',
        message,
        stack: typeof rec.stack === 'string' ? rec.stack : null,
        paneId: asOptionalText(rec.paneId, 64) ?? null,
        requestId: asOptionalText(rec.requestId, 64) ?? null,
        operationId: asOptionalText(rec.operationId, 64) ?? null,
      })
    },
    metrics: (event: BrowseEvent) => {
      checkOwner(event)
      return options.service.getMetricsSummary()
    },
    quota: async (event: BrowseEvent, rawRequest: unknown) => {
      checkOwner(event)
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
        throw new Error('INVALID_DIAGNOSTICS_REQUEST')
      }
      const rec = rawRequest as Record<string, unknown>
      const connectionId = asOptionalText(rec.connectionId, 64)
      if (!connectionId) throw new Error('INVALID_DIAGNOSTICS_REQUEST')
      const connection = options.resolveConnection(connectionId)
      if (!connection) throw new Error('CONNECTION_UNAVAILABLE')
      const req: QuotaQueryRequest = {
        connectionId,
        scopeKey: asOptionalText(rec.scopeKey, 128),
        refresh: Boolean(rec.refresh),
      }
      return await options.service.getQuota(connection, req)
    },
  }
}
