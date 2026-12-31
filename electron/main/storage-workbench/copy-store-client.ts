import { Worker } from 'node:worker_threads'
import type {
  CopyRunDetail,
  CopyRunPage,
  CopyStoreCommand,
  PolicyPreset,
  RunLedgerPage,
  TaskDefinition,
} from '../../common/storage-workbench/durable-copy'

export class CopyStoreUnavailable extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'CopyStoreUnavailable'
  }
}

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

type StoreCommand = CopyStoreCommand extends infer Command
  ? Command extends { id: number } ? Omit<Command, 'id'> : never
  : never

export class CopyStoreClient {
  readonly #worker: Worker
  readonly #pending = new Map<number, Pending>()
  #sequence = 0
  #ready: Promise<void>
  #closed = false

  constructor(workerFile: string, databasePath: string) {
    this.#worker = new Worker(workerFile, { workerData: { databasePath } })
    this.#ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new CopyStoreUnavailable('DATABASE_UNAVAILABLE')), 15000)
      this.#worker.once('message', (message: { type?: string; error?: string }) => {
        clearTimeout(timer)
        if (message?.type === 'ready') resolve()
        else reject(new CopyStoreUnavailable(message?.error ?? 'DATABASE_UNAVAILABLE'))
      })
      this.#worker.once('error', () => { clearTimeout(timer); reject(new CopyStoreUnavailable('DATABASE_UNAVAILABLE')) })
    })
    this.#ready.catch(() => {})
    this.#worker.on('message', (message: { type?: string; id?: number; success?: boolean; result?: unknown; error?: string }) => {
      if (message?.type !== 'result' || typeof message.id !== 'number') return
      const entry = this.#pending.get(message.id)
      if (!entry) return
      this.#pending.delete(message.id)
      if (message.success) entry.resolve(message.result)
      else entry.reject(new CopyStoreUnavailable(message.error ?? 'DATABASE_UNAVAILABLE'))
    })
    this.#worker.on('exit', () => {
      for (const entry of this.#pending.values()) entry.reject(new CopyStoreUnavailable('DATABASE_UNAVAILABLE'))
      this.#pending.clear()
    })
  }

  async call<Result>(command: StoreCommand): Promise<Result> {
    await this.#ready
    if (this.#closed) throw new CopyStoreUnavailable('DATABASE_UNAVAILABLE')
    const id = ++this.#sequence
    return new Promise<Result>((resolve, reject) => {
      this.#pending.set(id, { resolve: value => resolve(value as Result), reject })
      this.#worker.postMessage({ id, ...command })
    })
  }

  recordApproval(input: unknown): Promise<{ approvalId: string; specDigest: string }> {
    return this.call({ action: 'recordApproval', input: input as never })
  }

  acceptCopy(input: unknown): Promise<CopyRunDetail> {
    return this.call({ action: 'acceptCopy', input: input as never })
  }

  getRun(input: unknown): Promise<CopyRunDetail | null> {
    return this.call({ action: 'getRun', input: input as never })
  }

  listRuns(input: unknown): Promise<CopyRunPage> {
    return this.call({ action: 'listRuns', input: input as never })
  }

  recoverInterrupted(actorId: string): Promise<readonly CopyRunDetail[]> {
    return this.call({ action: 'recoverInterrupted', input: { actorId } as never })
  }

  listTasks(input: unknown): Promise<readonly TaskDefinition[]> {
    return this.call({ action: 'listTasks', input: input as never })
  }

  getTask(input: unknown): Promise<TaskDefinition | null> {
    return this.call({ action: 'getTask', input: input as never })
  }

  saveTask(input: unknown): Promise<TaskDefinition> {
    return this.call({ action: 'saveTask', input: input as never })
  }

  deleteTask(input: unknown): Promise<{ deleted: boolean }> {
    return this.call({ action: 'deleteTask', input: input as never })
  }

  listPresets(input: unknown): Promise<readonly PolicyPreset[]> {
    return this.call({ action: 'listPresets', input: input as never })
  }

  savePreset(input: unknown): Promise<PolicyPreset> {
    return this.call({ action: 'savePreset', input: input as never })
  }

  deletePreset(input: unknown): Promise<{ deleted: boolean }> {
    return this.call({ action: 'deletePreset', input: input as never })
  }

  hasActiveCredentialReference(input: { readonly actorId: string; readonly credentialRevisions: readonly string[] }): Promise<boolean> {
    return this.call({ action: 'hasActiveCredentialReference', input: input as never })
  }

  upsertLedgerItems(input: unknown): Promise<{ updatedCount: number; truncated: boolean }> {
    return this.call({ action: 'upsertLedgerItems', input: input as never })
  }

  finalizeLedger(input: unknown): Promise<{ finalized: boolean }> {
    return this.call({ action: 'finalizeLedger', input: input as never })
  }

  listLedger(input: unknown): Promise<RunLedgerPage> {
    return this.call({ action: 'listLedger', input: input as never })
  }

  deleteRun(input: unknown): Promise<{ deleted: boolean }> {
    return this.call({ action: 'deleteRun', input: input as never })
  }

  clearFinishedRuns(input: unknown): Promise<{ deletedCount: number }> {
    return this.call({ action: 'clearFinishedRuns', input: input as never })
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    try { await this.call({ action: 'close' }) } catch {}
    await this.#worker.terminate()
  }
}
