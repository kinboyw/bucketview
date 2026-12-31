import type { CopyExecutionSpec } from '../../common/storage-workbench/copy-spec'
import type {
  CopyRunDetail,
  CopyRunStats,
  CopyStoreCommand,
  ReconcileLedgerItemInput,
} from '../../common/storage-workbench/durable-copy'
import type { RcdService } from './rcd-service'
import { CompileError, compileCopy, redactForLog, type ResolvedCredential, type S3EndpointConfig } from './spec-compiler'

export interface RunnerDependencies {
  readonly actorId: string
  readonly store: { call<Result>(command: Omit<CopyStoreCommand, 'id'>): Promise<Result> }
  readonly rcd: RcdService
  readonly resolveEndpoints: (spec: CopyExecutionSpec) => Promise<ReadonlyMap<string, S3EndpointConfig>>
  readonly resolveSecrets: (spec: CopyExecutionSpec) => Promise<ReadonlyMap<string, ResolvedCredential>>
  readonly report: (event: RunnerEvent) => void
  readonly pollIntervalMs?: number
}

export type RunnerEvent =
  | { readonly kind: 'claimed'; readonly runId: string }
  | { readonly kind: 'submitted'; readonly runId: string; readonly jobId: string }
  | { readonly kind: 'progress'; readonly runId: string; readonly stats: CopyRunStats }
  | { readonly kind: 'finished'; readonly runId: string; readonly status: string; readonly destination?: CopyExecutionSpec['destination'] }
  | { readonly kind: 'failed'; readonly runId: string; readonly code: string }

const ERROR_CODES = new Set(['SOURCE_ENDPOINT_MISSING', 'DESTINATION_ENDPOINT_MISSING', 'SOURCE_CREDENTIAL_MISSING',
  'DESTINATION_CREDENTIAL_MISSING', 'ENDPOINT_INVALID', 'REGION_INVALID', 'CREDENTIAL_INVALID',
  'LOCAL_PATH_INVALID', 'FILE_SELECTION_UNSUPPORTED', 'UNSUPPORTED_OPERATION',
  'RCD_NOT_READY', 'RCD_CALL_FAILED', 'RCD_JOB_NOT_FOUND', 'RCD_TIMEOUT', 'RCD_UNAVAILABLE', 'ENGINE_FAILED'])

export function safeRunnerCode(error: unknown): string {
  const code = error instanceof CompileError ? error.code : ''
  return ERROR_CODES.has(code) ? code : 'ENGINE_FAILED'
}

export function describeTransferError(
  rawError: string | null | undefined,
  fallbackCode = 'ENGINE_FAILED',
): { readonly code: string; readonly message: string } {
  const text = typeof rawError === 'string' ? redactForLog({ err: rawError }) : ''
  if (/AccessDenied|Forbidden|\b403\b|SignatureDoesNotMatch|InvalidAccessKeyId/i.test(text)) {
    return { code: 'ACCESS_DENIED', message: '存储访问权限不足或密钥无写入权限' }
  }
  if (/NoSuchBucket|bucket does not exist/i.test(text)) {
    return { code: 'BUCKET_NOT_FOUND', message: '源或目标存储桶不存在' }
  }
  if (/NoSuchKey|object not found|file does not exist|directory not found|\b404\b/i.test(text)) {
    return { code: 'OBJECT_NOT_FOUND', message: '源文件不存在或在传输前已被移除' }
  }
  if (/no space left|disk full|ENOSPC/i.test(text)) {
    return { code: 'DISK_FULL', message: '本地磁盘剩余空间不足' }
  }
  if (/corrupted on transfer|hash differ|sizes differ|etag|checksum/i.test(text)) {
    return { code: 'CHECKSUM_MISMATCH', message: '文件完整性校验不一致，已拦截损坏写入' }
  }
  if (/SlowDown|TooManyRequests|\b429\b|\b503\b/i.test(text)) {
    return { code: 'RATE_LIMITED', message: '存储服务端限流，重试后仍未恢复' }
  }
  if (/timeout|timed out|connection reset|ECONNREFUSED|ECONNRESET|\bEOF\b|broken pipe|dial tcp/i.test(text)) {
    return { code: 'NETWORK_INTERRUPTED', message: '网络连接中断或存储端点无响应' }
  }
  if (/permission denied|EACCES|EPERM|read-only file system|being used by another process/i.test(text)) {
    return { code: 'PATH_DENIED', message: '本地目录没有读写权限或文件被占用' }
  }
  if (fallbackCode === 'SOURCE_CREDENTIAL_MISSING' || fallbackCode === 'DESTINATION_CREDENTIAL_MISSING' || fallbackCode === 'CREDENTIAL_INVALID') {
    return { code: fallbackCode, message: '连接密钥不可用，请在配置中心核对凭据' }
  }
  if (fallbackCode === 'ENDPOINT_INVALID' || fallbackCode === 'SOURCE_ENDPOINT_MISSING' || fallbackCode === 'DESTINATION_ENDPOINT_MISSING') {
    return { code: fallbackCode, message: '存储连接端点配置无效或已不可用' }
  }
  return { code: ERROR_CODES.has(fallbackCode) ? fallbackCode : 'ENGINE_FAILED', message: '文件传输失败，可在技术参数与诊断中排查' }
}

interface RcdTransferredEntry {
  name?: unknown
  size?: unknown
  bytes?: unknown
  checked?: unknown
  error?: unknown
  completed_at?: unknown
}

interface RcdStats { bytes?: number; transfers?: number; totalTransfers?: number; checks?: number;
  errors?: number; speed?: number; eta?: number | null; elapsedTime?: number }

function normalizeStats(raw: unknown): CopyRunStats | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as RcdStats
  const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) && input >= 0 ? input : 0
  return Object.freeze({ bytes: number(value.bytes),
    transfers: number(value.totalTransfers ?? value.transfers), checks: number(value.checks),
    errors: number(value.errors), speed: number(value.speed),
    eta: typeof value.eta === 'number' && Number.isFinite(value.eta) && value.eta >= 0 ? value.eta : null,
    elapsed: number(value.elapsedTime) })
}

function jobStatus(body: unknown): { finished: boolean; success: boolean; error: string | null } {
  const value = body && typeof body === 'object' ? body as Record<string, unknown> : {}
  return { finished: value.finished === true, success: value.success === true,
    error: typeof value.error === 'string' && value.error ? value.error : null }
}

export class CopyRunner {
  #stopped = false
  readonly #ledgerCache = new Map<string, string>()
  #sawSucceededItem = false
  #sawFailedItem = false

  constructor(private readonly dependencies: RunnerDependencies) {}

  stop(): void { this.#stopped = true }

  async run(detail: CopyRunDetail): Promise<void> {
    const { store, rcd, actorId, report } = this.dependencies
    const runId = detail.runId
    this.#ledgerCache.clear()
    this.#sawSucceededItem = false
    this.#sawFailedItem = false
    let claimed: CopyRunDetail
    try {
      claimed = await store.call({ action: 'claimQueued', input: { actorId, runId } } as never)
    } catch { return }
    report({ kind: 'claimed', runId })
    let bwLeaseHeld = false
    try {
      const endpoints = await this.dependencies.resolveEndpoints(claimed.spec)
      const secrets = await this.dependencies.resolveSecrets(claimed.spec)
      const compiled = compileCopy({ spec: claimed.spec, endpoints, secrets })
      if (this.#stopped) return
      if (await this.#cancelRequested(runId)) {
        await this.#finalizeLedgerSafe(runId, 'cancelled', null, null)
        await store.call({ action: 'markCancelled', input: { actorId, runId } } as never)
        report({ kind: 'finished', runId, status: 'cancelled' })
        return
      }
      await rcd.start()
      const bwlimitKbps = typeof claimed.spec.options?.bwlimitKbps === 'number'
        && Number.isFinite(claimed.spec.options.bwlimitKbps)
        && claimed.spec.options.bwlimitKbps > 0
        ? Math.max(1, Math.round(claimed.spec.options.bwlimitKbps))
        : null
      if (bwlimitKbps !== null && typeof rcd.acquireBwLimit === 'function') {
        await rcd.acquireBwLimit(runId, bwlimitKbps)
        bwLeaseHeld = true
      }
      const submitted = await rcd.call(compiled.method, compiled.payload, 60000) as { jobid?: unknown }
      const jobId = typeof submitted?.jobid === 'string' || typeof submitted?.jobid === 'number'
        ? String(submitted.jobid) : ''
      if (!jobId) { await this.#fail(runId, 'ENGINE_FAILED', null); return }
      if (await this.#cancelRequested(runId)) {
        await this.#cancel(jobId)
        await this.#syncTransferred(runId, jobId, claimed.spec, true)
        await this.#finalizeLedgerSafe(runId, 'cancelled', null, null)
        await store.call({ action: 'markCancelled', input: { actorId, runId } } as never)
        report({ kind: 'finished', runId, status: 'cancelled' })
        return
      }
      await store.call({ action: 'markSubmitted', input: { actorId, runId, engineJobId: jobId } } as never)
      report({ kind: 'submitted', runId, jobId })
      await store.call({ action: 'markRunning', input: { actorId, runId } } as never)
      const polled = await this.#poll(runId, jobId, claimed.spec)
      if (polled.outcome === 'lost') {
        await this.#finalizeLedgerSafe(runId, 'unknown', 'INSTANCE_LOST', null)
        await store.call({ action: 'markUnknown', input: { actorId, runId, errorCode: 'INSTANCE_LOST' } } as never)
        return
      }
      if (polled.outcome === 'cancelled') {
        await this.#syncTransferred(runId, jobId, claimed.spec, true)
        await this.#finalizeLedgerSafe(runId, 'cancelled', null, null)
        await store.call({ action: 'markCancelled', input: { actorId, runId } } as never)
        report({ kind: 'finished', runId, status: 'cancelled' })
        return
      }
      if (polled.outcome === 'succeeded') {
        await this.#finalizeLedgerSafe(runId, 'succeeded', null, null)
        await store.call({ action: 'markFinished', input: { actorId, runId, status: 'succeeded', errorCode: null } } as never)
        report({ kind: 'finished', runId, status: 'succeeded', destination: claimed.spec.destination })
        return
      }
      const mapped = describeTransferError(polled.jobError, 'ENGINE_FAILED')
      const terminalStatus: 'partial' | 'failed' = this.#sawSucceededItem && this.#sawFailedItem ? 'partial' : 'failed'
      await this.#finalizeLedgerSafe(runId, terminalStatus, mapped.code, mapped.message)
      await store.call({ action: 'markFinished', input: { actorId, runId, status: terminalStatus, errorCode: 'ENGINE_FAILED' } } as never)
      report({ kind: 'finished', runId, status: terminalStatus, destination: claimed.spec.destination })
    } catch (error) {
      const code = safeRunnerCode(error)
      await this.#fail(runId, code, error instanceof Error ? error.message : null)
    } finally {
      this.#ledgerCache.clear()
      if (bwLeaseHeld && typeof rcd.releaseBwLimit === 'function') {
        await rcd.releaseBwLimit(runId)
      }
    }
  }

  async #fail(runId: string, code: string, rawMessage: string | null): Promise<void> {
    const { store, actorId, report } = this.dependencies
    const mapped = describeTransferError(rawMessage, code)
    await this.#finalizeLedgerSafe(runId, 'failed', mapped.code, mapped.message)
    try {
      await store.call({ action: 'markFinished', input: { actorId, runId, status: 'failed', errorCode: code } } as never)
      report({ kind: 'failed', runId, code })
    } catch {
      try { await store.call({ action: 'markUnknown', input: { actorId, runId, errorCode: code } } as never) } catch {}
      report({ kind: 'failed', runId, code })
    }
  }

  async #finalizeLedgerSafe(
    runId: string,
    runOutcome: 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'unknown',
    errorCode: string | null,
    errorMessage: string | null,
  ): Promise<void> {
    const { store, actorId } = this.dependencies
    try {
      await store.call({
        action: 'finalizeLedger',
        input: { actorId, runId, runOutcome, errorCode, errorMessage },
      } as never)
    } catch {}
  }

  async #syncTransferred(runId: string, jobId: string, spec: CopyExecutionSpec, flushAll = false): Promise<void> {
    const { store, rcd, actorId } = this.dependencies
    try {
      const raw = await rcd.call('core/transferred', { group: `job/${jobId}` }, 10000) as { transferred?: unknown }
      if (!Array.isArray(raw?.transferred) || raw.transferred.length === 0) return
      const entries = raw.transferred as RcdTransferredEntry[]
      const updates: ReconcileLedgerItemInput[] = []
      for (const entry of entries) {
        const rawName = typeof entry.name === 'string' ? entry.name.trim() : ''
        if (!rawName) continue
        const relPath = spec.selection.kind === 'file' &&
            (rawName === spec.selection.destinationName || rawName === spec.selection.sourceName)
          ? spec.selection.sourceName
          : rawName
        const size = typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0
          ? Math.floor(entry.size)
          : undefined
        const bytes = typeof entry.bytes === 'number' && Number.isFinite(entry.bytes) && entry.bytes >= 0
          ? Math.floor(entry.bytes)
          : 0
        const errText = typeof entry.error === 'string' && entry.error.trim() ? entry.error.trim() : ''
        const completedAt = typeof entry.completed_at === 'string' ? entry.completed_at : ''
        const isCompletedTime = Boolean(completedAt && !completedAt.startsWith('0001-01-01'))

        let outcome: ReconcileLedgerItemInput['outcome'] = 'running'
        let errorCode: string | null = null
        let errorMessage: string | null = null
        if (errText) {
          const mapped = describeTransferError(errText, 'ENGINE_FAILED')
          outcome = 'failed'
          errorCode = mapped.code
          errorMessage = mapped.message
          this.#sawFailedItem = true
        } else if (entry.checked === true && bytes === 0 && (size ?? 0) > 0 && isCompletedTime) {
          outcome = 'skipped'
        } else if (isCompletedTime || flushAll) {
          outcome = 'succeeded'
          this.#sawSucceededItem = true
        }

        const fingerprint = `${outcome}:${bytes}:${errorCode ?? ''}`
        if (!flushAll && this.#ledgerCache.get(relPath) === fingerprint) continue
        this.#ledgerCache.set(relPath, fingerprint)
        updates.push({
          relPath,
          ...(size !== undefined ? { size } : {}),
          outcome,
          bytesTransferred: outcome === 'succeeded' && bytes === 0 && (size ?? 0) > 0 ? size! : bytes,
          errorCode,
          errorMessage,
        })
      }
      if (updates.length > 0) {
        await store.call({
          action: 'upsertLedgerItems',
          input: { actorId, runId, items: updates, totalObservedCount: entries.length },
        } as never)
      }
    } catch {}
  }

  async #poll(
    runId: string,
    jobId: string,
    spec: CopyExecutionSpec,
  ): Promise<{ outcome: 'succeeded' | 'failed' | 'lost' | 'cancelled'; jobError: string | null }> {
    const { rcd } = this.dependencies
    const interval = this.dependencies.pollIntervalMs ?? 750
    let misses = 0
    while (!this.#stopped) {
      if (await this.#cancelRequested(runId)) {
        const cancelled = await this.#cancel(jobId)
        return { outcome: cancelled, jobError: null }
      }
      let status: ReturnType<typeof jobStatus>
      try {
        status = jobStatus(await rcd.call('job/status', { jobid: jobId }, 15000))
        misses = 0
      } catch (error) {
        if (error instanceof Error && error.message === 'RCD_JOB_NOT_FOUND') return { outcome: 'lost', jobError: null }
        if (++misses >= 3) return { outcome: 'lost', jobError: null }
        await new Promise(resolve => setTimeout(resolve, interval))
        continue
      }
      if (status.finished) {
        await this.#sampleFinalProgress(runId, jobId)
        await this.#syncTransferred(runId, jobId, spec, status.success)
        if (status.success) return { outcome: 'succeeded', jobError: null }
        if (/not found/i.test(status.error ?? '') && !this.#sawFailedItem) return { outcome: 'lost', jobError: status.error }
        return { outcome: 'failed', jobError: status.error }
      }
      await this.#sampleProgress(runId, jobId)
      await this.#syncTransferred(runId, jobId, spec, false)
      await new Promise(resolve => setTimeout(resolve, interval))
    }
    return { outcome: 'lost', jobError: null }
  }

  async #sampleProgress(runId: string, jobId: string): Promise<boolean> {
    const { store, rcd, actorId, report } = this.dependencies
    try {
      const stats = normalizeStats(await rcd.call('core/stats', { group: `job/${jobId}` }, 10000))
      if (!stats) return false
      await store.call({ action: 'markProgress', input: { actorId, runId, stats } } as never)
      report({ kind: 'progress', runId, stats })
      return true
    } catch {
      return false
    }
  }

  async #sampleFinalProgress(runId: string, jobId: string): Promise<void> {
    const { store, rcd, actorId } = this.dependencies
    for (const group of [`job/${jobId}`, undefined]) {
      try {
        const stats = normalizeStats(await rcd.call('core/stats', group ? { group } : {}, 10000))
        if (stats && (stats.bytes > 0 || stats.transfers > 0)) {
          await store.call({ action: 'markProgress', input: { actorId, runId, stats } } as never)
          return
        }
      } catch {}
    }
  }

  async #cancelRequested(runId: string): Promise<boolean> {
    try {
      const detail = await this.dependencies.store.call({ action: 'getRun',
        input: { actorId: this.dependencies.actorId, runId } } as never) as { status?: string } | null
      return detail?.status === 'cancelling'
    } catch {
      return false
    }
  }

  async #cancel(jobId: string): Promise<'cancelled'> {
    const { rcd } = this.dependencies
    try { await rcd.call('job/stop', { jobid: jobId }, 20000) } catch {}
    let misses = 0
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      try {
        const status = jobStatus(await rcd.call('job/status', { jobid: jobId }, 15000))
        misses = 0
        if (status.finished) break
      } catch {
        if (++misses >= 3) break
      }
      await new Promise(resolve => setTimeout(resolve, this.dependencies.pollIntervalMs ?? 750))
    }
    return 'cancelled'
  }
}

export { redactForLog }
