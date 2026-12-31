import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { CopyStoreError, DurableCopyStore } from './durable-copy-store'

if (isMainThread || !parentPort) throw new Error('WORKER_REQUIRED')
const port = parentPort
let store: DurableCopyStore | undefined

try {
  if (!workerData || typeof workerData !== 'object' || Object.keys(workerData).length !== 1 ||
      typeof workerData.databasePath !== 'string') throw new CopyStoreError('INVALID_REQUEST')
  store = new DurableCopyStore(workerData.databasePath)
  port.postMessage({ type: 'ready' })
} catch (error) {
  port.postMessage({ type: 'unavailable', error: error instanceof CopyStoreError ? error.code : 'DATABASE_UNAVAILABLE' })
  port.close()
}

if (store) {
  const repository = store
  port.on('message', (message: unknown) => {
    const command = message && typeof message === 'object' ? message as Record<string, unknown> : null
    const id = command && Number.isSafeInteger(command.id) && (command.id as number) > 0 ? command.id : null
    try {
      if (!command || id === null || Object.keys(command).some((key) => !['id', 'action', 'input'].includes(key))) {
        throw new CopyStoreError('INVALID_REQUEST')
      }
      let result: unknown
      switch (command.action) {
        case 'recordApproval': result = repository.recordApproval(command.input); break
        case 'acceptCopy': result = repository.acceptCopy(command.input); break
        case 'claimQueued': result = repository.claimQueued(command.input); break
        case 'markSubmitted': result = repository.markSubmitted(command.input); break
        case 'markRunning': result = repository.markRunning(command.input); break
        case 'markProgress': result = repository.markProgress(command.input); break
        case 'markFinished': result = repository.markFinished(command.input); break
        case 'markUnknown': result = repository.markUnknown(command.input); break
        case 'requestCancel': result = repository.requestCancel(command.input); break
        case 'markCancelled': result = repository.markCancelled(command.input); break
        case 'recoverInterrupted': result = repository.recoverInterrupted(command.input); break
        case 'getRun': result = repository.getRun(command.input); break
        case 'listRuns': result = repository.listRuns(command.input); break
        case 'listTasks': result = repository.listTasks(command.input); break
        case 'getTask': result = repository.getTask(command.input); break
        case 'saveTask': result = repository.saveTask(command.input); break
        case 'deleteTask': result = repository.deleteTask(command.input); break
        case 'listPresets': result = repository.listPresets(command.input); break
        case 'savePreset': result = repository.savePreset(command.input); break
        case 'deletePreset': result = repository.deletePreset(command.input); break
        case 'hasActiveCredentialReference': result = repository.hasActiveCredentialReference(command.input); break
        case 'upsertLedgerItems': result = repository.upsertLedgerItems(command.input); break
        case 'finalizeLedger': result = repository.finalizeLedger(command.input); break
        case 'listLedger': result = repository.listLedger(command.input); break
        case 'deleteRun': result = repository.deleteRun(command.input); break
        case 'clearFinishedRuns': result = repository.clearFinishedRuns(command.input); break
        case 'close':
          if (command.input !== undefined) throw new CopyStoreError('INVALID_REQUEST')
          repository.close()
          result = null
          break
        default: throw new CopyStoreError('INVALID_REQUEST')
      }
      port.postMessage({ type: 'result', id, success: true, result })
      if (command.action === 'close') port.close()
    } catch (error) {
      port.postMessage({ type: 'result', id, success: false, error: error instanceof CopyStoreError ? error.code : 'DATABASE_UNAVAILABLE' })
    }
  })
}
