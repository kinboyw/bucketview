import { createHash, randomUUID } from 'node:crypto'
import type { S3StorageConnection } from '../../../src/common/storage-connection'
import type { CopyRunStats } from '../../common/storage-workbench/durable-copy'
import type {
  DiagnosticErrorEvent,
  DiagnosticEventRecord,
  DiagnosticExportBundle,
  DiagnosticProcessRole,
  DiagnosticPushBatch,
  DiagnosticQueryRequest,
  DiagnosticQueryResponse,
  DiagnosticRequestEvent,
  DiagnosticSettingsSnapshot,
  MetricFreshness,
  MetricsSummaryResponse,
  QuotaQueryRequest,
  QuotaSnapshot,
  RunMetricView,
} from '../../common/storage-workbench/diagnostics-ipc'

export const DIAGNOSTICS_MAX_EVENTS = 2000
export const DIAGNOSTICS_MAX_BYTES = 8 * 1024 * 1024
export const DIAGNOSTICS_MAX_EVENT_BYTES = 4096
export const DIAGNOSTICS_QUERY_LIMIT_MAX = 200
export const DIAGNOSTICS_PUSH_INTERVAL_MS = 200
export const DIAGNOSTICS_PUSH_BATCH_MAX = 100
export const DEFAULT_TIMED_DEBUG_MINUTES = 15
export const QUOTA_CACHE_TTL_MS = 60 * 1000

const SENSITIVE_TEXT_PATTERNS: readonly [RegExp, string][] = [
  [/([?&](?:X-Amz-[A-Za-z-]+|Signature|AWSAccessKeyId|AccessKeyId|SecretAccessKey|SecurityToken|token|sig|key|secret)=)[^&\s"'`]+/gi, '$1<redacted>'],
  [/(Authorization|Cookie|Set-Cookie|X-Amz-Security-Token)\s*[:=]\s*[^\r\n,;]+/gi, '$1: <redacted>'],
  [/(https?:\/\/[^/\s?#"']+)(\/[^\s?#"']*)(\?[^\s#"']+)/gi, '$1/<redacted>'],
  [/[A-Za-z]:\\(?:[^\s"'<>|*?]+\\)*[^\s"'<>|*?]+/g, '<local-path>'],
  [/\/(?:home|Users|var|tmp|mnt)\/[^\s"']+/g, '<local-path>'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{12,}\b/g, '<redacted-key>'],
]

export function sanitizeDiagnosticText(input: string, maxLength = 400): string {
  if (!input) return ''
  let text = String(input)
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    text = text.replace(pattern, replacement)
  }
  text = text.replace(/[\r\n\t]+/g, ' ').trim()
  if (text.length <= maxLength) return text
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`
}

export interface DiagnosticsServiceOptions {
  readonly isPackaged?: boolean
  readonly nowMs?: () => number
  readonly monoMs?: () => number
  readonly nodeId?: string
  readonly instanceId?: string
  readonly quotaProbe?: (connection: S3StorageConnection, scopeKey: string) => Promise<Partial<QuotaSnapshot> | null>
}

interface InternalSubscriber {
  readonly ownerId: number
  readonly send: (batch: DiagnosticPushBatch) => void
  pending: DiagnosticEventRecord[]
  gap: boolean
}

interface RunMetricTracker {
  runId: string
  nodeId: string
  status: string
  completedBytes: number
  totalBytes: number | null
  serverSideCopiedBytes: number | null
  prevSampleBytes: number
  prevSampleMonoMs: number
  lastSampleMonoMs: number
  lastSampleUtcMs: number
  rateBps: number | null
  retries: number
  failures: number
}

export class DiagnosticsService {
  readonly #isPackaged: boolean
  readonly #nowMs: () => number
  readonly #monoMs: () => number
  readonly #nodeId: string
  readonly #instanceId: string
  readonly #sessionSalt = randomUUID()
  readonly #quotaProbe?: (connection: S3StorageConnection, scopeKey: string) => Promise<Partial<QuotaSnapshot> | null>

  #buffer: { event: DiagnosticEventRecord; bytes: number }[] = []
  #bufferBytes = 0
  #sequence = 0
  #droppedEvents = 0
  #collectorErrors = 0
  #lastCollectorWarnMs = 0
  #timedDebugExpiresAt: number | null = null
  #dedupErrorIds = new Set<string>()
  #subscribers = new Map<number, InternalSubscriber>()
  #pushTimer: ReturnType<typeof setTimeout> | null = null
  #runMetrics = new Map<string, RunMetricTracker>()
  #quotaCache = new Map<string, QuotaSnapshot>()
  #requestCount = 0
  #retryCount = 0
  #failureCount = 0

  constructor(options: DiagnosticsServiceOptions = {}) {
    this.#isPackaged = Boolean(options.isPackaged)
    this.#nowMs = options.nowMs ?? (() => Date.now())
    this.#monoMs = options.monoMs ?? (() => performance.now())
    this.#nodeId = options.nodeId ?? 'local-desktop'
    this.#instanceId = options.instanceId ?? randomUUID()
    this.#quotaProbe = options.quotaProbe
  }

  aliasLocation(bucket?: string | null, rawPath?: string | null): string {
    return createHash('sha256')
      .update(this.#sessionSalt)
      .update('\0')
      .update(bucket || '')
      .update('\0')
      .update(rawPath || '')
      .digest('hex')
      .slice(0, 12)
  }

  isDetailedCaptureActive(): boolean {
    if (!this.#isPackaged) return true
    if (this.#timedDebugExpiresAt === null) return false
    if (this.#nowMs() >= this.#timedDebugExpiresAt) {
      this.#timedDebugExpiresAt = null
      return false
    }
    return true
  }

  setTimedDebug(enabled: boolean, durationMinutes = DEFAULT_TIMED_DEBUG_MINUTES): DiagnosticSettingsSnapshot {
    if (!enabled) {
      this.#timedDebugExpiresAt = null
    } else {
      const clampedMinutes = Math.min(60, Math.max(1, Math.round(durationMinutes)))
      this.#timedDebugExpiresAt = this.#nowMs() + clampedMinutes * 60 * 1000
    }
    return this.getSettings()
  }

  getSettings(): DiagnosticSettingsSnapshot {
    const detailed = this.isDetailedCaptureActive()
    return Object.freeze({
      isPackaged: this.#isPackaged,
      detailedRequestCapture: detailed,
      timedDebugEnabled: this.#timedDebugExpiresAt !== null && this.#nowMs() < this.#timedDebugExpiresAt,
      timedDebugExpiresAt: this.#timedDebugExpiresAt,
      droppedEvents: this.#droppedEvents,
      bufferedCount: this.#buffer.length,
      bufferedBytes: this.#bufferBytes,
      maxEvents: DIAGNOSTICS_MAX_EVENTS,
      maxBytes: DIAGNOSTICS_MAX_BYTES,
      collectorErrors: this.#collectorErrors,
    })
  }

  recordRequest(input: {
    operationId?: string
    requestId?: string
    parentRequestId?: string | null
    attempt?: number
    processRole?: DiagnosticProcessRole
    paneId?: string | null
    connectionId?: string | null
    connectionRevision?: string | null
    nodeId?: string
    runId?: string | null
    operation: string
    sourceKind: 'sdk' | 'rc' | 'ipc' | 'cache'
    cacheHit?: boolean
    status: 'started' | 'succeeded' | 'failed' | 'canceled'
    errorCode?: string | null
    httpStatus?: number | null
    serviceRequestId?: string | null
    locationAlias?: string | null
    durationMs?: number | null
  }): DiagnosticRequestEvent | null {
    try {
      if (input.status !== 'started') {
        this.#requestCount += 1
        if ((input.attempt ?? 1) > 1) this.#retryCount += 1
        if (input.status === 'failed') this.#failureCount += 1
      }
      // 仅在关闭详细请求采样的发布态抑制非失败请求细节；失败或终端拒绝始终保留必要线索。
      if (input.status !== 'failed' && !this.isDetailedCaptureActive()) return null

      const sequence = ++this.#sequence
      const event: DiagnosticRequestEvent = Object.freeze({
        kind: 'request',
        schemaVersion: 1,
        sequence,
        operationId: sanitizeDiagnosticText(input.operationId || randomUUID(), 64),
        requestId: sanitizeDiagnosticText(input.requestId || randomUUID(), 64),
        parentRequestId: input.parentRequestId ? sanitizeDiagnosticText(input.parentRequestId, 64) : null,
        attempt: Math.max(1, Math.round(input.attempt ?? 1)),
        processRole: input.processRole ?? 'main',
        paneId: input.paneId ? sanitizeDiagnosticText(input.paneId, 64) : null,
        connectionId: input.connectionId ? sanitizeDiagnosticText(input.connectionId, 64) : null,
        connectionRevision: input.connectionRevision ? sanitizeDiagnosticText(input.connectionRevision, 64) : null,
        nodeId: sanitizeDiagnosticText(input.nodeId || this.#nodeId, 64),
        runId: input.runId ? sanitizeDiagnosticText(input.runId, 64) : null,
        operation: sanitizeDiagnosticText(input.operation, 80),
        sourceKind: input.sourceKind,
        cacheHit: Boolean(input.cacheHit),
        status: input.status,
        errorCode: input.errorCode ? sanitizeDiagnosticText(input.errorCode, 80) : null,
        httpStatus: typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus) ? input.httpStatus : null,
        serviceRequestId: input.serviceRequestId ? sanitizeDiagnosticText(input.serviceRequestId, 80) : null,
        locationAlias: input.locationAlias ? sanitizeDiagnosticText(input.locationAlias, 32) : null,
        utcMs: this.#nowMs(),
        monoMs: Math.round(this.#monoMs()),
        durationMs: typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : null,
      })
      this.#enqueue(event)
      return event
    } catch {
      this.#noteCollectorFailure()
      return null
    }
  }

  recordError(input: {
    errorId?: string
    origin: DiagnosticProcessRole | 'sdk'
    code: string
    message: string
    stack?: string | null
    requestId?: string | null
    operationId?: string | null
    runId?: string | null
    paneId?: string | null
  }): DiagnosticErrorEvent | null {
    try {
      const errorId = sanitizeDiagnosticText(input.errorId || randomUUID(), 64)
      if (this.#dedupErrorIds.has(errorId)) return null
      this.#dedupErrorIds.add(errorId)
      if (this.#dedupErrorIds.size > 500) {
        const first = this.#dedupErrorIds.values().next().value
        if (first) this.#dedupErrorIds.delete(first)
      }

      const sequence = ++this.#sequence
      const safeStack = this.#subscribers.size > 0 || !this.#isPackaged
        ? (input.stack ? sanitizeDiagnosticText(input.stack, 1000) : null)
        : null
      const event: DiagnosticErrorEvent = Object.freeze({
        kind: 'error',
        schemaVersion: 1,
        sequence,
        errorId,
        origin: input.origin,
        code: sanitizeDiagnosticText(input.code || 'UNKNOWN_ERROR', 80),
        safeMessage: sanitizeDiagnosticText(input.message || 'Operation failed', 360),
        safeStack,
        requestId: input.requestId ? sanitizeDiagnosticText(input.requestId, 64) : null,
        operationId: input.operationId ? sanitizeDiagnosticText(input.operationId, 64) : null,
        runId: input.runId ? sanitizeDiagnosticText(input.runId, 64) : null,
        paneId: input.paneId ? sanitizeDiagnosticText(input.paneId, 64) : null,
        utcMs: this.#nowMs(),
        monoMs: Math.round(this.#monoMs()),
      })
      this.#enqueue(event)
      return event
    } catch {
      this.#noteCollectorFailure()
      return null
    }
  }

  recordRunSample(input: {
    runId: string
    status: string
    nodeId?: string
    stats?: CopyRunStats | null
    totalBytes?: number | null
    serverSideCopiedBytes?: number | null
    isRetry?: boolean
    isFailure?: boolean
  }): void {
    try {
      const nowUtc = this.#nowMs()
      const nowMono = this.#monoMs()
      const nodeId = input.nodeId || this.#nodeId
      const existing = this.#runMetrics.get(input.runId)
      const bytes = Math.max(0, input.stats?.bytes ?? existing?.completedBytes ?? 0)
      if (!existing) {
        this.#runMetrics.set(input.runId, {
          runId: input.runId,
          nodeId,
          status: input.status,
          completedBytes: bytes,
          totalBytes: input.totalBytes ?? null,
          serverSideCopiedBytes: input.serverSideCopiedBytes ?? null,
          prevSampleBytes: bytes,
          prevSampleMonoMs: nowMono,
          lastSampleMonoMs: nowMono,
          lastSampleUtcMs: nowUtc,
          rateBps: null,
          retries: input.isRetry ? 1 : 0,
          failures: input.isFailure ? 1 : 0,
        })
        if (this.#runMetrics.size > 200) {
          const oldest = this.#runMetrics.keys().next().value
          if (oldest) this.#runMetrics.delete(oldest)
        }
        return
      }
      // 计数器回退或状态重启时重设基线，避免负速率或虚假尖峰。
      if (bytes < existing.prevSampleBytes || existing.status !== input.status && (input.status === 'running' && existing.status !== 'submitted')) {
        existing.prevSampleBytes = bytes
        existing.prevSampleMonoMs = nowMono
        existing.rateBps = null
      } else {
        const dtMs = nowMono - existing.prevSampleMonoMs
        if (dtMs >= 200) {
          const deltaBytes = Math.max(0, bytes - existing.prevSampleBytes)
          existing.rateBps = Math.round((deltaBytes * 1000) / dtMs)
          existing.prevSampleBytes = bytes
          existing.prevSampleMonoMs = nowMono
        }
      }
      existing.status = input.status
      existing.completedBytes = bytes
      if (input.totalBytes !== undefined) existing.totalBytes = input.totalBytes
      if (input.serverSideCopiedBytes !== undefined) existing.serverSideCopiedBytes = input.serverSideCopiedBytes
      if (input.isRetry) existing.retries += 1
      if (input.isFailure) existing.failures += 1
      existing.lastSampleMonoMs = nowMono
      existing.lastSampleUtcMs = nowUtc
    } catch {
      this.#noteCollectorFailure()
    }
  }

  getMetricsSummary(): MetricsSummaryResponse {
    const nowUtc = this.#nowMs()
    const nowMono = this.#monoMs()
    const runs: RunMetricView[] = []
    let activeTotalRate = 0
    let hasLiveRun = false

    for (const tracker of this.#runMetrics.values()) {
      const isTerminal = ['succeeded', 'failed', 'cancelled', 'unknown'].includes(tracker.status)
      const isActive = tracker.status === 'running' || tracker.status === 'cancelling'
      const sampleAgeMs = nowMono - tracker.lastSampleMonoMs
      let freshness: MetricFreshness = 'unknown'
      let payloadRateBps: number | null = null
      if (isActive) {
        if (sampleAgeMs > 15000) {
          freshness = 'stale'
          payloadRateBps = null
        } else {
          freshness = tracker.rateBps !== null ? 'live' : 'unknown'
          payloadRateBps = tracker.rateBps
          if (payloadRateBps !== null) {
            activeTotalRate += payloadRateBps
            hasLiveRun = true
          }
        }
      } else if (isTerminal) {
        freshness = 'stale'
        payloadRateBps = null
      }
      runs.push(Object.freeze({
        runId: tracker.runId,
        status: tracker.status,
        nodeId: tracker.nodeId,
        scope: 'run',
        source: tracker.completedBytes > 0 || isActive ? 'rclone-rc' : 'none',
        payloadRateBps,
        completedBytes: tracker.completedBytes,
        totalBytes: tracker.totalBytes,
        serverSideCopiedBytes: tracker.serverSideCopiedBytes,
        retries: tracker.retries,
        failures: tracker.failures,
        freshness,
        sampledAt: tracker.lastSampleUtcMs,
        note: '基于单调时钟间隔计算的 rclone 逻辑载荷口径（不含浏览/预览流量）。',
      }))
    }
    runs.sort((a, b) => b.sampledAt - a.sampledAt)

    return Object.freeze({
      sampledAt: nowUtc,
      runs: Object.freeze(runs.slice(0, 50)),
      nodeId: this.#nodeId,
      nodeRateBps: hasLiveRun ? activeTotalRate : null,
      nodeFreshness: hasLiveRun ? 'live' : (runs.length > 0 ? 'stale' : 'unknown'),
      requestCount: this.#requestCount,
      retryCount: this.#retryCount,
      failureCount: this.#failureCount,
      note: '仅汇总活跃传输执行器的载荷速率，未知或过期状态返回 null。',
    })
  }

  async getQuota(connection: S3StorageConnection, request: QuotaQueryRequest): Promise<QuotaSnapshot> {
    const scopeKey = request.scopeKey || 'default'
    const cacheKey = `${connection.id}:${connection.revision}:${scopeKey}`
    const now = this.#nowMs()
    const cached = this.#quotaCache.get(cacheKey)
    if (!request.refresh && cached && now < cached.expiresAt) {
      return cached
    }
    const scopeLabel = connection.scopePolicy.kind === 'allAuthorizedBuckets'
      ? '全部授权 Bucket'
      : connection.scopePolicy.kind === 'bucket'
        ? connection.scopePolicy.bucket
        : `${connection.scopePolicy.bucket}/${connection.scopePolicy.prefix}`

    if (this.#quotaProbe) {
      try {
        const probed = await this.#quotaProbe(connection, scopeKey)
        if (probed) {
          const snap: QuotaSnapshot = Object.freeze({
            connectionId: connection.id,
            connectionRevision: connection.revision,
            nodeId: this.#nodeId,
            instanceId: this.#instanceId,
            provider: connection.publicConfig.s3Provider || 'Other',
            capability: probed.capability ?? 'supported',
            readStatus: probed.readStatus ?? 'ready',
            scopeLabel: probed.scopeLabel ?? scopeLabel,
            limitStatus: probed.limitStatus ?? 'unknown',
            usedBytes: probed.usedBytes ?? null,
            limitBytes: probed.limitBytes ?? null,
            availableBytes: probed.availableBytes ?? null,
            objectCount: probed.objectCount ?? null,
            limitNature: probed.limitNature ?? 'informational',
            apiSource: probed.apiSource ?? 'provider-api',
            sampledAt: now,
            expiresAt: now + QUOTA_CACHE_TTL_MS,
            note: probed.note ?? '已按当前连接修订与作用域采集配额快照。',
          })
          this.#quotaCache.set(cacheKey, snap)
          return snap
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : ''
        const denied = /403|AccessDenied|AUTH_FAILED/i.test(msg)
        if (cached) {
          const stale: QuotaSnapshot = Object.freeze({
            ...cached,
            readStatus: denied ? 'denied' : 'stale',
            note: denied ? '上次配额刷新权限被拒绝，当前展示过期快照。' : '刷新失败，保留上一次有效样本（stale）。',
          })
          this.#quotaCache.set(cacheKey, stale)
          return stale
        }
        return Object.freeze({
          connectionId: connection.id,
          connectionRevision: connection.revision,
          nodeId: this.#nodeId,
          instanceId: this.#instanceId,
          provider: connection.publicConfig.s3Provider || 'Other',
          capability: 'unknown',
          readStatus: denied ? 'denied' : 'error',
          scopeLabel,
          limitStatus: 'unknown',
          usedBytes: null,
          limitBytes: null,
          availableBytes: null,
          objectCount: null,
          limitNature: 'none',
          apiSource: 'none',
          sampledAt: now,
          expiresAt: now + 15000,
          note: denied ? '配额查询权限不足（403），禁止据此判定后端不支持。' : '配额查询失败，不以本地磁盘或全桶扫描替代。',
        })
      }
    }

    const unsupported: QuotaSnapshot = Object.freeze({
      connectionId: connection.id,
      connectionRevision: connection.revision,
      nodeId: this.#nodeId,
      instanceId: this.#instanceId,
      provider: connection.publicConfig.s3Provider || 'Other',
      capability: 'unsupported',
      readStatus: 'ready',
      scopeLabel,
      limitStatus: 'unknown',
      usedBytes: null,
      limitBytes: null,
      availableBytes: null,
      objectCount: null,
      limitNature: 'none',
      apiSource: 's3-standard-unsupported',
      sampledAt: now,
      expiresAt: now + QUOTA_CACHE_TTL_MS,
      note: '后端未提供统一配额 API（禁止全桶扫描或将本地盘空间当作 S3 配额）。',
    })
    this.#quotaCache.set(cacheKey, unsupported)
    return unsupported
  }

  query(request: DiagnosticQueryRequest = {}): DiagnosticQueryResponse {
    const limit = Math.min(DIAGNOSTICS_QUERY_LIMIT_MAX, Math.max(1, Math.round(request.limit ?? 100)))
    const sinceSequence = typeof request.sinceSequence === 'number' && request.sinceSequence >= 0 ? request.sinceSequence : null
    const oldestSeq = this.#buffer.length > 0 ? this.#buffer[0].event.sequence : this.#sequence + 1
    const gap = sinceSequence !== null && sinceSequence + 1 < oldestSeq && this.#droppedEvents > 0

    const filtered: DiagnosticEventRecord[] = []
    for (let i = this.#buffer.length - 1; i >= 0; i -= 1) {
      const ev = this.#buffer[i].event
      if (sinceSequence !== null && ev.sequence <= sinceSequence) break
      if (request.kind === 'requests' && ev.kind !== 'request') continue
      if (request.kind === 'errors' && ev.kind !== 'error') continue
      if (request.paneId && ev.paneId !== request.paneId) continue
      if (request.runId && ev.runId !== request.runId) continue
      if (ev.kind === 'request') {
        if (request.connectionId && ev.connectionId !== request.connectionId) continue
        if (request.status && ev.status !== request.status) continue
      }
      filtered.push(ev)
      if (filtered.length >= limit) break
    }
    filtered.reverse()

    return Object.freeze({
      events: Object.freeze(filtered),
      droppedEvents: this.#droppedEvents,
      latestSequence: this.#sequence,
      gap,
      bufferedCount: this.#buffer.length,
      bufferedBytes: this.#bufferBytes,
    })
  }

  subscribe(ownerId: number, send: (batch: DiagnosticPushBatch) => void): { subscribed: boolean } {
    this.#subscribers.set(ownerId, { ownerId, send, pending: [], gap: false })
    return { subscribed: true }
  }

  unsubscribe(ownerId: number): void {
    this.#subscribers.delete(ownerId)
    if (this.#subscribers.size === 0 && this.#pushTimer) {
      clearTimeout(this.#pushTimer)
      this.#pushTimer = null
    }
  }

  exportBundle(request: DiagnosticQueryRequest = {}): DiagnosticExportBundle {
    return Object.freeze({
      schemaVersion: 1,
      exportedAt: new Date(this.#nowMs()).toISOString(),
      settings: this.getSettings(),
      metrics: this.getMetricsSummary(),
      quotas: Object.freeze([...this.#quotaCache.values()]),
      query: this.query(request),
    })
  }

  dispose(): void {
    this.#subscribers.clear()
    if (this.#pushTimer) {
      clearTimeout(this.#pushTimer)
      this.#pushTimer = null
    }
  }

  #enqueue(rawEvent: DiagnosticEventRecord): void {
    let encoded = JSON.stringify(rawEvent)
    let event = rawEvent
    if (Buffer.byteLength(encoded, 'utf8') > DIAGNOSTICS_MAX_EVENT_BYTES) {
      if (event.kind === 'error') {
        event = Object.freeze({
          ...event,
          safeStack: null,
          safeMessage: sanitizeDiagnosticText(event.safeMessage, 240),
        })
      } else {
        event = Object.freeze({
          ...event,
          locationAlias: null,
          serviceRequestId: null,
        })
      }
      encoded = JSON.stringify(event)
    }
    const bytes = Buffer.byteLength(encoded, 'utf8')
    if (bytes > DIAGNOSTICS_MAX_EVENT_BYTES) {
      this.#droppedEvents += 1
      return
    }
    while (
      this.#buffer.length > 0
      && (this.#buffer.length >= DIAGNOSTICS_MAX_EVENTS || this.#bufferBytes + bytes > DIAGNOSTICS_MAX_BYTES)
    ) {
      const removed = this.#buffer.shift()!
      this.#bufferBytes -= removed.bytes
      this.#droppedEvents += 1
      for (const sub of this.#subscribers.values()) sub.gap = true
    }
    this.#buffer.push({ event, bytes })
    this.#bufferBytes += bytes

    if (this.#subscribers.size > 0) {
      for (const sub of this.#subscribers.values()) {
        if (sub.pending.length >= DIAGNOSTICS_PUSH_BATCH_MAX) {
          sub.pending.shift()
          sub.gap = true
        }
        sub.pending.push(event)
      }
      if (!this.#pushTimer) {
        this.#pushTimer = setTimeout(() => {
          this.#pushTimer = null
          this.#flushSubscribers()
        }, DIAGNOSTICS_PUSH_INTERVAL_MS)
      }
    }
  }

  #flushSubscribers(): void {
    for (const [ownerId, sub] of this.#subscribers) {
      if (!sub.pending.length && !sub.gap) continue
      const batch: DiagnosticPushBatch = Object.freeze({
        events: Object.freeze(sub.pending.splice(0, DIAGNOSTICS_PUSH_BATCH_MAX)),
        droppedEvents: this.#droppedEvents,
        latestSequence: this.#sequence,
        gap: sub.gap,
      })
      sub.gap = false
      try {
        sub.send(batch)
      } catch {
        this.#subscribers.delete(ownerId)
      }
    }
  }

  #noteCollectorFailure(): void {
    this.#collectorErrors += 1
    const now = this.#nowMs()
    if (now - this.#lastCollectorWarnMs > 30000) {
      this.#lastCollectorWarnMs = now
    }
  }
}
