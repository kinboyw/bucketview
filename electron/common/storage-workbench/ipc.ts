import type { CopyExecutionSpec, CopySpecErrorCode } from './copy-spec'

export const STORAGE_WORKBENCH_IPC = Object.freeze({
  prepareCopy: 'storage-workbench:prepare-copy'
})

export type CopyPreparationResult = Readonly<{
  success: true
  stage: 'specificationOnly'
  spec: CopyExecutionSpec
  digest: string
}> | Readonly<{
  success: false
  error: CopySpecErrorCode | 'CONTEXT_UNAVAILABLE' | 'FORBIDDEN' | 'PREPARATION_UNAVAILABLE'
}>

export interface StorageWorkbenchBridge {
  prepareCopy(request: unknown): Promise<CopyPreparationResult>
}

declare global {
  interface Window {
    storageWorkbench: StorageWorkbenchBridge
  }
}
