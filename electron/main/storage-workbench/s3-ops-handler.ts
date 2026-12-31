import { randomUUID } from 'node:crypto'
import { createMainFrameGuard } from './browse-handler'
import type { BrowseEvent, BrowseOwner } from './browse-handler'
import { S3ObjectOperationService, S3OpsError } from './s3-object-ops'

export interface S3OpsTelemetryEvent {
  readonly requestId: string
  readonly operation: string
  readonly status: 'succeeded' | 'failed'
  readonly durationMs: number
  readonly errorCode: string | null
  readonly connectionId: string | null
  readonly bucket?: string | null
  readonly prefix?: string | null
}

const ALLOWED = new Set([
  'FORBIDDEN',
  'INVALID_REQUEST',
  'INVALID_PATH',
  'CONNECTION_UNAVAILABLE',
  'CONNECTION_CHANGED',
  'CONNECTION_CONFIG_LOCKED',
  'CONNECTION_DATA_READ_ONLY',
  'SCOPE_DENIED',
  'S3_WRITE_FAILED',
  'S3_LIST_INCOMPLETE',
  'DELETE_TOO_MANY_ITEMS',
  'DELETE_PREVIEW_FAILED',
  'PREVIEW_UNAVAILABLE',
  'PREVIEW_EXPIRED',
  'REQUEST_CONFLICT',
  'SIGN_URL_FAILED',
  'OBJECT_NOT_FOUND',
  'OBJECT_ALREADY_EXISTS',
  'HEAD_OBJECT_FAILED',
  'RENAME_FAILED',
  'ETAG_CONFLICT',
  'PAYLOAD_TOO_LARGE',
  'METADATA_UPDATE_FAILED',
  'TEXT_SAVE_FAILED',
])

function safeError(error: unknown, fallback: string): string {
  const code = error instanceof S3OpsError ? error.code : error instanceof Error ? error.message : ''
  return ALLOWED.has(code) ? code : fallback
}

export function createS3OpsHandlers(
  service: S3ObjectOperationService,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
  report?: (event: S3OpsTelemetryEvent) => void,
) {
  const owner = createMainFrameGuard(getOwner, documentUrl)
  const emit = (event: S3OpsTelemetryEvent) => {
    try { report?.(event) } catch {}
  }

  const run = async <Value>(
    event: BrowseEvent,
    operation: string,
    request: unknown,
    action: () => Promise<Value>,
    fallback: string,
  ) => {
    const startedAt = performance.now()
    const requestId = randomUUID()
    const reqObj = request && typeof request === 'object' && !Array.isArray(request) ? request as Record<string, unknown> : null
    const connectionId = reqObj && typeof reqObj.connectionId === 'string' ? reqObj.connectionId : null
    const bucket = reqObj && typeof reqObj.bucket === 'string' ? reqObj.bucket : null
    const prefix = reqObj && typeof reqObj.prefix === 'string'
      ? reqObj.prefix
      : reqObj && typeof reqObj.parentPrefix === 'string'
        ? reqObj.parentPrefix
        : null
    try {
      owner(event)
      const value = await action()
      const resObj = value && typeof value === 'object' ? value as Record<string, unknown> : null
      const effectivePrefix = prefix ?? (
        resObj && typeof resObj.parentPrefix === 'string'
          ? resObj.parentPrefix
          : resObj && typeof resObj.prefix === 'string'
            ? resObj.prefix
            : null
      )
      emit({
        requestId,
        operation,
        status: 'succeeded',
        durationMs: Math.round(performance.now() - startedAt),
        errorCode: null,
        connectionId,
        bucket,
        prefix: effectivePrefix,
      })
      return { success: true as const, value }
    } catch (error) {
      const code = safeError(error, fallback)
      emit({
        requestId,
        operation,
        status: 'failed',
        durationMs: Math.round(performance.now() - startedAt),
        errorCode: code,
        connectionId,
      })
      return { success: false as const, error: code }
    }
  }

  return {
    createDirectory: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.createDirectory', request, () => service.createDirectory(request), 'S3_WRITE_FAILED'),
    previewDelete: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.previewDelete', request, () => service.previewDelete(request), 'DELETE_PREVIEW_FAILED'),
    executeDelete: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.executeDelete', request, () => service.executeDelete(request), 'S3_WRITE_FAILED'),
    signReadUrl: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.signReadUrl', request, () => service.signReadUrl(request), 'SIGN_URL_FAILED'),
    headObject: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.headObject', request, () => service.headObject(request), 'HEAD_OBJECT_FAILED'),
    renameObject: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.renameObject', request, () => service.renameObject(request), 'RENAME_FAILED'),
    updateObjectMetadata: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.updateObjectMetadata', request, () => service.updateObjectMetadata(request), 'METADATA_UPDATE_FAILED'),
    putTextObject: (event: BrowseEvent, request: unknown) =>
      run(event, 's3ops.putTextObject', request, () => service.putTextObject(request), 'TEXT_SAVE_FAILED'),
  }
}
