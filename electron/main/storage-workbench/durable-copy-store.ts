import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { CopySpecError, createCopyExecutionSpec } from '../../common/storage-workbench/copy-spec'
import type { CopyValidationContext, CopyExecutionSpec } from '../../common/storage-workbench/copy-spec'
import type {
  CopyStoreErrorCode,
  CopyRunDetail,
  CopyRunOrigin,
  CopyRunSummary,
  CopyRunPage,
  CopyRunStatus,
  CopyRunStats,
  PolicyPreset,
  ReconcileLedgerItemInput,
  RunEndpointSummary,
  RunLedgerFilter,
  RunLedgerItem,
  RunLedgerOutcome,
  RunLedgerPage,
  RunLedgerPlannedAction,
  SeedLedgerItemInput,
  TaskDefinition,
  TaskEndpoint,
} from '../../common/storage-workbench/durable-copy'
import type {
  CopySelection,
  CopySelectionItem,
  TransferExecutionOptions,
  TransferOperation,
} from '../../common/storage-workbench/copy-spec'

type SqlValue = string | number | null
interface Statement {
  run(...values: SqlValue[]): unknown
  get(...values: SqlValue[]): unknown
  all(...values: SqlValue[]): unknown[]
}
interface SqliteDatabase {
  exec(sql: string): void
  pragma(sql: string, options?: { simple: boolean }): unknown
  prepare(sql: string): Statement
  transaction<Result>(operation: () => Result): { immediate(): Result }
  close(): void
}
const Database = require('better-sqlite3') as new (filename: string, options: { timeout: number }) => SqliteDatabase
const APPLICATION_ID = 0x42565742
const SCHEMA_VERSION = 6
export const MAX_LEDGER_ITEMS_PER_RUN = 5000
const TERMINAL_DELETABLE_STATUSES = new Set<string>(['succeeded', 'failed', 'partial', 'cancelled'])

export class CopyStoreError extends Error {
  constructor(readonly code: CopyStoreErrorCode) {
    super(code)
    this.name = 'CopyStoreError'
  }
}

function fail(code: CopyStoreErrorCode): never {
  throw new CopyStoreError(code)
}

function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_REQUEST')
  const result = value as Record<string, unknown>
  if (Reflect.ownKeys(result).some((key) => typeof key !== 'string' || !allowed.includes(key))) fail('INVALID_REQUEST')
  return result
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(value)) fail('INVALID_REQUEST')
  return value
}

function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('INVALID_REQUEST')
  return value
}

function timestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail('INVALID_REQUEST')
  return value
}

const FORBIDDEN_TASK_KEYS = new Set([
  'accessKeyId', 'accessKeySecret', 'access_key_id', 'secret_access_key', 'secretKey',
  'sealedCredentials', 'password', 'pass', 'sessionToken', 'session_token',
  'localGrantId', 'grantId', 'connectionRevision', 'credentialRevision', 'sessionGrants',
])

function assertNoForbiddenKeys(node: unknown): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) assertNoForbiddenKeys(item)
    return
  }
  for (const key of Reflect.ownKeys(node)) {
    if (typeof key !== 'string' || FORBIDDEN_TASK_KEYS.has(key)) fail('INVALID_REQUEST')
    assertNoForbiddenKeys((node as Record<string, unknown>)[key])
  }
}

function safeDisplayName(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\0')) fail('INVALID_REQUEST')
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 120) fail('INVALID_REQUEST')
  return trimmed
}

function safeTaskString(value: unknown, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.includes('\0')) fail('INVALID_REQUEST')
  if ((!allowEmpty && !value.trim()) || value.length > maxLength) fail('INVALID_REQUEST')
  return value
}

function parseTaskEndpoint(value: unknown): TaskEndpoint {
  const raw = object(value, ['type', 'connectionId', 'bucket', 'prefix', 'nodeId', 'path'])
  if (raw.type === 's3') {
    if ('nodeId' in raw || 'path' in raw) fail('INVALID_REQUEST')
    const connectionId = identifier(raw.connectionId)
    const bucket = safeTaskString(raw.bucket, 256)
    const prefix = safeTaskString(raw.prefix ?? '', 1024, true)
    if (/[\\/]/.test(bucket) || (prefix && (!prefix.endsWith('/') || prefix.startsWith('/')))) fail('INVALID_REQUEST')
    if (prefix.split('/').some((seg) => seg === '.' || seg === '..')) fail('INVALID_REQUEST')
    return { type: 's3', connectionId, bucket, prefix }
  }
  if (raw.type === 'local') {
    if ('connectionId' in raw || 'bucket' in raw || 'prefix' in raw) fail('INVALID_REQUEST')
    const nodeId = identifier(raw.nodeId)
    const localPath = safeTaskString(raw.path, 4096)
    if (localPath.split(/[\\/]/).includes('..')) fail('INVALID_REQUEST')
    return { type: 'local', nodeId, path: localPath }
  }
  fail('INVALID_REQUEST')
}

function parseTaskSelection(value: unknown, operation: TransferOperation): CopySelection {
  const raw = object(value, ['kind', 'sourceName', 'destinationName', 'items'])
  if (raw.kind === 'directory') {
    if ('sourceName' in raw || 'destinationName' in raw || 'items' in raw) fail('INVALID_REQUEST')
    return { kind: 'directory' }
  }
  if (operation === 'sync') fail('INVALID_REQUEST')
  if (raw.kind === 'file') {
    if ('items' in raw) fail('INVALID_REQUEST')
    const sourceName = safeTaskString(raw.sourceName, 1024)
    const destinationName = safeTaskString(raw.destinationName, 1024)
    return { kind: 'file', sourceName, destinationName }
  }
  if (raw.kind === 'items') {
    if ('sourceName' in raw || 'destinationName' in raw || !Array.isArray(raw.items) ||
        raw.items.length === 0 || raw.items.length > 1000) fail('INVALID_REQUEST')
    const items: CopySelectionItem[] = []
    for (const item of raw.items) {
      const entry = object(item, ['name', 'kind'])
      if (entry.kind !== 'file' && entry.kind !== 'directory') fail('INVALID_REQUEST')
      items.push({ name: safeTaskString(entry.name, 1024), kind: entry.kind })
    }
    return { kind: 'items', items }
  }
  fail('INVALID_REQUEST')
}

function parseVerification(value: unknown): 'default' | 'checksum' | 'readback' {
  if (value !== 'default' && value !== 'checksum' && value !== 'readback') fail('INVALID_REQUEST')
  return value
}

function parseStoredPatterns(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 32) fail('INVALID_REQUEST')
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') fail('INVALID_REQUEST')
    const trimmed = raw.trim()
    if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed) || Buffer.byteLength(trimmed, 'utf8') > 128) {
      fail('INVALID_REQUEST')
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out.length ? out : undefined
}

function parseTransferOptionsStrict(value: unknown): TransferExecutionOptions {
  const raw = object(value, ['transfers', 'bwlimitKbps', 'conflictPolicy', 'includePatterns', 'excludePatterns'])
  if (typeof raw.transfers !== 'number' || !Number.isSafeInteger(raw.transfers) || raw.transfers < 1 || raw.transfers > 16) {
    fail('INVALID_REQUEST')
  }
  if (raw.bwlimitKbps !== null &&
      (typeof raw.bwlimitKbps !== 'number' || !Number.isSafeInteger(raw.bwlimitKbps) || raw.bwlimitKbps < 64 || raw.bwlimitKbps > 1048576)) {
    fail('INVALID_REQUEST')
  }
  if (raw.conflictPolicy !== 'overwrite' && raw.conflictPolicy !== 'skipExisting' && raw.conflictPolicy !== 'updateNewer') {
    fail('INVALID_REQUEST')
  }
  const includePatterns = parseStoredPatterns(raw.includePatterns)
  const excludePatterns = parseStoredPatterns(raw.excludePatterns)
  return {
    transfers: raw.transfers,
    bwlimitKbps: raw.bwlimitKbps,
    conflictPolicy: raw.conflictPolicy,
    ...(includePatterns ? { includePatterns } : {}),
    ...(excludePatterns ? { excludePatterns } : {}),
  }
}

interface RunRow {
  run_id: string
  origin: string
  definition_id: string | null
  definition_revision: number | null
  definition_name?: string | null
  parent_run_id: string | null
  request_id: string
  spec_digest: string
  node_id: string
  accepted_at: number
  status: string
  submitted_at: number | null
  started_at: number | null
  finished_at: number | null
  engine_job_id: string | null
  error_code: string | null
  stats_json: string | null
  ledger_total_count?: number | null
  ledger_truncated?: number | null
  spec_json?: string | null
}

interface ParsedSpecSummary {
  readonly operation: TransferOperation
  readonly selectionKind: 'directory' | 'file' | 'items'
  readonly primaryItemName: string | null
  readonly selectedItemCount: number
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly conflictPolicy: 'overwrite' | 'skipExisting' | 'updateNewer'
  readonly sourceEndpoint: RunEndpointSummary
  readonly destinationEndpoint: RunEndpointSummary
}

function summarizeEndpoint(location: CopyExecutionSpec['source']): RunEndpointSummary {
  if (location.type === 's3') {
    return {
      type: 's3',
      connectionId: location.connectionId,
      bucket: location.bucket,
      prefix: location.prefix,
    }
  }
  return {
    type: 'local',
    nodeId: location.nodeId,
    path: location.path,
  }
}

function deriveDirectoryLeafName(location: CopyExecutionSpec['source']): string | null {
  if (location.type === 's3') {
    const trimmed = location.prefix.replace(/\/+$/, '')
    if (trimmed) {
      const segs = trimmed.split('/').filter(Boolean)
      if (segs.length) return segs[segs.length - 1]
    }
    return location.bucket || null
  }
  const trimmed = location.path.replace(/[\\/]+$/, '')
  if (!trimmed) return location.path || null
  const base = path.win32.basename(trimmed) || path.posix.basename(trimmed)
  return base || trimmed
}

function buildSpecSummary(spec: CopyExecutionSpec): ParsedSpecSummary {
  let primaryItemName: string | null = null
  let selectedItemCount = 0
  if (spec.selection.kind === 'file') {
    primaryItemName = spec.selection.sourceName || spec.selection.destinationName || null
    selectedItemCount = 1
  } else if (spec.selection.kind === 'items') {
    primaryItemName = spec.selection.items[0]?.name ?? null
    selectedItemCount = spec.selection.items.length
  } else {
    primaryItemName = deriveDirectoryLeafName(spec.source)
    selectedItemCount = 0
  }
  return {
    operation: spec.operation,
    selectionKind: spec.selection.kind,
    primaryItemName,
    selectedItemCount,
    verification: spec.verification,
    conflictPolicy: spec.options?.conflictPolicy ?? 'overwrite',
    sourceEndpoint: summarizeEndpoint(spec.source),
    destinationEndpoint: summarizeEndpoint(spec.destination),
  }
}

function parseSpecSummary(
  specDigest: string,
  specJson: string | null | undefined,
  cache?: Map<string, ParsedSpecSummary | null>,
): ParsedSpecSummary | null {
  if (cache && cache.has(specDigest)) return cache.get(specDigest) ?? null
  if (typeof specJson !== 'string' || !specJson) return null
  try {
    const parsed = buildSpecSummary(JSON.parse(specJson) as CopyExecutionSpec)
    cache?.set(specDigest, parsed)
    return parsed
  } catch {
    cache?.set(specDigest, null)
    return null
  }
}

function summary(
  row: RunRow,
  knownSpec?: CopyExecutionSpec | null,
  cache?: Map<string, ParsedSpecSummary | null>,
): CopyRunSummary {
  const specInfo = knownSpec ? buildSpecSummary(knownSpec) : parseSpecSummary(row.spec_digest, row.spec_json, cache)
  let parsedStats: CopyRunStats | null = null
  if (typeof row.stats_json === 'string' && row.stats_json) {
    try { parsedStats = JSON.parse(row.stats_json) as CopyRunStats } catch { parsedStats = null }
  }
  return {
    runId: row.run_id,
    origin: row.origin === 'savedDefinition' ? 'savedDefinition' : 'adHoc',
    definitionId: row.definition_id ?? null,
    definitionRevision: typeof row.definition_revision === 'number' ? row.definition_revision : null,
    definitionName: typeof row.definition_name === 'string' && row.definition_name ? row.definition_name : null,
    parentRunId: row.parent_run_id ?? null,
    requestId: row.request_id,
    specDigest: row.spec_digest,
    nodeId: row.node_id,
    status: row.status as CopyRunStatus,
    acceptedAt: row.accepted_at,
    submittedAt: row.submitted_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    engineJobId: row.engine_job_id,
    errorCode: row.error_code,
    ...(specInfo
      ? {
          operation: specInfo.operation,
          selectionKind: specInfo.selectionKind,
          primaryItemName: specInfo.primaryItemName,
          selectedItemCount: specInfo.selectedItemCount,
          verification: specInfo.verification,
          conflictPolicy: specInfo.conflictPolicy,
          sourceEndpoint: specInfo.sourceEndpoint,
          destinationEndpoint: specInfo.destinationEndpoint,
        }
      : {}),
    stats: parsedStats,
    ledgerTotalCount: typeof row.ledger_total_count === 'number' ? row.ledger_total_count : null,
    ledgerTruncated: row.ledger_truncated === 1,
  }
}

const RUN_JOIN_COLUMNS = `jr.run_id, jr.origin, jr.definition_id, jr.definition_revision, jr.parent_run_id,
  jr.request_id, jr.spec_digest, jr.node_id, jr.accepted_at, jr.status, jr.submitted_at, jr.started_at,
  jr.finished_at, jr.engine_job_id, jr.error_code, jr.stats_json, jr.ledger_total_count, jr.ledger_truncated,
  es.spec_json, td.name AS definition_name`

export class DurableCopyStore {
  readonly #database: SqliteDatabase
  readonly #statements = new Map<string, Statement>()
  readonly #verifiedSpecs = new Map<string, { rawJson: string; spec: CopyExecutionSpec; summary: ParsedSpecSummary }>()
  #closed = false
  #faulted = false

  constructor(filename: string) {
    if (typeof filename !== 'string' || !path.isAbsolute(filename) || filename.includes('\0') ||
        (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(filename))) fail('INVALID_REQUEST')
    let database: SqliteDatabase | undefined
    try {
      database = new Database(filename, { timeout: 4000 })
      this.#database = database
      database.pragma('foreign_keys = ON')
      const applicationId = database.pragma('application_id', { simple: true })
      const version = database.pragma('user_version', { simple: true })
      const schemaObjects = database.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all()
      const fresh = applicationId === 0 && version === 0 && schemaObjects.length === 0
      if (!fresh && (applicationId !== APPLICATION_ID || typeof version !== 'number' || ![1, 2, 3, 4, 5, SCHEMA_VERSION].includes(version))) fail('DATABASE_INCOMPATIBLE')
      database.pragma('journal_mode = WAL')
      database.pragma('synchronous = FULL')
      if (fresh) this.#initialize()
      else {
        if (version === 1) this.#migrateFromOne()
        if (version <= 2) this.#migrateToThree()
        if (version <= 3) this.#migrateToFour()
        if (version <= 4) this.#migrateToFive()
        if (version < SCHEMA_VERSION) this.#migrateToSix()
      }
      const migration = database.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get() as { version: number } | undefined
      if (migration?.version !== SCHEMA_VERSION) fail('DATABASE_INCOMPATIBLE')
    } catch (error) {
      try { database?.close() } catch {}
      if (error instanceof CopyStoreError) throw error
      fail('DATABASE_UNAVAILABLE')
    }
  }

  #initialize(): void {
    this.#database.transaction(() => {
      this.#database.exec(`
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        CREATE TABLE execution_specs (digest TEXT PRIMARY KEY, spec_json TEXT NOT NULL);
        CREATE TABLE approval_records (
          approval_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, preview_id TEXT NOT NULL,
          spec_digest TEXT NOT NULL REFERENCES execution_specs(digest),
          expires_at INTEGER NOT NULL, consumed_run_id TEXT REFERENCES job_runs(run_id),
          origin TEXT NOT NULL DEFAULT 'adHoc' CHECK (origin IN ('adHoc', 'savedDefinition')),
          definition_id TEXT,
          definition_revision INTEGER,
          parent_run_id TEXT REFERENCES job_runs(run_id)
        );
        CREATE TABLE job_runs (
          run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
          spec_digest TEXT NOT NULL REFERENCES execution_specs(digest),
          approval_id TEXT NOT NULL UNIQUE REFERENCES approval_records(approval_id),
          node_id TEXT NOT NULL,
          origin TEXT NOT NULL DEFAULT 'adHoc' CHECK (origin IN ('adHoc', 'savedDefinition')),
          definition_id TEXT,
          definition_revision INTEGER,
          parent_run_id TEXT REFERENCES job_runs(run_id),
          status TEXT NOT NULL CHECK (status IN ('queued', 'submitting', 'running', 'succeeded', 'partial',
            'failed', 'cancelling', 'cancelled', 'reconciling', 'unknown')),
          accepted_at INTEGER NOT NULL, submitted_at INTEGER, started_at INTEGER, finished_at INTEGER,
          engine_job_id TEXT, error_code TEXT, stats_json TEXT,
          ledger_total_count INTEGER,
          ledger_truncated INTEGER NOT NULL DEFAULT 0 CHECK (ledger_truncated IN (0, 1)),
          UNIQUE(actor_id, request_id)
        );
        CREATE INDEX job_runs_history ON job_runs(actor_id, accepted_at DESC, run_id DESC);
        CREATE TABLE run_ledger_items (
          run_id TEXT NOT NULL REFERENCES job_runs(run_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          rel_path TEXT NOT NULL,
          size INTEGER NOT NULL DEFAULT 0,
          planned_action TEXT NOT NULL CHECK (planned_action IN ('add', 'update', 'skip', 'delete')),
          outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'running', 'succeeded', 'failed', 'skipped', 'unconfirmed')),
          bytes_transferred INTEGER NOT NULL DEFAULT 0,
          error_code TEXT,
          error_message TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, rel_path)
        );
        CREATE INDEX run_ledger_outcome ON run_ledger_items(run_id, outcome, seq);
        CREATE INDEX run_ledger_seq ON run_ledger_items(run_id, seq);
        CREATE TABLE task_definitions (
          task_id TEXT PRIMARY KEY,
          actor_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          name TEXT NOT NULL,
          operation TEXT NOT NULL CHECK (operation IN ('copy', 'move', 'sync')),
          node_id TEXT NOT NULL,
          definition_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX task_definitions_actor ON task_definitions(actor_id, updated_at DESC, task_id DESC);
        CREATE TABLE policy_presets (
          preset_id TEXT PRIMARY KEY,
          actor_id TEXT NOT NULL,
          name TEXT NOT NULL,
          verification TEXT NOT NULL CHECK (verification IN ('default', 'checksum', 'readback')),
          options_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX policy_presets_actor ON policy_presets(actor_id, updated_at DESC, preset_id DESC);
        CREATE TABLE run_stages (
          stage_id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES job_runs(run_id),
          request_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind = 'transfer')
        );
        CREATE TABLE submission_intents (
          stage_id TEXT PRIMARY KEY REFERENCES run_stages(stage_id),
          phase TEXT NOT NULL CHECK (phase IN ('notSubmitted', 'submitted', 'unknown'))
        );
        CREATE TABLE audit_events (
          event_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, run_id TEXT REFERENCES job_runs(run_id),
          sequence INTEGER, action TEXT NOT NULL CHECK (action IN ('approved', 'accepted', 'claimed', 'submitted', 'running',
            'progress', 'succeeded', 'partial', 'failed', 'cancelling', 'cancelled', 'unknown', 'recovered')),
          approval_id TEXT NOT NULL REFERENCES approval_records(approval_id), created_at INTEGER NOT NULL,
          UNIQUE(run_id, sequence)
        );
      `)
      this.#database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(SCHEMA_VERSION, Date.now())
      this.#database.pragma(`application_id = ${APPLICATION_ID}`)
      this.#database.pragma(`user_version = ${SCHEMA_VERSION}`)
    }).immediate()
  }

  #perform<Result>(operation: () => Result): Result {
    if (this.#closed || this.#faulted) fail('DATABASE_UNAVAILABLE')
    try {
      return operation()
    } catch (error) {
      if (error instanceof CopyStoreError) throw error
      if (error instanceof CopySpecError) fail('INVALID_SPEC')
      this.#faulted = true
      fail('DATABASE_UNAVAILABLE')
    }
  }

  #migrateFromOne(): void {
    this.#database.transaction(() => {
      this.#database.exec(`
        ALTER TABLE job_runs ADD COLUMN submitted_at INTEGER;
        ALTER TABLE job_runs ADD COLUMN started_at INTEGER;
        ALTER TABLE job_runs ADD COLUMN finished_at INTEGER;
        ALTER TABLE job_runs ADD COLUMN engine_job_id TEXT;
        ALTER TABLE job_runs ADD COLUMN error_code TEXT;
        ALTER TABLE job_runs ADD COLUMN stats_json TEXT;
        CREATE TABLE job_runs_v2 (
          run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
          spec_digest TEXT NOT NULL REFERENCES execution_specs(digest),
          approval_id TEXT NOT NULL UNIQUE REFERENCES approval_records(approval_id),
          node_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'submitting', 'running', 'succeeded', 'partial',
            'failed', 'cancelling', 'cancelled', 'reconciling', 'unknown')),
          accepted_at INTEGER NOT NULL, submitted_at INTEGER, started_at INTEGER, finished_at INTEGER,
          engine_job_id TEXT, error_code TEXT, stats_json TEXT,
          UNIQUE(actor_id, request_id)
        );
        INSERT INTO job_runs_v2 (run_id, actor_id, request_id, spec_digest, approval_id, node_id, status,
          accepted_at, submitted_at, started_at, finished_at, engine_job_id, error_code, stats_json)
          SELECT run_id, actor_id, request_id, spec_digest, approval_id, node_id, status, accepted_at,
            submitted_at, started_at, finished_at, engine_job_id, error_code, stats_json FROM job_runs;
        DROP TABLE job_runs;
        ALTER TABLE job_runs_v2 RENAME TO job_runs;
        CREATE INDEX job_runs_history ON job_runs(actor_id, accepted_at DESC, run_id DESC);
        CREATE INDEX job_runs_status ON job_runs(status, accepted_at);
        CREATE TABLE submission_intents_v2 (
          stage_id TEXT PRIMARY KEY REFERENCES run_stages(stage_id),
          phase TEXT NOT NULL CHECK (phase IN ('notSubmitted', 'submitted', 'unknown'))
        );
        INSERT INTO submission_intents_v2 SELECT stage_id, phase FROM submission_intents;
        DROP TABLE submission_intents;
        ALTER TABLE submission_intents_v2 RENAME TO submission_intents;
        CREATE TABLE audit_events_v2 (
          event_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, run_id TEXT REFERENCES job_runs(run_id),
          sequence INTEGER, action TEXT NOT NULL CHECK (action IN ('approved', 'accepted', 'submitted', 'running',
            'progress', 'succeeded', 'partial', 'failed', 'cancelled', 'unknown', 'recovered')),
          approval_id TEXT NOT NULL REFERENCES approval_records(approval_id), created_at INTEGER NOT NULL,
          UNIQUE(run_id, sequence)
        );
        INSERT INTO audit_events_v2 SELECT * FROM audit_events;
        DROP TABLE audit_events;
        ALTER TABLE audit_events_v2 RENAME TO audit_events;
      `)
      this.#database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(2, Date.now())
      this.#database.pragma('user_version = 2')
    }).immediate()
  }

  #migrateToThree(): void {
    this.#database.transaction(() => {
      this.#database.exec(`
        CREATE TABLE audit_events_v3 (
          event_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, run_id TEXT REFERENCES job_runs(run_id),
          sequence INTEGER, action TEXT NOT NULL CHECK (action IN ('approved', 'accepted', 'claimed', 'submitted', 'running',
            'progress', 'succeeded', 'partial', 'failed', 'cancelling', 'cancelled', 'unknown', 'recovered')),
          approval_id TEXT NOT NULL REFERENCES approval_records(approval_id), created_at INTEGER NOT NULL,
          UNIQUE(run_id, sequence)
        );
        INSERT INTO audit_events_v3 SELECT * FROM audit_events;
        DROP TABLE audit_events;
        ALTER TABLE audit_events_v3 RENAME TO audit_events;
      `)
      this.#database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(3, Date.now())
      this.#database.pragma('user_version = 3')
    }).immediate()
  }

  #migrateToFour(): void {
    this.#database.transaction(() => {
      this.#database.exec(`
        ALTER TABLE approval_records ADD COLUMN origin TEXT NOT NULL DEFAULT 'adHoc' CHECK (origin IN ('adHoc', 'savedDefinition'));
        ALTER TABLE approval_records ADD COLUMN definition_id TEXT;
        ALTER TABLE approval_records ADD COLUMN definition_revision INTEGER;
        ALTER TABLE job_runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'adHoc' CHECK (origin IN ('adHoc', 'savedDefinition'));
        ALTER TABLE job_runs ADD COLUMN definition_id TEXT;
        ALTER TABLE job_runs ADD COLUMN definition_revision INTEGER;
        CREATE TABLE task_definitions (
          task_id TEXT PRIMARY KEY,
          actor_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          name TEXT NOT NULL,
          operation TEXT NOT NULL CHECK (operation IN ('copy', 'move', 'sync')),
          node_id TEXT NOT NULL,
          definition_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX task_definitions_actor ON task_definitions(actor_id, updated_at DESC, task_id DESC);
        CREATE TABLE policy_presets (
          preset_id TEXT PRIMARY KEY,
          actor_id TEXT NOT NULL,
          name TEXT NOT NULL,
          verification TEXT NOT NULL CHECK (verification IN ('default', 'checksum', 'readback')),
          options_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX policy_presets_actor ON policy_presets(actor_id, updated_at DESC, preset_id DESC);
      `)
      this.#database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(4, Date.now())
      this.#database.pragma('user_version = 4')
    }).immediate()
  }

  #migrateToFive(): void {
    this.#database.transaction(() => {
      this.#database.exec(`
        ALTER TABLE approval_records ADD COLUMN parent_run_id TEXT REFERENCES job_runs(run_id);
        ALTER TABLE job_runs ADD COLUMN parent_run_id TEXT REFERENCES job_runs(run_id);
      `)
      this.#database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(5, Date.now())
      this.#database.pragma('user_version = 5')
    }).immediate()
  }

  #migrateToSix(): void {
    this.#database.transaction(() => {
      this.#database.exec(`
        ALTER TABLE job_runs ADD COLUMN ledger_total_count INTEGER;
        ALTER TABLE job_runs ADD COLUMN ledger_truncated INTEGER NOT NULL DEFAULT 0 CHECK (ledger_truncated IN (0, 1));
        CREATE TABLE run_ledger_items (
          run_id TEXT NOT NULL REFERENCES job_runs(run_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          rel_path TEXT NOT NULL,
          size INTEGER NOT NULL DEFAULT 0,
          planned_action TEXT NOT NULL CHECK (planned_action IN ('add', 'update', 'skip', 'delete')),
          outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'running', 'succeeded', 'failed', 'skipped', 'unconfirmed')),
          bytes_transferred INTEGER NOT NULL DEFAULT 0,
          error_code TEXT,
          error_message TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, rel_path)
        );
        CREATE INDEX run_ledger_outcome ON run_ledger_items(run_id, outcome, seq);
        CREATE INDEX run_ledger_seq ON run_ledger_items(run_id, seq);
      `)
      this.#database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(SCHEMA_VERSION, Date.now())
      this.#database.pragma(`user_version = ${SCHEMA_VERSION}`)
    }).immediate()
  }

  recordApproval(value: unknown): { approvalId: string; specDigest: string } {
    return this.#perform(() => {
      const input = object(value, [
        'actorId', 'approvalId', 'previewId', 'specDigest', 'expiresAt', 'request', 'context',
        'origin', 'definitionId', 'definitionRevision', 'parentRunId',
      ])
      const actorId = identifier(input.actorId)
      const approvalId = identifier(input.approvalId)
      const previewId = identifier(input.previewId)
      const expected = digest(input.specDigest)
      const expiresAt = timestamp(input.expiresAt)
      const origin: CopyRunOrigin = input.origin === undefined ? 'adHoc' : input.origin as CopyRunOrigin
      if (origin !== 'adHoc' && origin !== 'savedDefinition') fail('INVALID_REQUEST')
      let parentRunId: string | null = null
      if (input.parentRunId !== undefined && input.parentRunId !== null) {
        parentRunId = identifier(input.parentRunId)
        const parentRow = this.#database.prepare('SELECT run_id FROM job_runs WHERE run_id = ? AND actor_id = ?').get(parentRunId, actorId)
        if (!parentRow) fail('INVALID_REQUEST')
      }
      let definitionId: string | null = null
      let definitionRevision: number | null = null
      if (origin === 'savedDefinition') {
        definitionId = identifier(input.definitionId)
        if (typeof input.definitionRevision !== 'number' || !Number.isSafeInteger(input.definitionRevision) || input.definitionRevision < 1) {
          fail('INVALID_REQUEST')
        }
        definitionRevision = input.definitionRevision
      } else if ((input.definitionId !== undefined && input.definitionId !== null) ||
          (input.definitionRevision !== undefined && input.definitionRevision !== null)) {
        fail('INVALID_REQUEST')
      }
      let prepared: ReturnType<typeof createCopyExecutionSpec>
      try {
        prepared = createCopyExecutionSpec(input.request, input.context as CopyValidationContext)
      } catch {
        fail('INVALID_SPEC')
      }
      if (prepared.digest !== expected) fail('APPROVAL_MISMATCH')
      return this.#database.transaction(() => {
        const existing = this.#database.prepare('SELECT * FROM approval_records WHERE approval_id = ?').get(approvalId) as {
          actor_id: string; preview_id: string; spec_digest: string; expires_at: number;
          origin: string; definition_id: string | null; definition_revision: number | null
        } | undefined
        if (existing) {
          if (existing.actor_id !== actorId || existing.preview_id !== previewId ||
              existing.spec_digest !== expected || existing.expires_at !== expiresAt ||
              existing.origin !== origin || existing.definition_id !== definitionId ||
              existing.definition_revision !== definitionRevision) fail('APPROVAL_CONFLICT')
          return { approvalId, specDigest: expected }
        }
        const now = Date.now()
        if (expiresAt <= now) fail('APPROVAL_EXPIRED')
        this.#database.prepare('INSERT INTO execution_specs VALUES (?, ?) ON CONFLICT(digest) DO NOTHING')
          .run(expected, JSON.stringify(prepared.spec))
        this.#database.prepare(`
          INSERT INTO approval_records
            (approval_id, actor_id, preview_id, spec_digest, expires_at, consumed_run_id, origin, definition_id, definition_revision, parent_run_id)
          VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
        `).run(approvalId, actorId, previewId, expected, expiresAt, origin, definitionId, definitionRevision, parentRunId)
        this.#database.prepare("INSERT INTO audit_events VALUES (?, ?, NULL, NULL, 'approved', ?, ?)")
          .run(randomUUID(), actorId, approvalId, now)
        return { approvalId, specDigest: expected }
      }).immediate()
    })
  }

  acceptCopy(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, [
        'actorId', 'requestId', 'approvalId', 'specDigest',
        'seedItems', 'ledgerTotalCount', 'ledgerTruncated',
      ])
      const actorId = identifier(input.actorId)
      const requestId = identifier(input.requestId)
      const approvalId = identifier(input.approvalId)
      const expected = digest(input.specDigest)
      let parsedSeeds: SeedLedgerItemInput[] | null = null
      if (input.seedItems !== undefined) {
        if (!Array.isArray(input.seedItems)) fail('INVALID_REQUEST')
        parsedSeeds = []
        for (const rawItem of input.seedItems.slice(0, MAX_LEDGER_ITEMS_PER_RUN + 1)) {
          const entry = object(rawItem, ['relPath', 'size', 'plannedAction'])
          const relPath = safeTaskString(entry.relPath, 2048)
          const size = typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0
            ? Math.floor(entry.size)
            : fail('INVALID_REQUEST')
          const plannedAction = entry.plannedAction as RunLedgerPlannedAction
          if (plannedAction !== 'add' && plannedAction !== 'update' && plannedAction !== 'skip' && plannedAction !== 'delete') {
            fail('INVALID_REQUEST')
          }
          parsedSeeds.push({ relPath, size, plannedAction })
        }
      }
      let explicitTotalCount: number | null = null
      if (input.ledgerTotalCount !== undefined && input.ledgerTotalCount !== null) {
        if (typeof input.ledgerTotalCount !== 'number' || !Number.isSafeInteger(input.ledgerTotalCount) || input.ledgerTotalCount < 0) {
          fail('INVALID_REQUEST')
        }
        explicitTotalCount = input.ledgerTotalCount
      }
      if (input.ledgerTruncated !== undefined && typeof input.ledgerTruncated !== 'boolean') {
        fail('INVALID_REQUEST')
      }
      return this.#database.transaction(() => {
        const prior = this.#database.prepare('SELECT run_id, spec_digest FROM job_runs WHERE actor_id = ? AND request_id = ?')
          .get(actorId, requestId) as { run_id: string; spec_digest: string } | undefined
        if (prior) {
          if (prior.spec_digest !== expected) fail('REQUEST_CONFLICT')
          return this.#getRun(actorId, prior.run_id)!
        }
        const approval = this.#database.prepare('SELECT * FROM approval_records WHERE approval_id = ? AND actor_id = ?')
          .get(approvalId, actorId) as {
            spec_digest: string; expires_at: number; consumed_run_id: string | null;
            origin: string; definition_id: string | null; definition_revision: number | null;
            parent_run_id: string | null
          } | undefined
        if (!approval) fail('APPROVAL_UNAVAILABLE')
        if (approval.spec_digest !== expected) fail('APPROVAL_MISMATCH')
        if (approval.consumed_run_id) fail('APPROVAL_CONSUMED')
        const now = Date.now()
        if (approval.expires_at <= now) fail('APPROVAL_EXPIRED')
        const spec = this.#readSpec(expected)
        const runId = randomUUID()
        const stageId = randomUUID()
        const origin = approval.origin === 'savedDefinition' ? 'savedDefinition' : 'adHoc'
        const boundedSeeds = parsedSeeds ? parsedSeeds.slice(0, MAX_LEDGER_ITEMS_PER_RUN) : null
        const ledgerTotalCount = explicitTotalCount !== null
          ? explicitTotalCount
          : boundedSeeds !== null
            ? parsedSeeds!.length
            : null
        const ledgerTruncated = Boolean(
          input.ledgerTruncated ||
          (parsedSeeds !== null && parsedSeeds.length > MAX_LEDGER_ITEMS_PER_RUN) ||
          (ledgerTotalCount !== null && ledgerTotalCount > MAX_LEDGER_ITEMS_PER_RUN),
        ) ? 1 : 0
        this.#database.prepare(`
          INSERT INTO job_runs
            (run_id, actor_id, request_id, spec_digest, approval_id, node_id, origin, definition_id, definition_revision, parent_run_id, status, accepted_at, ledger_total_count, ledger_truncated)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
        `).run(runId, actorId, requestId, expected, approvalId, spec.nodeId, origin, approval.definition_id, approval.definition_revision, approval.parent_run_id ?? null, now, ledgerTotalCount, ledgerTruncated)
        if (boundedSeeds && boundedSeeds.length > 0) {
          const insertLedger = this.#database.prepare(`
            INSERT INTO run_ledger_items
              (run_id, seq, rel_path, size, planned_action, outcome, bytes_transferred, error_code, error_message, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)
            ON CONFLICT(run_id, rel_path) DO NOTHING
          `)
          let seq = 0
          for (const seed of boundedSeeds) {
            seq += 1
            const initialOutcome: RunLedgerOutcome = seed.plannedAction === 'skip' ? 'skipped' : 'pending'
            insertLedger.run(runId, seq, seed.relPath, seed.size, seed.plannedAction, initialOutcome, now)
          }
        }
        this.#database.prepare("INSERT INTO run_stages VALUES (?, ?, ?, 'transfer')").run(stageId, runId, randomUUID())
        this.#database.prepare("INSERT INTO submission_intents VALUES (?, 'notSubmitted')").run(stageId)
        this.#database.prepare('UPDATE approval_records SET consumed_run_id = ? WHERE approval_id = ?').run(runId, approvalId)
        this.#database.prepare("INSERT INTO audit_events VALUES (?, ?, ?, 1, 'accepted', ?, ?)")
          .run(randomUUID(), actorId, runId, approvalId, now)
        return this.#getRun(actorId, runId)!
      }).immediate()
    })
  }

  #transition(actorId: string, runId: string, from: readonly CopyRunStatus[], to: CopyRunStatus,
    action: string, patch: { submittedAt?: number; startedAt?: number; finishedAt?: number; engineJobId?: string;
      errorCode?: string | null; statsJson?: string | null } = {}): CopyRunDetail {
    return this.#database.transaction(() => {
      const row = this.#stmt('SELECT status FROM job_runs WHERE actor_id = ? AND run_id = ?')
        .get(actorId, runId) as { status: string } | undefined
      if (!row) fail('APPROVAL_UNAVAILABLE')
      if (!from.includes(row.status as CopyRunStatus)) fail('APPROVAL_CONFLICT')
      const assignments = ['status = ?']
      const values: SqlValue[] = [to]
      for (const [column, value] of [
        ['submitted_at', patch.submittedAt], ['started_at', patch.startedAt],
        ['finished_at', patch.finishedAt], ['engine_job_id', patch.engineJobId],
        ['error_code', patch.errorCode], ['stats_json', patch.statsJson]
      ] as const) {
        if (value !== undefined) { assignments.push(`${column} = ?`); values.push(value as SqlValue) }
      }
      const sequence = (this.#stmt('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM audit_events WHERE run_id = ?')
        .get(runId) as { next: number }).next
      this.#stmt(`UPDATE job_runs SET ${assignments.join(', ')} WHERE actor_id = ? AND run_id = ? AND status = ?`)
        .run(...values, actorId, runId, row.status)
      this.#stmt("INSERT INTO audit_events (event_id, actor_id, run_id, sequence, action, approval_id, created_at) SELECT ?, ?, ?, ?, ?, approval_id, ? FROM job_runs WHERE run_id = ?")
        .run(randomUUID(), actorId, runId, sequence, action, Date.now(), runId)
      return this.#getRun(actorId, runId)!
    }).immediate()
  }

  claimQueued(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId'])
      return this.#transition(identifier(input.actorId), identifier(input.runId), ['queued'], 'submitting', 'claimed')
    })
  }

  markSubmitted(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'engineJobId'])
      const engineJobId = identifier(input.engineJobId)
      return this.#transition(identifier(input.actorId), identifier(input.runId), ['submitting'], 'submitting',
        'submitted', { submittedAt: Date.now(), engineJobId })
    })
  }

  markRunning(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId'])
      return this.#transition(identifier(input.actorId), identifier(input.runId), ['submitting'], 'running',
        'running', { startedAt: Date.now() })
    })
  }

  markProgress(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'stats'])
      const stats = object(input.stats, ['bytes', 'transfers', 'checks', 'errors', 'speed', 'eta', 'elapsed'])
      for (const key of ['bytes', 'transfers', 'checks', 'errors', 'speed', 'elapsed'] as const) {
        if (typeof stats[key] !== 'number' || !Number.isFinite(stats[key]) || (stats[key] as number) < 0) fail('INVALID_REQUEST')
      }
      if (stats.eta !== null && (typeof stats.eta !== 'number' || !Number.isFinite(stats.eta) || (stats.eta as number) < 0)) fail('INVALID_REQUEST')
      return this.#transition(identifier(input.actorId), identifier(input.runId), ['running'], 'running',
        'progress', { statsJson: JSON.stringify(stats) })
    })
  }

  markFinished(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'status', 'errorCode'])
      if (!['succeeded', 'partial', 'failed', 'cancelled'].includes(input.status as string)) fail('INVALID_REQUEST')
      const errorCode = input.errorCode === null ? null : identifier(input.errorCode)
      return this.#transition(identifier(input.actorId), identifier(input.runId),
        ['submitting', 'running', 'cancelling', 'reconciling'], input.status as CopyRunStatus,
        input.status as string, { finishedAt: Date.now(), errorCode })
    })
  }

  markUnknown(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'errorCode'])
      const actorId = identifier(input.actorId)
      const runId = identifier(input.runId)
      const errorCode = input.errorCode === null ? null : identifier(input.errorCode)
      return this.#database.transaction(() => {
        const detail = this.#transition(actorId, runId,
          ['submitting', 'running'], 'unknown', 'unknown', { finishedAt: Date.now(), errorCode })
        this.#database.prepare("UPDATE run_ledger_items SET outcome = 'unconfirmed', updated_at = ? WHERE run_id = ? AND outcome IN ('pending', 'running')")
          .run(Date.now(), runId)
        return detail
      }).immediate()
    })
  }

  requestCancel(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId'])
      return this.#transition(identifier(input.actorId), identifier(input.runId),
        ['queued', 'submitting', 'running'], 'cancelling', 'cancelling')
    })
  }

  markCancelled(value: unknown): CopyRunDetail {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId'])
      const actorId = identifier(input.actorId)
      const runId = identifier(input.runId)
      return this.#database.transaction(() => {
        const detail = this.#transition(actorId, runId,
          ['cancelling', 'running', 'submitting'], 'cancelled', 'cancelled',
          { finishedAt: Date.now(), errorCode: null })
        this.#database.prepare("UPDATE run_ledger_items SET outcome = 'unconfirmed', updated_at = ? WHERE run_id = ? AND outcome IN ('pending', 'running')")
          .run(Date.now(), runId)
        return detail
      }).immediate()
    })
  }

  recoverInterrupted(value: unknown): readonly CopyRunDetail[] {
    return this.#perform(() => {
      const input = object(value, ['actorId'])
      const actorId = identifier(input.actorId)
      return this.#database.transaction(() => {
        const rows = this.#database.prepare("SELECT run_id FROM job_runs WHERE actor_id = ? AND status IN ('submitting', 'running', 'cancelling')")
          .all(actorId) as { run_id: string }[]
        const now = Date.now()
        const markUnconfirmed = this.#database.prepare(
          "UPDATE run_ledger_items SET outcome = 'unconfirmed', updated_at = ? WHERE run_id = ? AND outcome IN ('pending', 'running')",
        )
        return rows.map(row => {
          const updated = this.#transition(actorId, row.run_id, ['submitting', 'running', 'cancelling'], 'unknown',
            'recovered', { finishedAt: now, errorCode: 'INSTANCE_LOST' })
          markUnconfirmed.run(now, row.run_id)
          return updated
        })
      }).immediate()
    })
  }

  #stmt(sql: string): Statement {
    let cached = this.#statements.get(sql)
    if (!cached) {
      cached = this.#database.prepare(sql)
      this.#statements.set(sql, cached)
    }
    return cached
  }

  #readSpec(specDigest: string): CopyExecutionSpec {
    const row = this.#stmt('SELECT spec_json FROM execution_specs WHERE digest = ?').get(specDigest) as { spec_json: string } | undefined
    if (!row) throw new Error()
    const cached = this.#verifiedSpecs.get(specDigest)
    if (cached && cached.rawJson === row.spec_json) {
      return cached.spec
    }
    if (createHash('sha256').update(row.spec_json, 'utf8').digest('hex') !== specDigest) throw new Error()
    const parsed = JSON.parse(row.spec_json) as CopyExecutionSpec
    if (this.#verifiedSpecs.size >= 256) {
      const firstKey = this.#verifiedSpecs.keys().next().value
      if (firstKey) this.#verifiedSpecs.delete(firstKey)
    }
    this.#verifiedSpecs.set(specDigest, { rawJson: row.spec_json, spec: parsed, summary: buildSpecSummary(parsed) })
    return parsed
  }

  #getRun(actorId: string, runId: string): CopyRunDetail | null {
    const row = this.#stmt(`
      SELECT job_runs.*, run_stages.stage_id, run_stages.request_id AS stage_request_id,
        submission_intents.phase AS submission_phase,
        td.name AS definition_name
      FROM job_runs
      JOIN run_stages USING(run_id)
      JOIN submission_intents USING(stage_id)
      LEFT JOIN task_definitions td ON td.task_id = job_runs.definition_id AND td.actor_id = job_runs.actor_id
      WHERE job_runs.actor_id = ? AND job_runs.run_id = ?
    `).get(actorId, runId) as (RunRow & { approval_id: string; stage_id: string; stage_request_id: string }) | undefined
    if (!row) return null
    const spec = this.#readSpec(row.spec_digest)
    const base = summary(row, spec)
    return {
      ...base,
      spec,
      approvalId: row.approval_id,
      stageId: row.stage_id,
      stageRequestId: row.stage_request_id,
      submissionPhase: (row as unknown as { submission_phase: 'notSubmitted' | 'submitted' | 'unknown' }).submission_phase,
      stats: base.stats ?? null,
    }
  }

  getRun(value: unknown): CopyRunDetail | null {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId'])
      return this.#getRun(identifier(input.actorId), identifier(input.runId))
    })
  }

  listRuns(value: unknown): CopyRunPage {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'limit', 'cursor'])
      const actorId = identifier(input.actorId)
      const limit = input.limit === undefined ? 200 : input.limit
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 500) fail('INVALID_REQUEST')
      let rows: RunRow[]
      if (input.cursor !== undefined) {
        const cursor = object(input.cursor, ['acceptedAt', 'runId'])
        const acceptedAt = timestamp(cursor.acceptedAt)
        const runId = identifier(cursor.runId)
        rows = this.#stmt(`
          SELECT ${RUN_JOIN_COLUMNS}
          FROM (
            SELECT * FROM job_runs
            WHERE actor_id = ? AND (accepted_at, run_id) < (?, ?)
            ORDER BY accepted_at DESC, run_id DESC
            LIMIT ?
          ) jr
          LEFT JOIN execution_specs es ON es.digest = jr.spec_digest
          LEFT JOIN task_definitions td ON td.task_id = jr.definition_id AND td.actor_id = jr.actor_id
          ORDER BY jr.accepted_at DESC, jr.run_id DESC
        `).all(actorId, acceptedAt, runId, limit + 1) as RunRow[]
      } else {
        rows = this.#stmt(`
          SELECT ${RUN_JOIN_COLUMNS}
          FROM (
            SELECT * FROM job_runs
            WHERE actor_id = ?
            ORDER BY accepted_at DESC, run_id DESC
            LIMIT ?
          ) jr
          LEFT JOIN execution_specs es ON es.digest = jr.spec_digest
          LEFT JOIN task_definitions td ON td.task_id = jr.definition_id AND td.actor_id = jr.actor_id
          ORDER BY jr.accepted_at DESC, jr.run_id DESC
        `).all(actorId, limit + 1) as RunRow[]
      }
      const specCache = new Map<string, ParsedSpecSummary | null>()
      for (const row of rows) {
        const verified = this.#verifiedSpecs.get(row.spec_digest)
        if (verified && verified.rawJson === row.spec_json) {
          specCache.set(row.spec_digest, verified.summary)
        }
      }
      const items = rows.slice(0, limit).map(row => summary(row, null, specCache))
      const last = items.at(-1)
      return { items, nextCursor: rows.length > limit && last ? { acceptedAt: last.acceptedAt, runId: last.runId } : null }
    })
  }

  upsertLedgerItems(value: unknown): { updatedCount: number; truncated: boolean } {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'items', 'totalObservedCount'])
      const actorId = identifier(input.actorId)
      const runId = identifier(input.runId)
      if (!Array.isArray(input.items) || input.items.length > MAX_LEDGER_ITEMS_PER_RUN * 2) fail('INVALID_REQUEST')
      const totalObservedCount = input.totalObservedCount === undefined
        ? null
        : typeof input.totalObservedCount === 'number' && Number.isSafeInteger(input.totalObservedCount) && input.totalObservedCount >= 0
          ? input.totalObservedCount
          : fail('INVALID_REQUEST')
      const parsed: ReconcileLedgerItemInput[] = []
      for (const rawItem of input.items) {
        const entry = object(rawItem, ['relPath', 'size', 'plannedAction', 'outcome', 'bytesTransferred', 'errorCode', 'errorMessage'])
        const relPath = safeTaskString(entry.relPath, 2048)
        const outcome = entry.outcome as ReconcileLedgerItemInput['outcome']
        if (outcome !== 'running' && outcome !== 'succeeded' && outcome !== 'failed' && outcome !== 'skipped') {
          fail('INVALID_REQUEST')
        }
        const size = entry.size === undefined
          ? undefined
          : typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0
            ? Math.floor(entry.size)
            : fail('INVALID_REQUEST')
        const plannedAction = entry.plannedAction === undefined
          ? undefined
          : entry.plannedAction === 'add' || entry.plannedAction === 'update' || entry.plannedAction === 'skip' || entry.plannedAction === 'delete'
            ? entry.plannedAction
            : fail('INVALID_REQUEST')
        const bytesTransferred = entry.bytesTransferred === undefined
          ? 0
          : typeof entry.bytesTransferred === 'number' && Number.isFinite(entry.bytesTransferred) && entry.bytesTransferred >= 0
            ? Math.floor(entry.bytesTransferred)
            : fail('INVALID_REQUEST')
        const errorCode = entry.errorCode === undefined || entry.errorCode === null
          ? null
          : identifier(entry.errorCode)
        const errorMessage = entry.errorMessage === undefined || entry.errorMessage === null
          ? null
          : safeTaskString(entry.errorMessage, 512, true).slice(0, 512)
        parsed.push({ relPath, size, plannedAction, outcome, bytesTransferred, errorCode, errorMessage })
      }
      return this.#database.transaction(() => {
        const runRow = this.#stmt(
          'SELECT ledger_total_count, ledger_truncated FROM job_runs WHERE actor_id = ? AND run_id = ?',
        ).get(actorId, runId) as { ledger_total_count: number | null; ledger_truncated: number } | undefined
        if (!runRow) fail('RUN_NOT_FOUND')
        const meta = this.#stmt(
          'SELECT COUNT(*) AS count, COALESCE(MAX(seq), 0) AS max_seq FROM run_ledger_items WHERE run_id = ?',
        ).get(runId) as { count: number; max_seq: number }
        let currentCount = meta.count
        let maxSeq = meta.max_seq
        let truncated = runRow.ledger_truncated === 1
        let extraInserted = 0
        const now = Date.now()
        const checkExisting = this.#stmt(
          'SELECT size FROM run_ledger_items WHERE run_id = ? AND rel_path = ?',
        )
        const updateExisting = this.#stmt(`
          UPDATE run_ledger_items
          SET size = ?, outcome = ?, bytes_transferred = ?, error_code = ?, error_message = ?, updated_at = ?
          WHERE run_id = ? AND rel_path = ?
        `)
        const insertItem = this.#stmt(`
          INSERT INTO run_ledger_items
            (run_id, seq, rel_path, size, planned_action, outcome, bytes_transferred, error_code, error_message, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        const findEvictable = this.#stmt(`
          SELECT rel_path FROM run_ledger_items
          WHERE run_id = ? AND outcome != 'failed'
          ORDER BY CASE WHEN outcome IN ('skipped', 'succeeded') THEN 0 ELSE 1 END, seq ASC
          LIMIT 1
        `)
        const deleteByPath = this.#stmt(
          'DELETE FROM run_ledger_items WHERE run_id = ? AND rel_path = ?',
        )

        let updatedCount = 0
        for (const item of parsed) {
          const existing = checkExisting.get(runId, item.relPath) as { size: number } | undefined
          if (existing) {
            const nextSize = item.size ?? existing.size
            const nextBytes = item.outcome === 'succeeded' && (item.bytesTransferred ?? 0) === 0 && nextSize > 0
              ? nextSize
              : (item.bytesTransferred ?? 0)
            updateExisting.run(nextSize, item.outcome, nextBytes, item.errorCode ?? null, item.errorMessage ?? null, now, runId, item.relPath)
            updatedCount += 1
            continue
          }
          extraInserted += 1
          if (currentCount < MAX_LEDGER_ITEMS_PER_RUN) {
            maxSeq += 1
            currentCount += 1
            insertItem.run(
              runId, maxSeq, item.relPath, item.size ?? 0, item.plannedAction ?? 'add',
              item.outcome, item.bytesTransferred ?? 0, item.errorCode ?? null, item.errorMessage ?? null, now,
            )
            updatedCount += 1
          } else {
            truncated = true
            if (item.outcome === 'failed') {
              const victim = findEvictable.get(runId) as { rel_path: string } | undefined
              if (victim) {
                deleteByPath.run(runId, victim.rel_path)
                maxSeq += 1
                insertItem.run(
                  runId, maxSeq, item.relPath, item.size ?? 0, item.plannedAction ?? 'add',
                  'failed', item.bytesTransferred ?? 0, item.errorCode ?? null, item.errorMessage ?? null, now,
                )
                updatedCount += 1
              }
            }
          }
        }
        const observedTotal = Math.max(
          runRow.ledger_total_count ?? 0,
          currentCount + (truncated ? extraInserted : 0),
          totalObservedCount ?? 0,
        )
        if (observedTotal > MAX_LEDGER_ITEMS_PER_RUN) truncated = true
        if (truncated !== (runRow.ledger_truncated === 1) || (observedTotal > (runRow.ledger_total_count ?? -1) && observedTotal > 0)) {
          this.#stmt(
            'UPDATE job_runs SET ledger_total_count = ?, ledger_truncated = ? WHERE run_id = ?',
          ).run(observedTotal > 0 ? observedTotal : runRow.ledger_total_count, truncated ? 1 : 0, runId)
        }
        return { updatedCount, truncated }
      }).immediate()
    })
  }

  finalizeLedger(value: unknown): { finalized: boolean } {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'runOutcome', 'errorCode', 'errorMessage'])
      const actorId = identifier(input.actorId)
      const runId = identifier(input.runId)
      const runOutcome = input.runOutcome as 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'unknown'
      if (!['succeeded', 'partial', 'failed', 'cancelled', 'unknown'].includes(runOutcome)) fail('INVALID_REQUEST')
      const errorCode = input.errorCode === undefined || input.errorCode === null ? null : identifier(input.errorCode)
      const errorMessage = input.errorMessage === undefined || input.errorMessage === null
        ? null
        : safeTaskString(input.errorMessage, 512, true).slice(0, 512)
      return this.#database.transaction(() => {
        const exists = this.#database.prepare('SELECT run_id FROM job_runs WHERE actor_id = ? AND run_id = ?').get(actorId, runId)
        if (!exists) fail('RUN_NOT_FOUND')
        const now = Date.now()
        if (runOutcome === 'succeeded') {
          this.#database.prepare(`
            UPDATE run_ledger_items
            SET outcome = CASE WHEN planned_action = 'skip' THEN 'skipped' ELSE 'succeeded' END,
                bytes_transferred = CASE
                  WHEN planned_action IN ('skip', 'delete') THEN 0
                  WHEN bytes_transferred > 0 THEN bytes_transferred
                  ELSE size
                END,
                updated_at = ?
            WHERE run_id = ? AND outcome IN ('pending', 'running')
          `).run(now, runId)
        } else {
          if (runOutcome === 'failed') {
            const counts = this.#database.prepare(`
              SELECT COUNT(*) AS total,
                     SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed
              FROM run_ledger_items WHERE run_id = ?
            `).get(runId) as { total: number; failed: number | null }
            if (counts.total === 1 && (counts.failed ?? 0) === 0) {
              this.#database.prepare(`
                UPDATE run_ledger_items
                SET outcome = 'failed', error_code = COALESCE(error_code, ?), error_message = COALESCE(error_message, ?), updated_at = ?
                WHERE run_id = ? AND outcome IN ('pending', 'running')
              `).run(errorCode ?? 'ENGINE_FAILED', errorMessage ?? '文件传输失败', now, runId)
            }
          }
          this.#database.prepare(`
            UPDATE run_ledger_items
            SET outcome = 'unconfirmed', updated_at = ?
            WHERE run_id = ? AND outcome IN ('pending', 'running')
          `).run(now, runId)
        }
        return { finalized: true }
      }).immediate()
    })
  }

  listLedger(value: unknown): RunLedgerPage {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId', 'filter', 'query', 'limit', 'offset'])
      const actorId = identifier(input.actorId)
      const runId = identifier(input.runId)
      const filter: RunLedgerFilter = input.filter === undefined
        ? 'all'
        : input.filter === 'all' || input.filter === 'failed' || input.filter === 'changed' || input.filter === 'skipped'
          ? input.filter
          : fail('INVALID_REQUEST')
      const query = input.query === undefined ? '' : typeof input.query === 'string' ? input.query.trim().slice(0, 256) : fail('INVALID_REQUEST')
      const limit = input.limit === undefined ? 500 : input.limit
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_LEDGER_ITEMS_PER_RUN) fail('INVALID_REQUEST')
      const offset = input.offset === undefined ? 0 : input.offset
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) fail('INVALID_REQUEST')

      const runRow = this.#stmt(
        'SELECT ledger_total_count, ledger_truncated FROM job_runs WHERE actor_id = ? AND run_id = ?',
      ).get(actorId, runId) as { ledger_total_count: number | null; ledger_truncated: number } | undefined
      if (!runRow) fail('RUN_NOT_FOUND')

      const countRow = this.#stmt(`
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
          COALESCE(SUM(CASE WHEN planned_action IN ('update', 'delete') THEN 1 ELSE 0 END), 0) AS changed,
          COALESCE(SUM(CASE WHEN outcome = 'skipped' THEN 1 ELSE 0 END), 0) AS skipped
        FROM run_ledger_items
        WHERE run_id = ?
      `).get(runId) as { total: number; failed: number; changed: number; skipped: number }

      const clauses = ['run_id = ?']
      const params: SqlValue[] = [runId]
      if (filter === 'failed') clauses.push("outcome = 'failed'")
      else if (filter === 'changed') clauses.push("planned_action IN ('update', 'delete')")
      else if (filter === 'skipped') clauses.push("outcome = 'skipped'")
      if (query) {
        const escaped = query.replace(/[\\%_]/g, ch => `\\${ch}`)
        clauses.push("rel_path LIKE ? ESCAPE '\\' COLLATE NOCASE")
        params.push(`%${escaped}%`)
      }
      const whereSql = clauses.join(' AND ')
      const matchedRow = this.#stmt(
        `SELECT COUNT(*) AS count FROM run_ledger_items WHERE ${whereSql}`,
      ).get(...params) as { count: number }

      const rows = this.#stmt(`
        SELECT seq, rel_path, size, planned_action, outcome, bytes_transferred, error_code, error_message, updated_at
        FROM run_ledger_items
        WHERE ${whereSql}
        ORDER BY CASE WHEN outcome = 'failed' THEN 0 ELSE 1 END, seq ASC
        LIMIT ? OFFSET ?
      `).all(...params, limit, offset) as {
        seq: number
        rel_path: string
        size: number
        planned_action: RunLedgerPlannedAction
        outcome: RunLedgerOutcome
        bytes_transferred: number
        error_code: string | null
        error_message: string | null
        updated_at: number
      }[]

      return {
        items: rows.map(row => ({
          seq: row.seq,
          relPath: row.rel_path,
          size: row.size,
          plannedAction: row.planned_action,
          outcome: row.outcome,
          bytesTransferred: row.bytes_transferred,
          errorCode: row.error_code,
          errorMessage: row.error_message,
          updatedAt: row.updated_at,
        })),
        totalMatched: matchedRow.count,
        storedCount: countRow.total,
        ledgerTotalCount: typeof runRow.ledger_total_count === 'number' ? runRow.ledger_total_count : null,
        ledgerTruncated: runRow.ledger_truncated === 1,
        counts: {
          all: countRow.total,
          failed: countRow.failed,
          changed: countRow.changed,
          skipped: countRow.skipped,
        },
      }
    })
  }

  #purgeRunRow(actorId: string, runId: string, approvalId: string): void {
    this.#database.prepare('UPDATE job_runs SET parent_run_id = NULL WHERE parent_run_id = ?').run(runId)
    this.#database.prepare('UPDATE approval_records SET parent_run_id = NULL WHERE parent_run_id = ?').run(runId)
    this.#database.prepare('UPDATE approval_records SET consumed_run_id = NULL WHERE consumed_run_id = ?').run(runId)
    this.#database.prepare('DELETE FROM run_ledger_items WHERE run_id = ?').run(runId)
    this.#database.prepare('DELETE FROM submission_intents WHERE stage_id IN (SELECT stage_id FROM run_stages WHERE run_id = ?)').run(runId)
    this.#database.prepare('DELETE FROM run_stages WHERE run_id = ?').run(runId)
    this.#database.prepare('DELETE FROM audit_events WHERE run_id = ? OR approval_id = ?').run(runId, approvalId)
    this.#database.prepare('DELETE FROM job_runs WHERE actor_id = ? AND run_id = ?').run(actorId, runId)
    this.#database.prepare('DELETE FROM approval_records WHERE actor_id = ? AND approval_id = ? AND consumed_run_id IS NULL').run(actorId, approvalId)
  }

  deleteRun(value: unknown): { deleted: boolean } {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'runId'])
      const actorId = identifier(input.actorId)
      const runId = identifier(input.runId)
      return this.#database.transaction(() => {
        const row = this.#database.prepare(
          'SELECT status, approval_id FROM job_runs WHERE actor_id = ? AND run_id = ?',
        ).get(actorId, runId) as { status: string; approval_id: string } | undefined
        if (!row) fail('RUN_NOT_FOUND')
        if (!TERMINAL_DELETABLE_STATUSES.has(row.status)) fail('RUN_NOT_TERMINAL')
        this.#purgeRunRow(actorId, runId, row.approval_id)
        return { deleted: true }
      }).immediate()
    })
  }

  clearFinishedRuns(value: unknown): { deletedCount: number } {
    return this.#perform(() => {
      const input = object(value, ['actorId'])
      const actorId = identifier(input.actorId)
      return this.#database.transaction(() => {
        const rows = this.#database.prepare(`
          SELECT run_id, approval_id FROM job_runs
          WHERE actor_id = ? AND status IN ('succeeded', 'failed', 'partial', 'cancelled')
        `).all(actorId) as { run_id: string; approval_id: string }[]
        for (const row of rows) {
          this.#purgeRunRow(actorId, row.run_id, row.approval_id)
        }
        return { deletedCount: rows.length }
      }).immediate()
    })
  }

  listTasks(value: unknown): readonly TaskDefinition[] {
    return this.#perform(() => {
      const input = object(value, ['actorId'])
      const actorId = identifier(input.actorId)
      const rows = this.#database.prepare(`
        SELECT task_id, revision, name, operation, node_id, definition_json, created_at, updated_at
        FROM task_definitions
        WHERE actor_id = ?
        ORDER BY updated_at DESC, task_id DESC
      `).all(actorId) as {
        task_id: string; revision: number; name: string; operation: TransferOperation;
        node_id: string; definition_json: string; created_at: number; updated_at: number
      }[]
      return rows.map((row) => this.#hydrateTask(row))
    })
  }

  getTask(value: unknown): TaskDefinition | null {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'taskId'])
      const actorId = identifier(input.actorId)
      const taskId = identifier(input.taskId)
      const row = this.#database.prepare(`
        SELECT task_id, revision, name, operation, node_id, definition_json, created_at, updated_at
        FROM task_definitions
        WHERE actor_id = ? AND task_id = ?
      `).get(actorId, taskId) as {
        task_id: string; revision: number; name: string; operation: TransferOperation;
        node_id: string; definition_json: string; created_at: number; updated_at: number
      } | undefined
      return row ? this.#hydrateTask(row) : null
    })
  }

  saveTask(value: unknown): TaskDefinition {
    return this.#perform(() => {
      assertNoForbiddenKeys(value)
      const input = object(value, [
        'actorId', 'taskId', 'name', 'operation', 'nodeId', 'source', 'destination',
        'selection', 'verification', 'options',
      ])
      const actorId = identifier(input.actorId)
      const taskId = input.taskId === undefined ? randomUUID() : identifier(input.taskId)
      const name = safeDisplayName(input.name)
      const operation = input.operation as TransferOperation
      if (operation !== 'copy' && operation !== 'move' && operation !== 'sync') fail('INVALID_REQUEST')
      const nodeId = identifier(input.nodeId)
      const source = parseTaskEndpoint(input.source)
      const destination = parseTaskEndpoint(input.destination)
      if (source.type === 'local' && destination.type === 'local') fail('INVALID_REQUEST')
      const selection = parseTaskSelection(input.selection, operation)
      const verification = parseVerification(input.verification)
      const options = parseTransferOptionsStrict(input.options)
      const definitionJson = JSON.stringify({ source, destination, selection, verification, options })
      return this.#database.transaction(() => {
        const now = Date.now()
        if (input.taskId !== undefined) {
          const existing = this.#database.prepare('SELECT revision, created_at FROM task_definitions WHERE actor_id = ? AND task_id = ?')
            .get(actorId, taskId) as { revision: number; created_at: number } | undefined
          if (!existing) fail('TASK_NOT_FOUND')
          const nextRevision = existing.revision + 1
          this.#database.prepare(`
            UPDATE task_definitions
            SET revision = ?, name = ?, operation = ?, node_id = ?, definition_json = ?, updated_at = ?
            WHERE actor_id = ? AND task_id = ?
          `).run(nextRevision, name, operation, nodeId, definitionJson, now, actorId, taskId)
          return {
            taskId, revision: nextRevision, name, operation, nodeId, source, destination,
            selection, verification, options, createdAt: existing.created_at, updatedAt: now,
          }
        }
        this.#database.prepare(`
          INSERT INTO task_definitions
            (task_id, actor_id, revision, name, operation, node_id, definition_json, created_at, updated_at)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
        `).run(taskId, actorId, name, operation, nodeId, definitionJson, now, now)
        return {
          taskId, revision: 1, name, operation, nodeId, source, destination,
          selection, verification, options, createdAt: now, updatedAt: now,
        }
      }).immediate()
    })
  }

  deleteTask(value: unknown): { deleted: boolean } {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'taskId'])
      const actorId = identifier(input.actorId)
      const taskId = identifier(input.taskId)
      const res = this.#database.prepare('DELETE FROM task_definitions WHERE actor_id = ? AND task_id = ?')
        .run(actorId, taskId) as { changes?: number }
      return { deleted: (res.changes ?? 0) > 0 }
    })
  }

  listPresets(value: unknown): readonly PolicyPreset[] {
    return this.#perform(() => {
      const input = object(value, ['actorId'])
      const actorId = identifier(input.actorId)
      const rows = this.#database.prepare(`
        SELECT preset_id, name, verification, options_json, created_at, updated_at
        FROM policy_presets
        WHERE actor_id = ?
        ORDER BY updated_at DESC, preset_id DESC
      `).all(actorId) as {
        preset_id: string; name: string; verification: 'default' | 'checksum' | 'readback';
        options_json: string; created_at: number; updated_at: number
      }[]
      return rows.map((row) => ({
        presetId: row.preset_id,
        name: row.name,
        verification: row.verification,
        options: JSON.parse(row.options_json) as TransferExecutionOptions,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }))
    })
  }

  savePreset(value: unknown): PolicyPreset {
    return this.#perform(() => {
      assertNoForbiddenKeys(value)
      const input = object(value, ['actorId', 'presetId', 'name', 'verification', 'options'])
      const actorId = identifier(input.actorId)
      const presetId = input.presetId === undefined ? randomUUID() : identifier(input.presetId)
      const name = safeDisplayName(input.name)
      const verification = parseVerification(input.verification)
      const options = parseTransferOptionsStrict(input.options)
      const optionsJson = JSON.stringify(options)
      return this.#database.transaction(() => {
        const now = Date.now()
        if (input.presetId !== undefined) {
          const existing = this.#database.prepare('SELECT created_at FROM policy_presets WHERE actor_id = ? AND preset_id = ?')
            .get(actorId, presetId) as { created_at: number } | undefined
          if (!existing) fail('PRESET_NOT_FOUND')
          this.#database.prepare(`
            UPDATE policy_presets SET name = ?, verification = ?, options_json = ?, updated_at = ?
            WHERE actor_id = ? AND preset_id = ?
          `).run(name, verification, optionsJson, now, actorId, presetId)
          return { presetId, name, verification, options, createdAt: existing.created_at, updatedAt: now }
        }
        this.#database.prepare(`
          INSERT INTO policy_presets (preset_id, actor_id, name, verification, options_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(presetId, actorId, name, verification, optionsJson, now, now)
        return { presetId, name, verification, options, createdAt: now, updatedAt: now }
      }).immediate()
    })
  }

  deletePreset(value: unknown): { deleted: boolean } {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'presetId'])
      const actorId = identifier(input.actorId)
      const presetId = identifier(input.presetId)
      const res = this.#database.prepare('DELETE FROM policy_presets WHERE actor_id = ? AND preset_id = ?')
        .run(actorId, presetId) as { changes?: number }
      return { deleted: (res.changes ?? 0) > 0 }
    })
  }

  hasActiveCredentialReference(value: unknown): boolean {
    return this.#perform(() => {
      const input = object(value, ['actorId', 'credentialRevisions'])
      const actorId = identifier(input.actorId)
      if (!Array.isArray(input.credentialRevisions)) fail('INVALID_REQUEST')
      const revSet = new Set<string>()
      for (const rev of input.credentialRevisions) revSet.add(identifier(rev))
      if (!revSet.size) return false
      const now = Date.now()
      const rows = this.#database.prepare(`
        SELECT es.spec_json FROM job_runs jr
        JOIN execution_specs es ON es.digest = jr.spec_digest
        WHERE jr.actor_id = ? AND jr.status IN ('queued', 'submitting', 'running', 'cancelling', 'reconciling', 'unknown')
        UNION
        SELECT es.spec_json FROM approval_records ar
        JOIN execution_specs es ON es.digest = ar.spec_digest
        WHERE ar.actor_id = ? AND ar.consumed_run_id IS NULL AND ar.expires_at > ?
      `).all(actorId, actorId, now) as { spec_json: string }[]
      for (const row of rows) {
        try {
          const spec = JSON.parse(row.spec_json) as CopyExecutionSpec
          if (spec.source.type === 's3' && revSet.has(spec.source.credentialRevision)) return true
          if (spec.destination.type === 's3' && revSet.has(spec.destination.credentialRevision)) return true
        } catch {
          return true
        }
      }
      return false
    })
  }

  #hydrateTask(row: {
    task_id: string; revision: number; name: string; operation: TransferOperation;
    node_id: string; definition_json: string; created_at: number; updated_at: number
  }): TaskDefinition {
    const body = JSON.parse(row.definition_json) as {
      source: TaskEndpoint; destination: TaskEndpoint; selection: CopySelection;
      verification: 'default' | 'checksum' | 'readback'; options: TransferExecutionOptions
    }
    return {
      taskId: row.task_id,
      revision: row.revision,
      name: row.name,
      operation: row.operation,
      nodeId: row.node_id,
      source: body.source,
      destination: body.destination,
      selection: body.selection,
      verification: body.verification,
      options: body.options,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  close(): void {
    if (!this.#closed) {
      this.#closed = true
      this.#statements.clear()
      this.#verifiedSpecs.clear()
      this.#database.close()
    }
  }
}
