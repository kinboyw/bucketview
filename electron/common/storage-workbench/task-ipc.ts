import type { PolicyPreset, TaskDefinition, TaskEndpoint } from './durable-copy'
import type { CopySelection, TransferExecutionOptions, TransferOperation } from './copy-spec'
import type { PreviewItemView } from './run-ipc'

export const TASK_IPC = Object.freeze({
  listTasks: 'storage-workbench:list-tasks',
  saveTask: 'storage-workbench:save-task',
  deleteTask: 'storage-workbench:delete-task',
  listPresets: 'storage-workbench:list-presets',
  savePreset: 'storage-workbench:save-preset',
  deletePreset: 'storage-workbench:delete-preset',
  prepareRun: 'storage-workbench:prepare-task-run',
})

export type TaskResult<Value> =
  | { readonly success: true; readonly value: Value }
  | { readonly success: false; readonly error: string }

export interface SaveTaskRequest {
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

export interface SavePresetRequest {
  readonly presetId?: string
  readonly name: string
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly options: TransferExecutionOptions
}

export interface PreparedTaskPreview {
  readonly taskId: string
  readonly revision: number
  readonly previewId: string
  readonly action: TransferOperation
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
}

export interface TaskBridge {
  listTasks(): Promise<TaskResult<readonly TaskDefinition[]>>
  saveTask(request: SaveTaskRequest): Promise<TaskResult<TaskDefinition>>
  deleteTask(request: { taskId: string }): Promise<TaskResult<{ deleted: boolean }>>
  listPresets(): Promise<TaskResult<readonly PolicyPreset[]>>
  savePreset(request: SavePresetRequest): Promise<TaskResult<PolicyPreset>>
  deletePreset(request: { presetId: string }): Promise<TaskResult<{ deleted: boolean }>>
  prepareRun(request: { taskId: string }): Promise<TaskResult<PreparedTaskPreview>>
}

declare global {
  interface Window {
    workbenchTasks: TaskBridge
  }
}
