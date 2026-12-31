import path from 'node:path'
import type { CopyValidationContext } from '../../common/storage-workbench/copy-spec'
import type { PolicyPreset, TaskDefinition, TaskEndpoint } from '../../common/storage-workbench/durable-copy'
import type { PreparedTaskPreview, SavePresetRequest, SaveTaskRequest, TaskResult } from '../../common/storage-workbench/task-ipc'
import type { BrowseEvent, BrowseOwner } from './browse-handler'
import { createMainFrameGuard } from './browse-handler'

export interface TaskStore {
  listTasks(input: { actorId: string }): Promise<readonly TaskDefinition[]>
  getTask(input: { actorId: string; taskId: string }): Promise<TaskDefinition | null>
  saveTask(input: SaveTaskRequest & { actorId: string }): Promise<TaskDefinition>
  deleteTask(input: { actorId: string; taskId: string }): Promise<{ deleted: boolean }>
  listPresets(input: { actorId: string }): Promise<readonly PolicyPreset[]>
  savePreset(input: SavePresetRequest & { actorId: string }): Promise<PolicyPreset>
  deletePreset(input: { actorId: string; presetId: string }): Promise<{ deleted: boolean }>
}

export interface TaskHandlerOptions {
  readonly actorId: string
  readonly store: TaskStore
  readonly context: () => CopyValidationContext
  readonly previewAttributed: (
    event: BrowseEvent,
    request: unknown,
    attribution: { readonly definitionId: string; readonly definitionRevision: number },
  ) => Promise<TaskResult<Omit<PreparedTaskPreview, 'taskId' | 'revision'>>>
}

const ALLOWED = new Set([
  'FORBIDDEN', 'INVALID_REQUEST', 'DATABASE_UNAVAILABLE', 'TASK_NOT_FOUND', 'PRESET_NOT_FOUND',
  'SESSION_GRANT_NOT_PERSISTABLE', 'CONNECTION_UNAVAILABLE', 'SCOPE_DENIED', 'UNEXPECTED_FIELD',
  'UNSUPPORTED_OPERATION', 'UNSUPPORTED_POLICY', 'NODE_MISMATCH', 'CAPABILITY_UNAVAILABLE',
  'CONNECTION_CHANGED', 'INVALID_PATH', 'OVERLAPPING_LOCATIONS', 'PREVIEW_FAILED',
  'PREVIEW_TIMEOUT', 'PREVIEW_LIST_FAILED', 'PREVIEW_UNAVAILABLE',
  'ENDPOINT_INVALID', 'REGION_INVALID', 'CREDENTIAL_INVALID',
  'SOURCE_ENDPOINT_MISSING', 'DESTINATION_ENDPOINT_MISSING',
  'SOURCE_CREDENTIAL_MISSING', 'DESTINATION_CREDENTIAL_MISSING',
])

function safeError(error: unknown, fallback: string): string {
  const code = error instanceof Error ? error.message : ''
  return ALLOWED.has(code) ? code : fallback
}

function insideRoot(root: string, candidate: string, platform: 'win32' | 'posix'): boolean {
  const impl = platform === 'win32' ? path.win32 : path.posix
  const rel = impl.relative(root, candidate)
  return !impl.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${impl.sep}`)
}

function assertPersistedLocalEndpoint(endpoint: TaskEndpoint, context: CopyValidationContext): void {
  if (endpoint.type !== 'local') return
  const platform = context.node.platform
  const impl = platform === 'win32' ? path.win32 : path.posix
  const normalized = impl.normalize(endpoint.path)
  const inPersisted = context.node.localRoots.some((root) => impl.isAbsolute(root) && insideRoot(root, normalized, platform))
  if (inPersisted) return
  const inSessionGrant = (context.node.sessionGrants ?? []).some((grant) =>
    impl.isAbsolute(grant.root) && insideRoot(grant.root, normalized, platform),
  )
  throw new Error(inSessionGrant ? 'SESSION_GRANT_NOT_PERSISTABLE' : 'SCOPE_DENIED')
}

function resolveLiveEndpoint(endpoint: TaskEndpoint, context: CopyValidationContext): Record<string, unknown> {
  if (endpoint.type === 'local') {
    assertPersistedLocalEndpoint(endpoint, context)
    return { type: 'local', nodeId: context.node.id, path: endpoint.path }
  }
  const connection = context.connections.find((candidate) => candidate.id === endpoint.connectionId)
  if (!connection) throw new Error('CONNECTION_UNAVAILABLE')
  return {
    type: 's3',
    connectionId: connection.id,
    connectionRevision: connection.revision,
    bucket: endpoint.bucket,
    prefix: endpoint.prefix,
  }
}

export function createTaskHandlers(
  options: TaskHandlerOptions,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
) {
  const owner = createMainFrameGuard(getOwner, documentUrl)

  const run = async <Value>(event: BrowseEvent, action: () => Promise<Value>, fallback: string): Promise<TaskResult<Value>> => {
    try {
      owner(event)
      return { success: true as const, value: await action() }
    } catch (error) {
      return { success: false as const, error: safeError(error, fallback) }
    }
  }

  return {
    listTasks: (event: BrowseEvent) => run(event, async () => {
      return options.store.listTasks({ actorId: options.actorId })
    }, 'DATABASE_UNAVAILABLE'),

    saveTask: (event: BrowseEvent, request: unknown) => run(event, async () => {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as SaveTaskRequest
      const liveContext = options.context()
      if (input.source) assertPersistedLocalEndpoint(input.source, liveContext)
      if (input.destination) assertPersistedLocalEndpoint(input.destination, liveContext)
      return options.store.saveTask({ ...input, actorId: options.actorId })
    }, 'INVALID_REQUEST'),

    deleteTask: (event: BrowseEvent, request: unknown) => run(event, async () => {
      const input = request as { taskId?: unknown }
      if (!input || typeof input.taskId !== 'string') throw new Error('INVALID_REQUEST')
      return options.store.deleteTask({ actorId: options.actorId, taskId: input.taskId })
    }, 'DATABASE_UNAVAILABLE'),

    listPresets: (event: BrowseEvent) => run(event, async () => {
      return options.store.listPresets({ actorId: options.actorId })
    }, 'DATABASE_UNAVAILABLE'),

    savePreset: (event: BrowseEvent, request: unknown) => run(event, async () => {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('INVALID_REQUEST')
      const input = request as SavePresetRequest
      return options.store.savePreset({ ...input, actorId: options.actorId })
    }, 'INVALID_REQUEST'),

    deletePreset: (event: BrowseEvent, request: unknown) => run(event, async () => {
      const input = request as { presetId?: unknown }
      if (!input || typeof input.presetId !== 'string') throw new Error('INVALID_REQUEST')
      return options.store.deletePreset({ actorId: options.actorId, presetId: input.presetId })
    }, 'DATABASE_UNAVAILABLE'),

    prepareRun: async (event: BrowseEvent, request: unknown): Promise<TaskResult<PreparedTaskPreview>> => {
      try {
        owner(event)
      } catch (error) {
        return { success: false, error: safeError(error, 'FORBIDDEN') }
      }
      const input = request as { taskId?: unknown }
      if (!input || typeof input.taskId !== 'string' || !input.taskId) {
        return { success: false, error: 'INVALID_REQUEST' }
      }
      let task: TaskDefinition | null
      try {
        task = await options.store.getTask({ actorId: options.actorId, taskId: input.taskId })
      } catch (error) {
        return { success: false, error: safeError(error, 'DATABASE_UNAVAILABLE') }
      }
      if (!task) return { success: false, error: 'TASK_NOT_FOUND' }
      const liveContext = options.context()
      let specRequestPayload: Record<string, unknown>
      try {
        specRequestPayload = {
          operation: task.operation,
          nodeId: liveContext.node.id,
          source: resolveLiveEndpoint(task.source, liveContext),
          destination: resolveLiveEndpoint(task.destination, liveContext),
          selection: task.selection,
          verification: task.verification,
          routePolicy: 'autoOnSelectedNode',
          options: task.options,
        }
      } catch (error) {
        return { success: false, error: safeError(error, 'CONNECTION_UNAVAILABLE') }
      }
      const previewed = await options.previewAttributed(event, specRequestPayload, {
        definitionId: task.taskId,
        definitionRevision: task.revision,
      })
      if (!previewed.success) return previewed
      return {
        success: true,
        value: {
          taskId: task.taskId,
          revision: task.revision,
          ...previewed.value,
        },
      }
    },
  }
}
