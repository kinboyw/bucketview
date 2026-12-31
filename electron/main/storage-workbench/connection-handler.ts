import type { S3StorageConnection } from '../../../src/common/storage-connection'
import type { ConnectionTestResult, ListBucketsResult } from '../../common/storage-workbench/connection-ipc'
import { createMainFrameGuard } from './browse-handler'
import type { BrowseEvent, BrowseOwner } from './browse-handler'
import type { ConnectionCredentials, ConnectionRepository } from './connection-repository'

const CONNECTION_ALLOWED_ERRORS = [
  'FORBIDDEN', 'INVALID_CONNECTION_REQUEST', 'INVALID_CREDENTIALS', 'INVALID_CONNECTION',
  'UNEXPECTED_CONNECTION_FIELD', 'INVALID_ENDPOINT', 'DEFAULT_LOCATION_OUTSIDE_SCOPE',
  'CONNECTION_UNAVAILABLE', 'CONNECTION_REVISION_CONFLICT', 'CONNECTION_CONFIG_LOCKED', 'CONNECTION_DATA_READ_ONLY',
  'CONNECTION_LIMIT', 'CONNECTION_ID_COLLISION', 'CONNECTION_PROBE_UNAVAILABLE',
  'UNLOCK_AUTHORIZATION_REQUIRED', 'CHALLENGE_UNAVAILABLE', 'CHALLENGE_EXPIRED', 'CHALLENGE_DISPLAY_NAME_MISMATCH',
  'AUTHORIZATION_INVALID', 'LEGACY_READONLY_PROTECTED', 'CREDENTIAL_RESELECT_REQUIRED',
  'CONNECTION_STORE_UNAVAILABLE', 'CONNECTION_STORE_WRITE_FAILED', 'SECURE_STORAGE_UNAVAILABLE',
  'INVALID_CREDENTIAL_REQUEST', 'CREDENTIAL_UNAVAILABLE', 'CREDENTIAL_LIMIT', 'CREDENTIAL_ID_COLLISION',
  'CREDENTIAL_REVISION_CONFLICT',
]

function mapConnectionError(error: unknown, fallback: string): Error {
  const code = error instanceof Error ? error.message : ''
  return new Error(CONNECTION_ALLOWED_ERRORS.includes(code) ? code : fallback)
}

export function createSaveConnectionHandler(repository: ConnectionRepository, getOwner: () => BrowseOwner | null, documentUrl: string) {
  const checkOwner = createMainFrameGuard(getOwner, documentUrl)
  return (event: BrowseEvent, request: unknown) => {
    try {
      const windowId = checkOwner(event)
      return repository.save(request, { windowId })
    } catch (error) {
      throw mapConnectionError(error, 'CONNECTION_SAVE_FAILED')
    }
  }
}

export function createRemoveConnectionHandler(repository: ConnectionRepository, getOwner: () => BrowseOwner | null, documentUrl: string) {
  const checkOwner = createMainFrameGuard(getOwner, documentUrl)
  return (event: BrowseEvent, request: unknown) => {
    try {
      const windowId = checkOwner(event)
      repository.remove(request, { windowId })
    } catch (error) {
      throw mapConnectionError(error, 'CONNECTION_DELETE_FAILED')
    }
  }
}

export interface ConnectionLifecycleOptions {
  readonly probeConnection?: (config: S3StorageConnection, credentials: ConnectionCredentials) => Promise<ConnectionTestResult>
  readonly listBuckets?: (publicConfig: S3StorageConnection['publicConfig'], credentials: ConnectionCredentials) => Promise<Omit<ListBucketsResult, 'source'>>
  readonly report?: (event: {
    readonly operation: string
    readonly connectionId?: string | null
    readonly connectionRevision?: string | null
    readonly status: 'succeeded' | 'failed'
    readonly durationMs?: number | null
    readonly errorCode?: string | null
  }) => void
}

export function createConnectionLifecycleHandlers(
  repository: ConnectionRepository,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
  options?: ConnectionLifecycleOptions,
) {
  const checkOwner = createMainFrameGuard(getOwner, documentUrl)
  const invoke = <Result>(event: BrowseEvent, action: (windowId: number) => Result, fallback: string): Result => {
    try {
      const windowId = checkOwner(event)
      return action(windowId)
    } catch (error) {
      throw mapConnectionError(error, fallback)
    }
  }
  const invokeAsync = async <Result>(event: BrowseEvent, action: () => Promise<Result>, fallback: string): Promise<Result> => {
    try {
      checkOwner(event)
      return await action()
    } catch (error) {
      throw mapConnectionError(error, fallback)
    }
  }
  return {
    lock: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.lockConnection(request), 'CONNECTION_SAVE_FAILED'),
    setLocked: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.setLocked(request), 'CONNECTION_SAVE_FAILED'),
    requestChallenge: (event: BrowseEvent, request: unknown) =>
      invoke(event, windowId => repository.requestChallenge(request, { windowId }), 'CONNECTION_SAVE_FAILED'),
    confirmChallenge: (event: BrowseEvent, request: unknown) =>
      invoke(event, windowId => repository.confirmChallenge(request, { windowId }), 'CONNECTION_SAVE_FAILED'),
    cancelChallenge: (event: BrowseEvent, request: unknown) =>
      invoke(event, windowId => repository.cancelChallenge(request, { windowId }), 'CONNECTION_SAVE_FAILED'),
    history: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.listHistory(request), 'CONNECTION_STORE_UNAVAILABLE'),
    restoreHistory: (event: BrowseEvent, request: unknown) =>
      invoke(event, windowId => repository.restoreFromHistory(request, { windowId }), 'CONNECTION_SAVE_FAILED'),
    tombstones: (event: BrowseEvent) =>
      invoke(event, () => repository.listTombstones(), 'CONNECTION_STORE_UNAVAILABLE'),
    restoreTombstone: (event: BrowseEvent, request: unknown) =>
      invoke(event, windowId => repository.restoreTombstone(request, { windowId }), 'CONNECTION_SAVE_FAILED'),
    purgeTombstone: (event: BrowseEvent, request: unknown) =>
      invoke(event, windowId => repository.purgeTombstone(request, { windowId }), 'CONNECTION_DELETE_FAILED'),
    previewNameRepair: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.previewLegacyNameRepair(request), 'CONNECTION_STORE_UNAVAILABLE'),
    applyNameRepair: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.commitLegacyNameRepair(request), 'CONNECTION_SAVE_FAILED'),
    testConnection: (event: BrowseEvent, request: unknown) =>
      invokeAsync(event, async () => {
        if (!options?.probeConnection) throw new Error('CONNECTION_PROBE_UNAVAILABLE')
        const { config, credentials } = repository.resolveForProbe(request)
        const result = await options.probeConnection(config, credentials)
        try {
          options.report?.({
            operation: 'connection.testConnection',
            connectionId: config.id,
            connectionRevision: config.revision,
            status: result.ok ? 'succeeded' : 'failed',
            durationMs: result.latencyMs,
            errorCode: result.errorCode,
          })
        } catch {}
        return result
      }, 'ENDPOINT_UNREACHABLE'),
    clearReviewFlag: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.clearReviewFlag(request), 'CONNECTION_SAVE_FAILED'),
    listBuckets: (event: BrowseEvent, request: unknown) =>
      invokeAsync(event, async (): Promise<ListBucketsResult> => {
        if (!options?.listBuckets) throw new Error('CONNECTION_PROBE_UNAVAILABLE')
        const resolved = repository.resolveForBucketList(request)
        const result = await options.listBuckets(resolved.publicConfig, resolved.credentials)
        try {
          options.report?.({
            operation: 'connection.listBuckets',
            connectionId: resolved.connectionId,
            connectionRevision: resolved.connectionRevision,
            status: result.ok ? 'succeeded' : 'failed',
            errorCode: result.errorCode,
          })
        } catch {}
        return Object.freeze({ ...result, source: resolved.source })
      }, 'ENDPOINT_UNREACHABLE'),
    listGroups: (event: BrowseEvent) =>
      invoke(event, () => repository.listGroups(), 'CONNECTION_STORE_UNAVAILABLE'),
    upsertGroup: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.upsertGroup(request), 'CONNECTION_SAVE_FAILED'),
    deleteGroup: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.deleteGroup(request), 'CONNECTION_SAVE_FAILED'),
    setGroup: (event: BrowseEvent, request: unknown) =>
      invoke(event, () => repository.setGroup(request), 'CONNECTION_SAVE_FAILED'),
  }
}

export interface CredentialHandlerOptions {
  readonly checkDurableRunReference?: (credentialId: string, credentialRevisions: readonly string[]) => Promise<boolean>
}

export function createCredentialHandlers(
  repository: ConnectionRepository,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
  options?: CredentialHandlerOptions,
) {
  const checkOwner = createMainFrameGuard(getOwner, documentUrl)
  const mapCredentialError = (error: unknown): Error => {
    const code = error instanceof Error ? error.message : ''
    const allowed = ['FORBIDDEN', 'INVALID_CREDENTIAL_REQUEST', 'INVALID_CREDENTIALS', 'CREDENTIAL_UNAVAILABLE',
      'CREDENTIAL_LIMIT', 'CREDENTIAL_ID_COLLISION', 'CREDENTIAL_REVISION_CONFLICT', 'CREDENTIAL_IN_USE',
      'CREDENTIAL_USAGE_UNVERIFIED', 'CREDENTIAL_REFERENCED_BY_HISTORY',
      'CONNECTION_REVISION_CONFLICT', 'CONNECTION_CONFIG_LOCKED', 'CONNECTION_DATA_READ_ONLY', 'CONNECTION_LIMIT',
      'UNLOCK_AUTHORIZATION_REQUIRED', 'CHALLENGE_UNAVAILABLE', 'CHALLENGE_EXPIRED', 'CHALLENGE_DISPLAY_NAME_MISMATCH',
      'AUTHORIZATION_INVALID', 'LEGACY_READONLY_PROTECTED', 'CREDENTIAL_RESELECT_REQUIRED',
      'CONNECTION_STORE_UNAVAILABLE', 'CONNECTION_STORE_WRITE_FAILED', 'SECURE_STORAGE_UNAVAILABLE']
    return new Error(allowed.includes(code) ? code : 'CREDENTIAL_OPERATION_FAILED')
  }
  const invoke = <Result>(event: BrowseEvent, request: unknown, action: (input: unknown, windowId: number) => Result): Result => {
    try {
      const windowId = checkOwner(event)
      if (Buffer.byteLength(JSON.stringify(request) || '', 'utf8') > 65536) throw new Error('INVALID_CREDENTIAL_REQUEST')
      return action(request, windowId)
    } catch (error) {
      throw mapCredentialError(error)
    }
  }
  return {
    list: (event: BrowseEvent) => invoke(event, null, () => repository.listCredentials()),
    create: (event: BrowseEvent, request: unknown) => invoke(event, request, value => repository.createCredential(value)),
    rename: (event: BrowseEvent, request: unknown) => invoke(event, request, value => repository.renameCredential(value)),
    rotate: (event: BrowseEvent, request: unknown) => invoke(event, request, (value, windowId) => repository.rotateCredential(value, { windowId })),
    remove: async (event: BrowseEvent, request: unknown) => {
      try {
        checkOwner(event)
        if (Buffer.byteLength(JSON.stringify(request) || '', 'utf8') > 65536) throw new Error('INVALID_CREDENTIAL_REQUEST')
        let durableRunReferenced: boolean | undefined
        if (options?.checkDurableRunReference && request && typeof request === 'object' && !Array.isArray(request)) {
          const id = (request as { id?: unknown }).id
          const revs = repository.credentialRevisionIds(id)
          if (typeof id === 'string' && revs) {
            durableRunReferenced = await options.checkDurableRunReference(id, revs)
          }
        }
        repository.deleteCredential(request, durableRunReferenced === undefined ? undefined : { durableRunReferenced })
      } catch (error) {
        throw mapCredentialError(error)
      }
    },
  }
}
