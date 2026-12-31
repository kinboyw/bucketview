import { randomUUID } from 'node:crypto'
import { createS3StorageConnection } from '../../../src/common/storage-connection'
import type {
  ConnectionLockStateSource,
  ConnectionReviewFlag,
  S3StorageConnection,
} from '../../../src/common/storage-connection'
import {
  CONNECTION_GROUP_COLOR_IDS,
  type CommitNameRepairResult,
  type ConnectionEditAuthorization,
  type ConnectionGroupColorId,
  type ConnectionGroupEntry,
  type ConnectionHistoryAction,
  type ConnectionHistoryEntry,
  type ConnectionHistorySnapshot,
  type ConnectionTombstoneEntry,
  type ConnectionUnlockChallenge,
  type ConnectionUnlockPurpose,
  type CredentialSummary,
  type LegacyNameCandidate,
  type LegacyNameRepairPreviewItem,
} from '../../common/storage-workbench/connection-ipc'

export interface ConnectionCredentials { readonly accessKeyId: string; readonly accessKeySecret: string }
export interface ConnectionPersistence {
  read(): string | null
  write(content: string): void
  backup?(content: string, suffix?: string): void
}
export interface CredentialCipher { seal(plaintext: string): string; open(ciphertext: string): string }
interface SecretRevision { readonly credentials: ConnectionCredentials; readonly sealed: string | null }
interface CredentialEntity {
  readonly id: string
  readonly label: string
  readonly metadataRevision: string
  readonly lifetime: 'session' | 'persistent'
  readonly currentRevision: string
  readonly revisions: ReadonlyMap<string, SecretRevision>
}

interface AuthChallengeRecord {
  readonly challengeId: string
  readonly connectionId: string
  readonly expectedRevision: string
  readonly purpose: ConnectionUnlockPurpose
  readonly windowId: number | undefined
  readonly nonce: string
  readonly expiresAt: number
  failedAttempts: number
}

interface EditAuthorizationRecord {
  readonly authorizationToken: string
  readonly connectionId: string
  readonly expectedRevision: string
  readonly purpose: ConnectionUnlockPurpose
  readonly windowId: number | undefined
  readonly expiresAt: number
  consumed: boolean
}

export interface RepositoryAuthContext {
  readonly windowId?: number
}

const MAX_STORE_BYTES = 4 * 1024 * 1024
const HISTORY_LIMIT = 20
const TOMBSTONE_LIMIT = 20
const DEFAULT_GROUP_NAME = '默认分组'
const GROUP_LIMIT = 64
const CHALLENGE_TTL_MS = 5 * 60 * 1000
const AUTHORIZATION_TTL_MS = 5 * 60 * 1000
const MAX_CHALLENGE_ATTEMPTS = 5
const VALID_GROUP_COLORS = new Set<string>(CONNECTION_GROUP_COLOR_IDS)
const VALID_PURPOSES = new Set<ConnectionUnlockPurpose>(['edit', 'delete', 'restore', 'data-permission', 'credential-change'])
const VALID_ACTIONS = new Set<ConnectionHistoryAction>([
  'create', 'edit', 'import-name-repair', 'provider-change', 'advanced-change',
  'credential-rotate', 'data-permission-change', 'restore', 'delete', 'migrate',
])

function record(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new Error('INVALID_CONNECTION_REQUEST')
  }
  return input as Record<string, unknown>
}

function text(input: unknown, code: string): string {
  if (typeof input !== 'string' || !input.trim() || input.length > 256 || input.includes('\0')) throw new Error(code)
  return input
}

function credentialsFrom(input: unknown): ConnectionCredentials {
  const value = record(input, ['accessKeyId', 'accessKeySecret'])
  for (const key of ['accessKeyId', 'accessKeySecret']) {
    if (typeof value[key] !== 'string' || !value[key] || value[key].length > 16384 || value[key].includes('\0')) {
      throw new Error('INVALID_CREDENTIALS')
    }
  }
  return Object.freeze({ accessKeyId: value.accessKeyId as string, accessKeySecret: value.accessKeySecret as string })
}

function lifetime(input: unknown): 'session' | 'persistent' {
  if (input !== 'session' && input !== 'persistent') throw new Error('INVALID_CONNECTION_REQUEST')
  return input
}

function optionalFlag(input: unknown, code = 'INVALID_CONNECTION_REQUEST'): boolean | undefined {
  if (input === undefined) return undefined
  if (typeof input !== 'boolean') throw new Error(code)
  return input
}

function normalizeEndpointForMatch(rawEndpoint: string, useSSL?: boolean): string {
  const trimmed = rawEndpoint.trim()
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `${useSSL === false ? 'http' : 'https'}://${trimmed}`
  try {
    const parsed = new URL(withScheme)
    const scheme = parsed.protocol.toLowerCase()
    const host = parsed.hostname.toLowerCase()
    const defaultPort = (scheme === 'https:' && parsed.port === '443') || (scheme === 'http:' && parsed.port === '80')
    const port = parsed.port && !defaultPort ? `:${parsed.port}` : ''
    const pathname = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
    return `${scheme}//${host}${port}${pathname}`
  } catch {
    return trimmed.toLowerCase()
  }
}

function normalizeScopeSignature(scope: S3StorageConnection['scopePolicy']): string {
  if (scope.kind === 'allAuthorizedBuckets') return 'all'
  if (scope.kind === 'bucket') return `bucket:${scope.bucket}`
  return `prefix:${scope.bucket}:${scope.prefix}`
}

function legacyScopeSignature(bucket?: string, pathPrefix?: string): string {
  const b = typeof bucket === 'string' ? bucket.trim() : ''
  const p = typeof pathPrefix === 'string' ? pathPrefix : ''
  if (!b) return 'all'
  if (!p) return `bucket:${b}`
  return `prefix:${b}:${p}`
}

function isFallbackDisplayName(conn: S3StorageConnection): boolean {
  const name = conn.displayName.trim()
  if (!name) return true
  if (/^旧连接-\d+$/.test(name)) return true
  if (conn.scopePolicy.kind !== 'allAuthorizedBuckets' && name === conn.scopePolicy.bucket) return true
  if (name === conn.publicConfig.endpoint) return true
  try {
    const withScheme = /^[a-z]+:\/\//i.test(conn.publicConfig.endpoint)
      ? conn.publicConfig.endpoint
      : `${conn.publicConfig.useSSL === false ? 'http' : 'https'}://${conn.publicConfig.endpoint}`
    const parsed = new URL(withScheme)
    if (name === parsed.host || name === parsed.hostname) return true
  } catch {}
  return false
}

function toSnapshot(config: S3StorageConnection): ConnectionHistorySnapshot {
  return Object.freeze({
    id: config.id,
    displayName: config.displayName,
    group: config.group,
    enabled: config.enabled,
    configLocked: config.configLocked,
    dataReadOnly: Boolean(config.dataReadOnly),
    lockStateSource: config.lockStateSource ?? 'default',
    ...(config.reviewFlags?.length ? { reviewFlags: config.reviewFlags } : {}),
    publicConfig: config.publicConfig,
    credentialRef: config.credentialRef,
    scopePolicy: config.scopePolicy,
    scopeRevision: config.scopeRevision,
    defaultLocation: config.defaultLocation,
  })
}

function snapshotToConnection(snapshot: ConnectionHistorySnapshot, override?: Partial<{
  revision: string
  scopeRevision: string
  configLocked: boolean
  credentialRef: S3StorageConnection['credentialRef']
  displayName: string
}>): S3StorageConnection {
  const revision = override?.revision ?? snapshot.id
  const scopeRevision = override?.scopeRevision ?? snapshot.scopeRevision
  const defaultLocation = snapshot.defaultLocation === null
    ? null
    : {
        connectionId: snapshot.id,
        container: snapshot.defaultLocation.container,
        rawPath: snapshot.defaultLocation.rawPath,
        scopeRevision,
      }
  return createS3StorageConnection({
    schemaVersion: 1,
    provider: 's3',
    id: snapshot.id,
    displayName: override?.displayName ?? snapshot.displayName,
    group: snapshot.group,
    enabled: snapshot.enabled,
    configLocked: override?.configLocked ?? true,
    dataReadOnly: snapshot.dataReadOnly,
    lockStateSource: snapshot.lockStateSource,
    ...(snapshot.reviewFlags?.length ? { reviewFlags: snapshot.reviewFlags } : {}),
    revision,
    source: { kind: 'managed' },
    publicConfig: snapshot.publicConfig,
    credentialRef: override?.credentialRef ?? snapshot.credentialRef,
    scopePolicy: snapshot.scopePolicy,
    scopeRevision,
    defaultLocation,
  })
}

export class ConnectionRepository {
  private readonly records = new Map<string, S3StorageConnection>()
  private readonly credentials = new Map<string, CredentialEntity>()
  private readonly histories = new Map<string, readonly ConnectionHistoryEntry[]>()
  private readonly groups = new Map<string, ConnectionGroupEntry>()
  private readonly tombstones: ConnectionTombstoneEntry[] = []
  private readonly challenges = new Map<string, AuthChallengeRecord>()
  private readonly authorizations = new Map<string, EditAuthorizationRecord>()
  private readonly lastRepairAllowed = new Map<string, ReadonlySet<string>>()
  private readonly leases = new Map<string, number>()
  private initialized = false

  constructor(private readonly persistence: ConnectionPersistence, private readonly cipher: CredentialCipher,
    private readonly publish: (config: S3StorageConnection, credentials: ConnectionCredentials) => void,
    private readonly makeId: () => string = randomUUID,
    private readonly hasDurableRunReference: (credentialId: string) => boolean | 'unknown' = () => 'unknown',
    private readonly revoke: (connectionId: string) => void = () => {},
    private readonly now: () => number = Date.now) {}

  private seal(credentialId: string, revision: string, credentials: ConnectionCredentials, usage: 'persistent' | 'session'): SecretRevision {
    return { credentials, sealed: usage === 'persistent' ? this.cipher.seal(JSON.stringify({
      schemaVersion: 2, credentialId, revision, credentials,
    })) : null }
  }

  private createEntity(label: string, usage: 'session' | 'persistent', credentials: ConnectionCredentials,
    entities: ReadonlyMap<string, CredentialEntity>): CredentialEntity {
    if (entities.size >= 100) throw new Error('CREDENTIAL_LIMIT')
    const id = this.makeId()
    if (entities.has(id)) throw new Error('CREDENTIAL_ID_COLLISION')
    const currentRevision = this.makeId()
    return { id, label: text(label, 'INVALID_CREDENTIAL_REQUEST'), lifetime: usage, currentRevision,
      metadataRevision: this.makeId(), revisions: new Map([[currentRevision, this.seal(id, currentRevision, credentials, usage)]]) }
  }

  private resolve(config: S3StorageConnection, entities: ReadonlyMap<string, CredentialEntity>): ConnectionCredentials {
    const entity = entities.get(config.credentialRef.id)
    const secret = entity?.revisions.get(config.credentialRef.revision)
    if (!entity || entity.lifetime !== config.credentialRef.lifetime || !secret) throw new Error('CREDENTIAL_UNAVAILABLE')
    return secret.credentials
  }

  private createHistoryEntry(
    config: S3StorageConnection,
    action: ConnectionHistoryAction,
    summary: string,
    credentialStatus: 'active' | 'deleted' = 'active',
    unrecoverableReason?: string,
  ): ConnectionHistoryEntry {
    return Object.freeze({
      historyId: this.makeId(),
      connectionId: config.id,
      revision: config.revision,
      timestamp: new Date(this.now()).toISOString(),
      action,
      summary,
      snapshot: toSnapshot(config),
      credentialStatus,
      ...(unrecoverableReason ? { unrecoverableReason } : {}),
    })
  }

  private appendHistory(
    histories: Map<string, readonly ConnectionHistoryEntry[]>,
    entry: ConnectionHistoryEntry,
  ): void {
    const previous = histories.get(entry.connectionId) ?? []
    histories.set(entry.connectionId, Object.freeze([entry, ...previous].slice(0, HISTORY_LIMIT)))
  }

  private migrateConnectionToV3(raw: unknown): S3StorageConnection {
    const base = createS3StorageConnection(raw)
    const rawObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const wasLocked = base.configLocked === true
    const explicitDataRo = typeof rawObj.dataReadOnly === 'boolean' ? rawObj.dataReadOnly : undefined
    const dataReadOnly = explicitDataRo !== undefined ? explicitDataRo : wasLocked
    const lockStateSource: ConnectionLockStateSource = base.lockStateSource
      ?? (wasLocked && explicitDataRo === undefined ? 'legacyUnknown' : 'default')
    const reviewFlags: readonly ConnectionReviewFlag[] | undefined = base.reviewFlags
      ?? (wasLocked && explicitDataRo === undefined ? ['legacyLockReview'] : undefined)
    return createS3StorageConnection({
      ...base,
      configLocked: true,
      dataReadOnly,
      lockStateSource,
      ...(reviewFlags ? { reviewFlags } : {}),
    })
  }

  private normalizeGroupName(raw: unknown): string {
    if (raw === undefined || raw === null) return DEFAULT_GROUP_NAME
    if (typeof raw !== 'string' || raw.includes('\0')) throw new Error('INVALID_CONNECTION_REQUEST')
    const trimmed = raw.trim()
    if (!trimmed) return DEFAULT_GROUP_NAME
    if (trimmed.length > 60) throw new Error('INVALID_CONNECTION_REQUEST')
    return trimmed
  }

  private nextColorForGroup(name: string, groupsMap: ReadonlyMap<string, ConnectionGroupEntry>): ConnectionGroupColorId {
    if (name === DEFAULT_GROUP_NAME) return 'slate'
    const used = new Set([...groupsMap.values()].map(item => item.colorId))
    const candidate = CONNECTION_GROUP_COLOR_IDS.find(id => id !== 'slate' && !used.has(id))
    if (candidate) return candidate
    return CONNECTION_GROUP_COLOR_IDS[groupsMap.size % CONNECTION_GROUP_COLOR_IDS.length]
  }

  private ensureGroupInMap(
    groupsMap: Map<string, ConnectionGroupEntry>,
    rawName: string,
    explicitColor?: ConnectionGroupColorId,
  ): void {
    const name = this.normalizeGroupName(rawName)
    const existing = groupsMap.get(name)
    if (existing) {
      if (explicitColor && VALID_GROUP_COLORS.has(explicitColor) && explicitColor !== existing.colorId) {
        groupsMap.set(name, Object.freeze({ ...existing, colorId: explicitColor }))
      }
      return
    }
    if (groupsMap.size >= GROUP_LIMIT) return
    const colorId = explicitColor && VALID_GROUP_COLORS.has(explicitColor)
      ? explicitColor
      : this.nextColorForGroup(name, groupsMap)
    const order = name === DEFAULT_GROUP_NAME
      ? 0
      : Math.max(0, ...[...groupsMap.values()].map(item => item.order)) + 1
    groupsMap.set(name, Object.freeze({ name, colorId, order }))
  }

  private parseStoredGroups(rawGroups: unknown): Map<string, ConnectionGroupEntry> {
    const result = new Map<string, ConnectionGroupEntry>()
    result.set(DEFAULT_GROUP_NAME, Object.freeze({ name: DEFAULT_GROUP_NAME, colorId: 'slate', order: 0 }))
    if (rawGroups === undefined) return result
    if (!Array.isArray(rawGroups) || rawGroups.length > GROUP_LIMIT) throw new Error()
    for (const rawItem of rawGroups) {
      const item = record(rawItem, ['name', 'colorId', 'order'])
      const name = this.normalizeGroupName(item.name)
      const colorId = typeof item.colorId === 'string' && VALID_GROUP_COLORS.has(item.colorId)
        ? (item.colorId as ConnectionGroupColorId)
        : this.nextColorForGroup(name, result)
      const order = typeof item.order === 'number' && Number.isSafeInteger(item.order) && item.order >= 0
        ? item.order
        : result.size
      result.set(name, Object.freeze({ name, colorId, order }))
    }
    return result
  }

  private store(
    connections: ReadonlyMap<string, S3StorageConnection>,
    entities: ReadonlyMap<string, CredentialEntity>,
    histories: ReadonlyMap<string, readonly ConnectionHistoryEntry[]> = this.histories,
    tombstones: readonly ConnectionTombstoneEntry[] = this.tombstones,
    groups: ReadonlyMap<string, ConnectionGroupEntry> = this.groups,
  ): void {
    const connectionHistory: Record<string, readonly ConnectionHistoryEntry[]> = {}
    for (const [connectionId, entries] of histories) {
      const persistentEntries = entries
        .filter(entry => entry.snapshot.credentialRef.lifetime === 'persistent')
        .slice(0, HISTORY_LIMIT)
      if (persistentEntries.length) connectionHistory[connectionId] = persistentEntries
    }
    const persistentTombstones = tombstones
      .filter(entry => entry.snapshot.credentialRef.lifetime === 'persistent')
      .slice(0, TOMBSTONE_LIMIT)
    const serializedGroups = [...groups.values()]
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    const content = JSON.stringify({
      schemaVersion: 3,
      connections: [...connections.values()].filter(config => config.credentialRef.lifetime === 'persistent'),
      credentials: [...entities.values()].filter(entity => entity.lifetime === 'persistent').map(entity => ({
        id: entity.id, label: entity.label, metadataRevision: entity.metadataRevision, currentRevision: entity.currentRevision,
        revisions: [...entity.revisions].map(([revision, value]) => ({ revision, sealedCredentials: value.sealed })),
      })),
      connectionHistory,
      tombstones: persistentTombstones,
      groups: serializedGroups,
    })
    if (Buffer.byteLength(content, 'utf8') > MAX_STORE_BYTES) throw new Error('CONNECTION_LIMIT')
    this.persistence.write(content)
  }

  private commit(
    connections: Map<string, S3StorageConnection>,
    entities: Map<string, CredentialEntity>,
    persist: boolean,
    changed: readonly S3StorageConnection[] = [],
    histories: Map<string, readonly ConnectionHistoryEntry[]> = new Map(this.histories),
    tombstones: readonly ConnectionTombstoneEntry[] = [...this.tombstones],
    revokedIds: readonly string[] = [],
    groups: Map<string, ConnectionGroupEntry> = new Map(this.groups),
  ): void {
    if (persist) this.store(connections, entities, histories, tombstones, groups)
    this.records.clear()
    for (const [id, config] of connections) this.records.set(id, config)
    this.credentials.clear()
    for (const [id, entity] of entities) this.credentials.set(id, entity)
    this.histories.clear()
    for (const [id, entries] of histories) this.histories.set(id, entries)
    this.groups.clear()
    for (const [name, groupEntry] of groups) this.groups.set(name, groupEntry)
    this.tombstones.length = 0
    this.tombstones.push(...tombstones.slice(0, TOMBSTONE_LIMIT))
    for (const connectionId of revokedIds) this.revoke(connectionId)
    for (const config of changed) this.publish(config, this.resolve(config, entities))
  }

  private parseHistoryEntry(
    raw: unknown,
    expectedConnectionId: string | null,
    entities: ReadonlyMap<string, CredentialEntity>,
  ): ConnectionHistoryEntry {
    const entry = record(raw, ['historyId', 'connectionId', 'revision', 'timestamp', 'action', 'summary', 'snapshot', 'credentialStatus', 'unrecoverableReason'])
    const historyId = text(entry.historyId, 'CONNECTION_STORE_UNAVAILABLE')
    const connectionId = text(entry.connectionId, 'CONNECTION_STORE_UNAVAILABLE')
    if (expectedConnectionId && connectionId !== expectedConnectionId) throw new Error()
    const revision = text(entry.revision, 'CONNECTION_STORE_UNAVAILABLE')
    const timestamp = text(entry.timestamp, 'CONNECTION_STORE_UNAVAILABLE')
    if (!VALID_ACTIONS.has(entry.action as ConnectionHistoryAction)) throw new Error()
    const summary = typeof entry.summary === 'string' && !entry.summary.includes('\0') && entry.summary.length <= 512
      ? entry.summary
      : (() => { throw new Error() })()
    const snap = record(entry.snapshot, [
      'id', 'displayName', 'group', 'enabled', 'configLocked', 'dataReadOnly', 'lockStateSource', 'reviewFlags',
      'publicConfig', 'credentialRef', 'scopePolicy', 'scopeRevision', 'defaultLocation',
    ])
    if (snap.id !== connectionId) throw new Error()
    const validatedConfig = createS3StorageConnection({
      schemaVersion: 1,
      provider: 's3',
      id: snap.id,
      displayName: snap.displayName,
      group: snap.group,
      enabled: snap.enabled,
      configLocked: snap.configLocked,
      dataReadOnly: snap.dataReadOnly,
      ...(snap.lockStateSource !== undefined ? { lockStateSource: snap.lockStateSource } : {}),
      ...(snap.reviewFlags !== undefined ? { reviewFlags: snap.reviewFlags } : {}),
      revision,
      source: { kind: 'managed' },
      publicConfig: snap.publicConfig,
      credentialRef: snap.credentialRef,
      scopePolicy: snap.scopePolicy,
      scopeRevision: snap.scopeRevision,
      defaultLocation: snap.defaultLocation === null
        ? null
        : { ...(snap.defaultLocation as Record<string, unknown>), connectionId, scopeRevision: snap.scopeRevision },
    })
    const status = entry.credentialStatus === undefined ? 'active' : entry.credentialStatus
    if (status !== 'active' && status !== 'deleted') throw new Error()
    if (status === 'active') {
      const entity = entities.get(validatedConfig.credentialRef.id)
      if (!entity || !entity.revisions.has(validatedConfig.credentialRef.revision)) {
        // If deleted prior without status or corrupted check
        if (entry.credentialStatus !== 'deleted') throw new Error()
      }
    }
    const unrecoverableReason = entry.unrecoverableReason === undefined
      ? undefined
      : (typeof entry.unrecoverableReason === 'string' && !entry.unrecoverableReason.includes('\0')
        ? entry.unrecoverableReason
        : (() => { throw new Error() })())
    return Object.freeze({
      historyId,
      connectionId,
      revision,
      timestamp,
      action: entry.action as ConnectionHistoryAction,
      summary,
      snapshot: toSnapshot(validatedConfig),
      credentialStatus: status,
      ...(unrecoverableReason ? { unrecoverableReason } : {}),
    })
  }

  private loadCredentialEntities(rawCredentials: unknown): Map<string, CredentialEntity> {
    const entities = new Map<string, CredentialEntity>()
    if (!Array.isArray(rawCredentials) || rawCredentials.length > 100) throw new Error()
    for (const input of rawCredentials) {
      const stored = record(input, ['id', 'label', 'metadataRevision', 'currentRevision', 'revisions'])
      const id = text(stored.id, 'INVALID_CREDENTIAL_REQUEST')
      if (entities.has(id) || !Array.isArray(stored.revisions) || !stored.revisions.length || stored.revisions.length > 100) throw new Error()
      const revisions = new Map<string, SecretRevision>()
      for (const inputRevision of stored.revisions) {
        const item = record(inputRevision, ['revision', 'sealedCredentials'])
        const revision = text(item.revision, 'INVALID_CREDENTIAL_REQUEST')
        if (revisions.has(revision) || typeof item.sealedCredentials !== 'string') throw new Error()
        const secret = record(JSON.parse(this.cipher.open(item.sealedCredentials)),
          ['schemaVersion', 'credentialId', 'revision', 'credentials'])
        if (secret.schemaVersion !== 2 || secret.credentialId !== id || secret.revision !== revision) throw new Error()
        revisions.set(revision, { credentials: credentialsFrom(secret.credentials), sealed: item.sealedCredentials })
      }
      const currentRevision = text(stored.currentRevision, 'INVALID_CREDENTIAL_REQUEST')
      if (!revisions.has(currentRevision)) throw new Error()
      entities.set(id, { id, label: text(stored.label, 'INVALID_CREDENTIAL_REQUEST'),
        metadataRevision: text(stored.metadataRevision, 'INVALID_CREDENTIAL_REQUEST'), currentRevision,
        lifetime: 'persistent', revisions })
    }
    return entities
  }

  initialize(): void {
    if (this.initialized) return
    try {
      const content = this.persistence.read()
      const pendingConnections = new Map<string, S3StorageConnection>()
      let pendingCredentials = new Map<string, CredentialEntity>()
      const pendingHistories = new Map<string, readonly ConnectionHistoryEntry[]>()
      const pendingTombstones: ConnectionTombstoneEntry[] = []
      let pendingGroups = this.parseStoredGroups(undefined)
      if (content !== null) {
        if (Buffer.byteLength(content, 'utf8') > MAX_STORE_BYTES) throw new Error()
        const document = record(JSON.parse(content), ['schemaVersion', 'connections', 'credentials', 'connectionHistory', 'tombstones', 'groups'])
        if (!Array.isArray(document.connections) || document.connections.length > 100) throw new Error()
        if (document.schemaVersion === 1) {
          if ('credentials' in document || 'connectionHistory' in document || 'tombstones' in document || 'groups' in document) throw new Error()
          for (const input of document.connections) {
            const stored = record(input, ['config', 'sealedCredentials'])
            const config = this.migrateConnectionToV3(stored.config)
            if (config.credentialRef.lifetime !== 'persistent' || typeof stored.sealedCredentials !== 'string'
              || pendingConnections.has(config.id) || pendingCredentials.has(config.credentialRef.id)) throw new Error()
            const secret = record(JSON.parse(this.cipher.open(stored.sealedCredentials)),
              ['connectionId', 'credentialRevision', 'credentials'])
            if (secret.connectionId !== config.id || secret.credentialRevision !== config.credentialRef.revision) throw new Error()
            const credentials = credentialsFrom(secret.credentials)
            const id = config.credentialRef.id
            const revision = config.credentialRef.revision
            pendingCredentials.set(id, { id, label: config.displayName, metadataRevision: this.makeId(),
              lifetime: 'persistent', currentRevision: revision,
              revisions: new Map([[revision, this.seal(id, revision, credentials, 'persistent')]]) })
            pendingConnections.set(config.id, config)
            this.ensureGroupInMap(pendingGroups, config.group)
            this.appendHistory(pendingHistories, this.createHistoryEntry(config, 'migrate', '由 Schema v1 迁移并启用默认配置锁定'))
          }
          if (!this.persistence.backup) throw new Error()
          this.persistence.backup(content, '.v1.backup.json')
          this.store(pendingConnections, pendingCredentials, pendingHistories, pendingTombstones, pendingGroups)
        } else if (document.schemaVersion === 2) {
          if ('connectionHistory' in document || 'tombstones' in document || 'groups' in document) throw new Error()
          pendingCredentials = this.loadCredentialEntities(document.credentials)
          for (const input of document.connections) {
            const config = this.migrateConnectionToV3(input)
            if (config.credentialRef.lifetime !== 'persistent' || pendingConnections.has(config.id)) throw new Error()
            this.resolve(config, pendingCredentials)
            pendingConnections.set(config.id, config)
            this.ensureGroupInMap(pendingGroups, config.group)
            this.appendHistory(pendingHistories, this.createHistoryEntry(config, 'migrate', '由 Schema v2 升级至 Schema v3（已保留密文并建立变更基线）'))
          }
          if (!this.persistence.backup) throw new Error()
          this.persistence.backup(content, '.v2.backup.json')
          this.store(pendingConnections, pendingCredentials, pendingHistories, pendingTombstones, pendingGroups)
        } else if (document.schemaVersion === 3) {
          pendingCredentials = this.loadCredentialEntities(document.credentials)
          pendingGroups = this.parseStoredGroups(document.groups)
          for (const input of document.connections) {
            const config = createS3StorageConnection(input)
            if (config.credentialRef.lifetime !== 'persistent' || pendingConnections.has(config.id)) throw new Error()
            this.resolve(config, pendingCredentials)
            pendingConnections.set(config.id, config)
            this.ensureGroupInMap(pendingGroups, config.group)
          }
          if (document.connectionHistory !== undefined) {
            if (!document.connectionHistory || typeof document.connectionHistory !== 'object' || Array.isArray(document.connectionHistory)) throw new Error()
            for (const [connId, rawEntries] of Object.entries(document.connectionHistory as Record<string, unknown>)) {
              if (!Array.isArray(rawEntries) || rawEntries.length > HISTORY_LIMIT) throw new Error()
              const parsed = rawEntries.map(item => this.parseHistoryEntry(item, connId, pendingCredentials))
              pendingHistories.set(connId, Object.freeze(parsed))
            }
          }
          if (document.tombstones !== undefined) {
            if (!Array.isArray(document.tombstones) || document.tombstones.length > TOMBSTONE_LIMIT) throw new Error()
            for (const rawTomb of document.tombstones) {
              const tomb = record(rawTomb, ['connectionId', 'displayName', 'group', 'deletedAt', 'finalRevision', 'snapshot', 'history', 'credentialStatus', 'unrecoverableReason'])
              const connId = text(tomb.connectionId, 'CONNECTION_STORE_UNAVAILABLE')
              const finalRevision = text(tomb.finalRevision, 'CONNECTION_STORE_UNAVAILABLE')
              const deletedAt = text(tomb.deletedAt, 'CONNECTION_STORE_UNAVAILABLE')
              const status = tomb.credentialStatus === undefined ? 'active' : tomb.credentialStatus
              if (status !== 'active' && status !== 'deleted') throw new Error()
              const synthHistory = this.parseHistoryEntry({
                historyId: `tomb-${connId}`,
                connectionId: connId,
                revision: finalRevision,
                timestamp: deletedAt,
                action: 'delete',
                summary: 'deleted',
                snapshot: tomb.snapshot,
                credentialStatus: status,
                unrecoverableReason: tomb.unrecoverableReason,
              }, connId, pendingCredentials)
              if (!Array.isArray(tomb.history) || tomb.history.length > HISTORY_LIMIT) throw new Error()
              const histList = tomb.history.map(item => this.parseHistoryEntry(item, connId, pendingCredentials))
              pendingTombstones.push(Object.freeze({
                connectionId: connId,
                displayName: text(tomb.displayName, 'CONNECTION_STORE_UNAVAILABLE'),
                group: typeof tomb.group === 'string' && !tomb.group.includes('\0') ? tomb.group : '',
                deletedAt,
                finalRevision,
                snapshot: synthHistory.snapshot,
                history: Object.freeze(histList),
                credentialStatus: status,
                ...(synthHistory.unrecoverableReason ? { unrecoverableReason: synthHistory.unrecoverableReason } : {}),
              }))
            }
          }
        } else throw new Error()
      }
      for (const config of pendingConnections.values()) this.publish(config, this.resolve(config, pendingCredentials))
      for (const [id, config] of pendingConnections) this.records.set(id, config)
      for (const [id, entity] of pendingCredentials) this.credentials.set(id, entity)
      for (const [id, entries] of pendingHistories) this.histories.set(id, entries)
      this.groups.clear()
      for (const [name, groupEntry] of pendingGroups) this.groups.set(name, groupEntry)
      this.tombstones.length = 0
      this.tombstones.push(...pendingTombstones)
      this.initialized = true
    } catch { throw new Error('CONNECTION_STORE_UNAVAILABLE') }
  }

  private countCredentialSecondaryReferences(credentialId: string): { historyReferenceCount: number; tombstoneReferenceCount: number } {
    let historyReferenceCount = 0
    for (const entries of this.histories.values()) {
      for (const entry of entries) {
        if (entry.snapshot.credentialRef.id === credentialId) historyReferenceCount += 1
      }
    }
    let tombstoneReferenceCount = 0
    for (const tomb of this.tombstones) {
      const referenced = tomb.snapshot.credentialRef.id === credentialId
        || tomb.history.some(entry => entry.snapshot.credentialRef.id === credentialId)
      if (referenced) tombstoneReferenceCount += 1
    }
    return { historyReferenceCount, tombstoneReferenceCount }
  }

  listCredentials(): readonly CredentialSummary[] {
    this.assertReady()
    return [...this.credentials.values()].map(entity => {
      const accessKeyId = entity.revisions.get(entity.currentRevision)!.credentials.accessKeyId
      const refs = this.countCredentialSecondaryReferences(entity.id)
      return Object.freeze({ id: entity.id, label: entity.label, revision: entity.currentRevision,
        metadataRevision: entity.metadataRevision, lifetime: entity.lifetime,
        maskedIdentity: accessKeyId.length > 4 ? `••••${accessKeyId.slice(-4)}` : '••••',
        connectionIds: Object.freeze([...this.records.values()].filter(config => config.credentialRef.id === entity.id)
          .map(config => config.id)),
        ...refs,
      })
    })
  }

  createCredential(input: unknown): CredentialSummary {
    this.assertReady()
    const request = record(input, ['label', 'lifetime', 'credentials'])
    const usage = lifetime(request.lifetime)
    const entities = new Map(this.credentials)
    const entity = this.createEntity(text(request.label, 'INVALID_CREDENTIAL_REQUEST'), usage,
      credentialsFrom(request.credentials), entities)
    entities.set(entity.id, entity)
    this.commit(new Map(this.records), entities, usage === 'persistent')
    return this.listCredentials().find(value => value.id === entity.id)!
  }

  renameCredential(input: unknown): CredentialSummary {
    this.assertReady()
    const request = record(input, ['id', 'expectedMetadataRevision', 'label'])
    const entity = this.credentials.get(text(request.id, 'INVALID_CREDENTIAL_REQUEST'))
    if (!entity || entity.metadataRevision !== request.expectedMetadataRevision) throw new Error('CREDENTIAL_REVISION_CONFLICT')
    const entities = new Map(this.credentials)
    entities.set(entity.id, { ...entity, label: text(request.label, 'INVALID_CREDENTIAL_REQUEST'), metadataRevision: this.makeId() })
    this.commit(new Map(this.records), entities, entity.lifetime === 'persistent')
    return this.listCredentials().find(value => value.id === entity.id)!
  }

  private pruneAuthState(): void {
    const current = this.now()
    for (const [id, challenge] of this.challenges) {
      if (current >= challenge.expiresAt) this.challenges.delete(id)
    }
    for (const [token, auth] of this.authorizations) {
      if (auth.consumed || current >= auth.expiresAt) this.authorizations.delete(token)
    }
  }

  private verifyAuthToken(
    token: unknown,
    connectionId: string,
    expectedRevision: string,
    allowedPurposes: readonly ConnectionUnlockPurpose[],
    context?: RepositoryAuthContext,
  ): EditAuthorizationRecord {
    this.pruneAuthState()
    if (typeof token !== 'string' || !token) throw new Error('AUTHORIZATION_INVALID')
    const auth = this.authorizations.get(token)
    if (!auth || auth.consumed || this.now() >= auth.expiresAt) {
      if (auth) this.authorizations.delete(token)
      throw new Error('AUTHORIZATION_INVALID')
    }
    if (auth.connectionId !== connectionId || auth.expectedRevision !== expectedRevision
      || !allowedPurposes.includes(auth.purpose)) {
      throw new Error('AUTHORIZATION_INVALID')
    }
    if (auth.windowId !== undefined && auth.windowId !== context?.windowId) {
      throw new Error('AUTHORIZATION_INVALID')
    }
    return auth
  }

  private invalidateAuthorizationsForConnection(connectionId: string): void {
    for (const [id, challenge] of this.challenges) {
      if (challenge.connectionId === connectionId) this.challenges.delete(id)
    }
    for (const [token, auth] of this.authorizations) {
      if (auth.connectionId === connectionId) this.authorizations.delete(token)
    }
  }

  clearAuthorizationsForWindow(windowId: number): void {
    for (const [id, challenge] of this.challenges) {
      if (challenge.windowId === windowId) this.challenges.delete(id)
    }
    for (const [token, auth] of this.authorizations) {
      if (auth.windowId === windowId) this.authorizations.delete(token)
    }
  }

  requestChallenge(input: unknown, context?: RepositoryAuthContext): ConnectionUnlockChallenge {
    this.assertReady()
    this.pruneAuthState()
    const request = record(input, ['connectionId', 'expectedRevision', 'purpose'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const expectedRevision = text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST')
    const purpose = request.purpose as ConnectionUnlockPurpose
    if (!VALID_PURPOSES.has(purpose)) throw new Error('INVALID_CONNECTION_REQUEST')
    const live = this.records.get(connectionId)
    const tombstone = !live && (purpose === 'restore' || purpose === 'delete')
      ? this.tombstones.find(item => item.connectionId === connectionId && item.finalRevision === expectedRevision)
      : undefined
    const targetRevision = live ? live.revision : tombstone?.finalRevision
    if (!targetRevision || targetRevision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    if (this.challenges.size >= 32) {
      const oldestKey = this.challenges.keys().next().value
      if (oldestKey) this.challenges.delete(oldestKey)
    }
    const challengeId = this.makeId()
    const expiresAt = this.now() + CHALLENGE_TTL_MS
    this.challenges.set(challengeId, {
      challengeId,
      connectionId,
      expectedRevision,
      purpose,
      windowId: context?.windowId,
      nonce: this.makeId(),
      expiresAt,
      failedAttempts: 0,
    })
    return Object.freeze({ challengeId, connectionId, expectedRevision, purpose, expiresAt })
  }

  confirmChallenge(input: unknown, context?: RepositoryAuthContext): ConnectionEditAuthorization {
    this.assertReady()
    const request = record(input, ['challengeId', 'typedDisplayName'])
    const challengeId = text(request.challengeId, 'INVALID_CONNECTION_REQUEST')
    const challenge = this.challenges.get(challengeId)
    if (!challenge) {
      this.pruneAuthState()
      throw new Error('CHALLENGE_UNAVAILABLE')
    }
    if (this.now() >= challenge.expiresAt) {
      this.challenges.delete(challengeId)
      this.pruneAuthState()
      throw new Error('CHALLENGE_EXPIRED')
    }
    this.pruneAuthState()
    if (challenge.windowId !== undefined && challenge.windowId !== context?.windowId) {
      throw new Error('AUTHORIZATION_INVALID')
    }
    const live = this.records.get(challenge.connectionId)
    const tombstone = !live && (challenge.purpose === 'restore' || challenge.purpose === 'delete')
      ? this.tombstones.find(item => item.connectionId === challenge.connectionId && item.finalRevision === challenge.expectedRevision)
      : undefined
    const targetName = live ? live.displayName : tombstone?.displayName
    const targetRevision = live ? live.revision : tombstone?.finalRevision
    if (!targetName || targetRevision !== challenge.expectedRevision) {
      this.challenges.delete(challengeId)
      throw new Error('CONNECTION_REVISION_CONFLICT')
    }
    const typed = typeof request.typedDisplayName === 'string' ? request.typedDisplayName.trim() : ''
    if (!typed || typed !== targetName.trim()) {
      challenge.failedAttempts += 1
      if (challenge.failedAttempts >= MAX_CHALLENGE_ATTEMPTS) this.challenges.delete(challengeId)
      throw new Error('CHALLENGE_DISPLAY_NAME_MISMATCH')
    }
    this.challenges.delete(challengeId)
    const authorizationToken = this.makeId()
    const expiresAt = this.now() + AUTHORIZATION_TTL_MS
    this.authorizations.set(authorizationToken, {
      authorizationToken,
      connectionId: challenge.connectionId,
      expectedRevision: challenge.expectedRevision,
      purpose: challenge.purpose,
      windowId: challenge.windowId,
      expiresAt,
      consumed: false,
    })
    return Object.freeze({
      authorizationToken,
      connectionId: challenge.connectionId,
      expectedRevision: challenge.expectedRevision,
      purpose: challenge.purpose,
      expiresAt,
    })
  }

  cancelChallenge(input: unknown, context?: RepositoryAuthContext): void {
    this.assertReady()
    const request = record(input ?? {}, ['challengeId', 'authorizationToken'])
    if (typeof request.challengeId === 'string') {
      const challenge = this.challenges.get(request.challengeId)
      if (challenge && (challenge.windowId === undefined || context?.windowId === undefined || challenge.windowId === context.windowId)) {
        this.challenges.delete(request.challengeId)
      }
    }
    if (typeof request.authorizationToken === 'string') {
      const auth = this.authorizations.get(request.authorizationToken)
      if (auth && (auth.windowId === undefined || context?.windowId === undefined || auth.windowId === context.windowId)) {
        this.authorizations.delete(request.authorizationToken)
      }
    }
  }

  lockConnection(input: unknown): S3StorageConnection {
    this.assertReady()
    const request = record(input, ['connectionId', 'expectedRevision'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const expectedRevision = text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST')
    const previous = this.records.get(connectionId)
    if (!previous || previous.revision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    this.invalidateAuthorizationsForConnection(connectionId)
    if (previous.configLocked) return previous
    const next = createS3StorageConnection({
      ...previous,
      configLocked: true,
      revision: this.makeId(),
    })
    const connections = new Map(this.records)
    connections.set(connectionId, next)
    const histories = new Map(this.histories)
    this.appendHistory(histories, this.createHistoryEntry(next, 'edit', '手动重新锁定连接配置'))
    this.commit(connections, new Map(this.credentials), next.credentialRef.lifetime === 'persistent', [next], histories, this.tombstones, [connectionId])
    return next
  }

  setLocked(input: unknown): S3StorageConnection {
    this.assertReady()
    const request = record(input, ['connectionId', 'expectedRevision', 'configLocked', 'authorizationToken'])
    if (request.configLocked === true) {
      return this.lockConnection({ connectionId: request.connectionId, expectedRevision: request.expectedRevision })
    }
    throw new Error('UNLOCK_AUTHORIZATION_REQUIRED')
  }

  rotateCredential(input: unknown, context?: RepositoryAuthContext): CredentialSummary {
    this.assertReady()
    const request = record(input, ['id', 'expectedRevision', 'credentials', 'connections'])
    const entity = this.credentials.get(text(request.id, 'INVALID_CREDENTIAL_REQUEST'))
    if (!entity || entity.currentRevision !== request.expectedRevision) throw new Error('CREDENTIAL_REVISION_CONFLICT')
    if (!Array.isArray(request.connections) || request.connections.length > 100) throw new Error('INVALID_CREDENTIAL_REQUEST')
    if (entity.revisions.size >= 100) throw new Error('CREDENTIAL_LIMIT')
    const credentials = credentialsFrom(request.credentials)
    const nextRevision = this.makeId()
    if (entity.revisions.has(nextRevision)) throw new Error('CREDENTIAL_ID_COLLISION')
    const selected = new Set<string>()
    const connections = new Map(this.records)
    const histories = new Map(this.histories)
    const changed: S3StorageConnection[] = []
    const tokensToConsume: EditAuthorizationRecord[] = []
    for (const inputConnection of request.connections) {
      const selection = record(inputConnection, ['id', 'expectedRevision', 'authorizationToken'])
      const id = text(selection.id, 'INVALID_CREDENTIAL_REQUEST')
      const config = connections.get(id)
      if (selected.has(id) || !config || config.revision !== selection.expectedRevision
        || config.credentialRef.id !== entity.id || config.credentialRef.revision !== entity.currentRevision) {
        throw new Error('CONNECTION_REVISION_CONFLICT')
      }
      if (config.configLocked) {
        if (typeof selection.authorizationToken !== 'string' || !selection.authorizationToken) {
          throw new Error('CONNECTION_CONFIG_LOCKED')
        }
        tokensToConsume.push(this.verifyAuthToken(selection.authorizationToken, id, config.revision, ['credential-change', 'edit'], context))
      }
      selected.add(id)
      const next = createS3StorageConnection({
        ...config,
        configLocked: true,
        revision: this.makeId(),
        credentialRef: { ...config.credentialRef, revision: nextRevision },
      })
      connections.set(id, next)
      changed.push(next)
      this.appendHistory(histories, this.createHistoryEntry(next, 'credential-rotate', '轮换凭据修订并重锁配置'))
    }
    const entities = new Map(this.credentials)
    entities.set(entity.id, { ...entity, currentRevision: nextRevision, metadataRevision: this.makeId(),
      revisions: new Map([...entity.revisions, [nextRevision, this.seal(entity.id, nextRevision, credentials, entity.lifetime)]]) })
    this.commit(connections, entities, entity.lifetime === 'persistent', changed, histories, this.tombstones, changed.map(c => c.id))
    for (const auth of tokensToConsume) {
      auth.consumed = true
      this.authorizations.delete(auth.authorizationToken)
    }
    return this.listCredentials().find(value => value.id === entity.id)!
  }

  holdCredential(id: string, revision: string): () => void {
    this.assertReady()
    const entity = this.credentials.get(id)
    if (!entity?.revisions.has(revision)) throw new Error('CREDENTIAL_UNAVAILABLE')
    const key = `${id}\0${revision}`
    this.leases.set(key, (this.leases.get(key) || 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = this.leases.get(key)! - 1
      if (remaining) this.leases.set(key, remaining)
      else this.leases.delete(key)
    }
  }

  credentialRevisionIds(credentialId: unknown): readonly string[] | null {
    this.assertReady()
    if (typeof credentialId !== 'string' || !credentialId.trim()) return null
    const entity = this.credentials.get(credentialId)
    return entity ? Object.freeze([...entity.revisions.keys()]) : null
  }

  deleteCredential(input: unknown, options?: { readonly durableRunReferenced?: boolean }): void {
    this.assertReady()
    const request = record(input, ['id', 'expectedMetadataRevision', 'confirmHistoryRemoval'])
    const entity = this.credentials.get(text(request.id, 'INVALID_CREDENTIAL_REQUEST'))
    if (!entity || entity.metadataRevision !== request.expectedMetadataRevision) throw new Error('CREDENTIAL_REVISION_CONFLICT')
    if ([...this.records.values()].some(config => config.credentialRef.id === entity.id)) throw new Error('CREDENTIAL_IN_USE')
    if ([...this.leases.keys()].some(key => key.startsWith(`${entity.id}\0`))) throw new Error('CREDENTIAL_IN_USE')
    if (entity.lifetime === 'persistent') {
      const referenced = options?.durableRunReferenced !== undefined
        ? options.durableRunReferenced
        : this.hasDurableRunReference(entity.id)
      if (referenced === 'unknown') throw new Error('CREDENTIAL_USAGE_UNVERIFIED')
      if (referenced) throw new Error('CREDENTIAL_IN_USE')
    }
    const secondary = this.countCredentialSecondaryReferences(entity.id)
    const confirmHistoryRemoval = optionalFlag(request.confirmHistoryRemoval, 'INVALID_CREDENTIAL_REQUEST') ?? false
    if ((secondary.historyReferenceCount > 0 || secondary.tombstoneReferenceCount > 0) && !confirmHistoryRemoval) {
      throw new Error('CREDENTIAL_REFERENCED_BY_HISTORY')
    }
    const reason = '原凭据已确认删除，恢复时须重新选择有效凭据'
    const histories = new Map(this.histories)
    for (const [connId, entries] of histories) {
      if (entries.some(entry => entry.snapshot.credentialRef.id === entity.id)) {
        histories.set(connId, Object.freeze(entries.map(entry => (
          entry.snapshot.credentialRef.id === entity.id
            ? Object.freeze({ ...entry, credentialStatus: 'deleted' as const, unrecoverableReason: reason })
            : entry
        ))))
      }
    }
    const tombstones = this.tombstones.map(tomb => {
      const tombMatches = tomb.snapshot.credentialRef.id === entity.id
      const histMatches = tomb.history.some(entry => entry.snapshot.credentialRef.id === entity.id)
      if (!tombMatches && !histMatches) return tomb
      return Object.freeze({
        ...tomb,
        ...(tombMatches ? { credentialStatus: 'deleted' as const, unrecoverableReason: reason } : {}),
        history: Object.freeze(tomb.history.map(entry => (
          entry.snapshot.credentialRef.id === entity.id
            ? Object.freeze({ ...entry, credentialStatus: 'deleted' as const, unrecoverableReason: reason })
            : entry
        ))),
      })
    })
    const entities = new Map(this.credentials)
    entities.delete(entity.id)
    this.commit(new Map(this.records), entities, entity.lifetime === 'persistent', [], histories, tombstones)
  }

  save(input: unknown, context?: RepositoryAuthContext): S3StorageConnection {
    this.assertReady()
    if (Buffer.byteLength(JSON.stringify(input) || '', 'utf8') > 65536) throw new Error('INVALID_CONNECTION_REQUEST')
    const request = record(input, [
      'connectionId', 'expectedRevision', 'displayName', 'group', 'enabled', 'configLocked',
      'dataReadOnly', 'lockStateSource', 'authorizationToken', 'confirmDataWritePromotion',
      'publicConfig', 'scopePolicy', 'defaultLocation', 'lifetime', 'credentials', 'credentialSelection',
    ])
    const usage = lifetime(request.lifetime)
    const creating = request.connectionId === null
    if (!creating && (typeof request.connectionId !== 'string' || !request.connectionId)) throw new Error('INVALID_CONNECTION_REQUEST')
    const previous = creating ? undefined : this.records.get(request.connectionId as string)
    if (creating ? request.expectedRevision !== null : !previous || previous.revision !== request.expectedRevision) {
      throw new Error('CONNECTION_REVISION_CONFLICT')
    }
    optionalFlag(request.configLocked)
    const requestedDataReadOnly = optionalFlag(request.dataReadOnly)
    const confirmPromotion = optionalFlag(request.confirmDataWritePromotion) ?? false
    let nextDataReadOnly: boolean
    const nextConfigLocked = true
    let nextLockStateSource: ConnectionLockStateSource
    let nextReviewFlags: readonly ConnectionReviewFlag[] | undefined
    let authToConsume: EditAuthorizationRecord | null = null

    if (creating) {
      nextDataReadOnly = requestedDataReadOnly ?? false
      const requestedSource = request.lockStateSource
      if (requestedSource !== undefined && requestedSource !== 'default'
        && requestedSource !== 'userConfirmed' && requestedSource !== 'legacyReadonly') {
        throw new Error('INVALID_CONNECTION_REQUEST')
      }
      if (requestedSource === 'legacyReadonly' && !nextDataReadOnly) {
        throw new Error('INVALID_CONNECTION_REQUEST')
      }
      nextLockStateSource = requestedSource ?? (nextDataReadOnly ? 'userConfirmed' : 'default')
    } else {
      const prev = previous!
      const prevDataReadOnly = Boolean(prev.dataReadOnly)
      nextDataReadOnly = requestedDataReadOnly === undefined ? prevDataReadOnly : requestedDataReadOnly
      const promotingWritable = prevDataReadOnly && !nextDataReadOnly
      if (promotingWritable) {
        if (prev.lockStateSource === 'legacyReadonly') throw new Error('LEGACY_READONLY_PROTECTED')
        if (!confirmPromotion) throw new Error('AUTHORIZATION_INVALID')
        if (prev.configLocked && (typeof request.authorizationToken !== 'string' || !request.authorizationToken)) {
          throw new Error('CONNECTION_CONFIG_LOCKED')
        }
        authToConsume = this.verifyAuthToken(request.authorizationToken, prev.id, prev.revision, ['data-permission'], context)
      } else if (prev.configLocked) {
        if (typeof request.authorizationToken !== 'string' || !request.authorizationToken) {
          throw new Error('CONNECTION_CONFIG_LOCKED')
        }
        const allowedPurposes: ConnectionUnlockPurpose[] = nextDataReadOnly !== prevDataReadOnly
          ? ['edit', 'data-permission']
          : ['edit']
        authToConsume = this.verifyAuthToken(request.authorizationToken, prev.id, prev.revision, allowedPurposes, context)
      }
      if (nextDataReadOnly !== prevDataReadOnly) {
        nextLockStateSource = nextDataReadOnly ? 'userConfirmed' : 'default'
        nextReviewFlags = undefined
      } else {
        nextLockStateSource = prev.lockStateSource ?? 'default'
        nextReviewFlags = prev.reviewFlags
      }
    }

    if (creating && this.records.size >= 100) throw new Error('CONNECTION_LIMIT')
    if (request.credentialSelection !== undefined && request.credentials !== undefined) throw new Error('INVALID_CONNECTION_REQUEST')
    const entities = new Map(this.credentials)
    let entity: CredentialEntity
    let credentialRevision: string
    if (request.credentialSelection !== undefined) {
      const selection = record(request.credentialSelection, ['id', 'revision'])
      entity = entities.get(text(selection.id, 'INVALID_CREDENTIAL_REQUEST'))!
      if (!entity || entity.lifetime !== usage || entity.currentRevision !== selection.revision) throw new Error('CREDENTIAL_UNAVAILABLE')
      credentialRevision = entity.currentRevision
    } else if (request.credentials === undefined && previous && previous.credentialRef.lifetime === usage) {
      entity = entities.get(previous.credentialRef.id)!
      credentialRevision = previous.credentialRef.revision
    } else {
      const credentials = request.credentials === undefined && previous ? this.resolve(previous, entities) : credentialsFrom(request.credentials)
      entity = this.createEntity(request.displayName as string, usage, credentials, entities)
      entities.set(entity.id, entity)
      credentialRevision = entity.currentRevision
    }
    const connectionId = creating ? this.makeId() : previous!.id
    if (creating && this.records.has(connectionId)) throw new Error('CONNECTION_ID_COLLISION')
    const revision = this.makeId()
    const scopeRevision = this.makeId()
    const location = request.defaultLocation === null ? null : record(request.defaultLocation, ['container', 'rawPath'])
    const config = createS3StorageConnection({
      schemaVersion: 1,
      provider: 's3',
      id: connectionId,
      displayName: request.displayName,
      group: request.group,
      enabled: request.enabled,
      configLocked: nextConfigLocked,
      dataReadOnly: nextDataReadOnly,
      lockStateSource: nextLockStateSource,
      ...(nextReviewFlags?.length ? { reviewFlags: nextReviewFlags } : {}),
      revision,
      source: { kind: 'managed' },
      publicConfig: request.publicConfig,
      scopePolicy: request.scopePolicy,
      scopeRevision,
      credentialRef: { id: entity.id, revision: credentialRevision, lifetime: usage },
      defaultLocation: location === null ? null : { connectionId, container: location.container, rawPath: location.rawPath, scopeRevision },
    })
    const connections = new Map(this.records)
    connections.set(connectionId, config)
    const histories = new Map(this.histories)
    let action: ConnectionHistoryAction = 'create'
    let summary = '新建连接配置'
    if (previous) {
      if (Boolean(previous.dataReadOnly) !== nextDataReadOnly) {
        action = 'data-permission-change'
        summary = nextDataReadOnly ? '启用数据只读保护（dataReadOnly=true）' : '解除数据只读保护（已确认）'
      } else if (previous.publicConfig.s3Provider !== config.publicConfig.s3Provider) {
        action = 'provider-change'
        summary = `切换 S3 供应商：${config.publicConfig.s3Provider || '默认'}`
      } else if (JSON.stringify(previous.publicConfig.advancedConfig ?? null) !== JSON.stringify(config.publicConfig.advancedConfig ?? null)) {
        action = 'advanced-change'
        summary = '更新 S3 高级参数配置'
      } else {
        action = 'edit'
        summary = '修改连接配置并自动重锁'
      }
    }
    if (usage === 'session') {
      histories.delete(connectionId)
    } else {
      this.appendHistory(histories, this.createHistoryEntry(config, action, summary))
    }
    const groups = new Map(this.groups)
    this.ensureGroupInMap(groups, config.group)
    const persist = usage === 'persistent' || previous?.credentialRef.lifetime === 'persistent'
    this.commit(connections, entities, persist, [config], histories, this.tombstones, previous ? [connectionId] : [], groups)
    if (authToConsume) {
      authToConsume.consumed = true
      this.authorizations.delete(authToConsume.authorizationToken)
    }
    if (previous) this.invalidateAuthorizationsForConnection(connectionId)
    return config
  }

  remove(input: unknown, context?: RepositoryAuthContext): void {
    this.assertReady()
    if (Buffer.byteLength(JSON.stringify(input) || '', 'utf8') > 16384) throw new Error('INVALID_CONNECTION_REQUEST')
    const request = record(input, ['connectionId', 'expectedRevision', 'authorizationToken'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const expectedRevision = text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST')
    const previous = this.records.get(connectionId)
    if (!previous || previous.revision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    let authToConsume: EditAuthorizationRecord | null = null
    if (previous.configLocked) {
      if (typeof request.authorizationToken !== 'string' || !request.authorizationToken) {
        throw new Error('CONNECTION_CONFIG_LOCKED')
      }
      authToConsume = this.verifyAuthToken(request.authorizationToken, connectionId, expectedRevision, ['delete'], context)
    }
    const connections = new Map(this.records)
    connections.delete(connectionId)
    const histories = new Map(this.histories)
    const deleteEntry = this.createHistoryEntry(previous, 'delete', '删除连接并归档至回收站（Tombstone）')
    this.appendHistory(histories, deleteEntry)
    const connHistory = histories.get(connectionId) ?? [deleteEntry]
    const tombstone: ConnectionTombstoneEntry = Object.freeze({
      connectionId: previous.id,
      displayName: previous.displayName,
      group: previous.group,
      deletedAt: deleteEntry.timestamp,
      finalRevision: previous.revision,
      snapshot: deleteEntry.snapshot,
      history: connHistory,
      credentialStatus: 'active',
    })
    histories.delete(connectionId)
    const tombstones = [tombstone, ...this.tombstones.filter(item => item.connectionId !== connectionId)].slice(0, TOMBSTONE_LIMIT)
    this.commit(connections, new Map(this.credentials), previous.credentialRef.lifetime === 'persistent', [], histories, tombstones, [connectionId])
    if (authToConsume) {
      authToConsume.consumed = true
      this.authorizations.delete(authToConsume.authorizationToken)
    }
    this.invalidateAuthorizationsForConnection(connectionId)
  }

  listHistory(input: unknown): readonly ConnectionHistoryEntry[] {
    this.assertReady()
    const request = record(input, ['connectionId'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    return this.histories.get(connectionId) ?? Object.freeze([])
  }

  private resolveRestoreCredentialRef(
    entry: { readonly snapshot: ConnectionHistorySnapshot; readonly credentialStatus?: 'active' | 'deleted' },
    replacement: unknown,
  ): S3StorageConnection['credentialRef'] {
    if (replacement !== undefined) {
      const sel = record(replacement, ['id', 'revision'])
      const id = text(sel.id, 'INVALID_CREDENTIAL_REQUEST')
      const revision = text(sel.revision, 'INVALID_CREDENTIAL_REQUEST')
      const entity = this.credentials.get(id)
      if (!entity || entity.currentRevision !== revision || !entity.revisions.has(revision)) {
        throw new Error('CREDENTIAL_UNAVAILABLE')
      }
      return Object.freeze({ id, revision, lifetime: entity.lifetime })
    }
    const originalRef = entry.snapshot.credentialRef
    if (entry.credentialStatus === 'deleted') throw new Error('CREDENTIAL_RESELECT_REQUIRED')
    const entity = this.credentials.get(originalRef.id)
    if (!entity || entity.lifetime !== originalRef.lifetime || !entity.revisions.has(originalRef.revision)) {
      throw new Error('CREDENTIAL_RESELECT_REQUIRED')
    }
    return originalRef
  }

  restoreFromHistory(input: unknown, context?: RepositoryAuthContext): S3StorageConnection {
    this.assertReady()
    const request = record(input, [
      'connectionId', 'expectedRevision', 'historyId', 'authorizationToken',
      'dataPermissionAuthorizationToken', 'confirmDataWritePromotion', 'replacementCredentialSelection',
    ])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const expectedRevision = text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST')
    const historyId = text(request.historyId, 'INVALID_CONNECTION_REQUEST')
    const previous = this.records.get(connectionId)
    if (!previous || previous.revision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    const authToConsume = this.verifyAuthToken(request.authorizationToken, connectionId, expectedRevision, ['restore'], context)
    const entries = this.histories.get(connectionId) ?? []
    const targetEntry = entries.find(item => item.historyId === historyId)
    if (!targetEntry) throw new Error('INVALID_CONNECTION_REQUEST')
    const credentialRef = this.resolveRestoreCredentialRef(targetEntry, request.replacementCredentialSelection)
    const restored = snapshotToConnection(targetEntry.snapshot, {
      revision: this.makeId(),
      scopeRevision: this.makeId(),
      configLocked: true,
      credentialRef,
    })
    let promoAuthToConsume: EditAuthorizationRecord | null = null
    if (Boolean(previous.dataReadOnly) && !restored.dataReadOnly) {
      if (previous.lockStateSource === 'legacyReadonly') throw new Error('LEGACY_READONLY_PROTECTED')
      const confirmPromo = optionalFlag(request.confirmDataWritePromotion) ?? false
      if (!confirmPromo) throw new Error('AUTHORIZATION_INVALID')
      promoAuthToConsume = this.verifyAuthToken(
        request.dataPermissionAuthorizationToken, connectionId, expectedRevision, ['data-permission'], context,
      )
    }
    const connections = new Map(this.records)
    connections.set(connectionId, restored)
    const histories = new Map(this.histories)
    this.appendHistory(histories, this.createHistoryEntry(restored, 'restore', `从历史版本 ${targetEntry.revision.slice(0, 8)} 恢复并保持配置锁定`))
    const persist = restored.credentialRef.lifetime === 'persistent' || previous.credentialRef.lifetime === 'persistent'
    this.commit(connections, new Map(this.credentials), persist, [restored], histories, this.tombstones, [connectionId])
    authToConsume.consumed = true
    this.authorizations.delete(authToConsume.authorizationToken)
    if (promoAuthToConsume) {
      promoAuthToConsume.consumed = true
      this.authorizations.delete(promoAuthToConsume.authorizationToken)
    }
    this.invalidateAuthorizationsForConnection(connectionId)
    return restored
  }

  listTombstones(): readonly ConnectionTombstoneEntry[] {
    this.assertReady()
    return Object.freeze([...this.tombstones])
  }

  restoreTombstone(input: unknown, context?: RepositoryAuthContext): S3StorageConnection {
    this.assertReady()
    const request = record(input, ['connectionId', 'finalRevision', 'authorizationToken', 'replacementCredentialSelection'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const finalRevision = text(request.finalRevision, 'INVALID_CONNECTION_REQUEST')
    if (this.records.has(connectionId)) throw new Error('CONNECTION_ID_COLLISION')
    if (this.records.size >= 100) throw new Error('CONNECTION_LIMIT')
    const index = this.tombstones.findIndex(item => item.connectionId === connectionId)
    if (index === -1 || this.tombstones[index].finalRevision !== finalRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    const tomb = this.tombstones[index]
    const authToConsume = this.verifyAuthToken(request.authorizationToken, connectionId, finalRevision, ['restore'], context)
    const credentialRef = this.resolveRestoreCredentialRef(tomb, request.replacementCredentialSelection)
    const restored = snapshotToConnection(tomb.snapshot, {
      revision: this.makeId(),
      scopeRevision: this.makeId(),
      configLocked: true,
      credentialRef,
    })
    const connections = new Map(this.records)
    connections.set(connectionId, restored)
    const histories = new Map(this.histories)
    histories.set(connectionId, tomb.history)
    this.appendHistory(histories, this.createHistoryEntry(restored, 'restore', '从已删除回收站恢复连接（保持原连接 ID 与锁定）'))
    const tombstones = this.tombstones.filter(item => item.connectionId !== connectionId)
    const groups = new Map(this.groups)
    this.ensureGroupInMap(groups, restored.group)
    this.commit(connections, new Map(this.credentials), restored.credentialRef.lifetime === 'persistent', [restored], histories, tombstones, [], groups)
    authToConsume.consumed = true
    this.authorizations.delete(authToConsume.authorizationToken)
    return restored
  }

  purgeTombstone(input: unknown, context?: RepositoryAuthContext): void {
    this.assertReady()
    const request = record(input, ['connectionId', 'finalRevision', 'authorizationToken'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const finalRevision = text(request.finalRevision, 'INVALID_CONNECTION_REQUEST')
    const tomb = this.tombstones.find(item => item.connectionId === connectionId)
    if (!tomb || tomb.finalRevision !== finalRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    const authToConsume = this.verifyAuthToken(request.authorizationToken, connectionId, finalRevision, ['delete'], context)
    const tombstones = this.tombstones.filter(item => item.connectionId !== connectionId)
    this.commit(new Map(this.records), new Map(this.credentials), tomb.snapshot.credentialRef.lifetime === 'persistent', [], new Map(this.histories), tombstones)
    authToConsume.consumed = true
    this.authorizations.delete(authToConsume.authorizationToken)
  }

  previewLegacyNameRepair(input: unknown): readonly LegacyNameRepairPreviewItem[] {
    this.assertReady()
    const request = record(input, ['candidates'])
    if (!Array.isArray(request.candidates) || request.candidates.length > 500) throw new Error('INVALID_CONNECTION_REQUEST')
    const normalizedCandidates: { candidate: LegacyNameCandidate; sig: string }[] = []
    for (const raw of request.candidates) {
      const item = record(raw, ['legacyKey', 'candidateDisplayName', 'endpoint', 'useSSL', 'pathStyle', 'bucket', 'pathPrefix', 'accessKeyId', 'readonly'])
      const candidateDisplayName = typeof item.candidateDisplayName === 'string' ? item.candidateDisplayName.trim() : ''
      const endpointRaw = typeof item.endpoint === 'string' ? item.endpoint.trim() : ''
      const accessKeyId = typeof item.accessKeyId === 'string' ? item.accessKeyId : ''
      if (!candidateDisplayName || !endpointRaw || !accessKeyId) continue
      const useSSL = typeof item.useSSL === 'boolean' ? item.useSSL : undefined
      const pathStyle = typeof item.pathStyle === 'boolean' ? item.pathStyle : true
      const sig = `${normalizeEndpointForMatch(endpointRaw, useSSL)}|ps:${pathStyle}|${legacyScopeSignature(item.bucket as string | undefined, item.pathPrefix as string | undefined)}|ak:${accessKeyId}`
      normalizedCandidates.push({
        candidate: {
          legacyKey: typeof item.legacyKey === 'string' ? item.legacyKey : '',
          candidateDisplayName,
          endpoint: endpointRaw,
          useSSL,
          pathStyle,
          bucket: typeof item.bucket === 'string' ? item.bucket : undefined,
          pathPrefix: typeof item.pathPrefix === 'string' ? item.pathPrefix : undefined,
          accessKeyId,
          readonly: typeof item.readonly === 'boolean' ? item.readonly : undefined,
        },
        sig,
      })
    }
    const candidatesBySig = new Map<string, LegacyNameCandidate[]>()
    for (const entry of normalizedCandidates) {
      const list = candidatesBySig.get(entry.sig) ?? []
      list.push(entry.candidate)
      candidatesBySig.set(entry.sig, list)
    }
    const connSigs = new Map<string, S3StorageConnection[]>()
    const sigForConn = new Map<string, string>()
    for (const conn of this.records.values()) {
      let ak = ''
      try {
        ak = this.resolve(conn, this.credentials).accessKeyId
      } catch { continue }
      const pathStyle = conn.publicConfig.pathStyle ?? true
      const sig = `${normalizeEndpointForMatch(conn.publicConfig.endpoint, conn.publicConfig.useSSL)}|ps:${pathStyle}|${normalizeScopeSignature(conn.scopePolicy)}|ak:${ak}`
      sigForConn.set(conn.id, sig)
      const list = connSigs.get(sig) ?? []
      list.push(conn)
      connSigs.set(sig, list)
    }
    this.lastRepairAllowed.clear()
    const results: LegacyNameRepairPreviewItem[] = []
    for (const conn of this.records.values()) {
      const sig = sigForConn.get(conn.id)
      const matches = sig ? (candidatesBySig.get(sig) ?? []) : []
      const sameSigConns = sig ? (connSigs.get(sig) ?? []) : []
      const allowedNames = new Set(matches.map(m => m.candidateDisplayName))
      if (allowedNames.size) this.lastRepairAllowed.set(conn.id, allowedNames)
      const scopeLabel = conn.scopePolicy.kind === 'allAuthorizedBuckets'
        ? '全部授权桶'
        : (conn.scopePolicy.kind === 'bucket' ? conn.scopePolicy.bucket : `${conn.scopePolicy.bucket}/${conn.scopePolicy.prefix}`)
      const base = {
        connectionId: conn.id,
        expectedRevision: conn.revision,
        currentDisplayName: conn.displayName,
        configLocked: conn.configLocked,
        dataReadOnly: Boolean(conn.dataReadOnly),
        endpointLabel: conn.publicConfig.endpoint,
        scopeLabel,
      }
      if (!sig || matches.length === 0) {
        results.push(Object.freeze({
          ...base,
          proposedDisplayName: null,
          status: 'unmatched',
          defaultSelected: false,
          reason: '未找到匹配的旧版端点、作用域与 AK 记录',
        }))
        continue
      }
      const uniqueNames = [...new Set(matches.map(m => m.candidateDisplayName))]
      if (matches.length > 1 || sameSigConns.length > 1 || uniqueNames.length > 1) {
        results.push(Object.freeze({
          ...base,
          proposedDisplayName: uniqueNames[0] ?? null,
          status: 'ambiguous',
          defaultSelected: false,
          reason: '存在多个同端点、作用域与 AK 的候选或目标连接，为防错配默认跳过',
        }))
        continue
      }
      const chosenName = uniqueNames[0]
      if (conn.displayName.trim() === chosenName) {
        results.push(Object.freeze({
          ...base,
          proposedDisplayName: chosenName,
          status: 'alreadyNamed',
          defaultSelected: false,
          reason: '当前连接名称已与旧版名称一致',
        }))
        continue
      }
      if (!isFallbackDisplayName(conn)) {
        results.push(Object.freeze({
          ...base,
          proposedDisplayName: chosenName,
          status: 'userRenamed',
          defaultSelected: false,
          reason: '当前名称非导入回退默认名，保留已有人工命名',
        }))
        continue
      }
      results.push(Object.freeze({
        ...base,
        proposedDisplayName: chosenName,
        status: 'autoSafe',
        defaultSelected: true,
        reason: '一对一精确匹配且当前为默认回退名，可安全回填',
      }))
    }
    return Object.freeze(results)
  }

  commitLegacyNameRepair(input: unknown): CommitNameRepairResult {
    this.assertReady()
    const request = record(input, ['updates'])
    if (!Array.isArray(request.updates) || request.updates.length === 0 || request.updates.length > 100) {
      throw new Error('INVALID_CONNECTION_REQUEST')
    }
    const seenIds = new Set<string>()
    const connections = new Map(this.records)
    const histories = new Map(this.histories)
    const changed: S3StorageConnection[] = []
    let persist = false
    for (const rawUpdate of request.updates) {
      const update = record(rawUpdate, ['connectionId', 'expectedRevision', 'newDisplayName'])
      const connectionId = text(update.connectionId, 'INVALID_CONNECTION_REQUEST')
      const expectedRevision = text(update.expectedRevision, 'INVALID_CONNECTION_REQUEST')
      const newDisplayName = text(update.newDisplayName, 'INVALID_CONNECTION_REQUEST').trim()
      if (!newDisplayName || seenIds.has(connectionId)) throw new Error('INVALID_CONNECTION_REQUEST')
      const allowedNames = this.lastRepairAllowed.get(connectionId)
      if (!allowedNames || !allowedNames.has(newDisplayName)) throw new Error('AUTHORIZATION_INVALID')
      seenIds.add(connectionId)
      const previous = connections.get(connectionId)
      if (!previous || previous.revision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
      const updated = createS3StorageConnection({
        ...previous,
        displayName: newDisplayName,
        revision: this.makeId(),
      })
      connections.set(connectionId, updated)
      changed.push(updated)
      if (updated.credentialRef.lifetime === 'persistent') persist = true
      this.appendHistory(histories, this.createHistoryEntry(updated, 'import-name-repair', `受控命名回填：${previous.displayName} → ${newDisplayName}`))
    }
    this.commit(connections, new Map(this.credentials), persist, changed, histories, this.tombstones, changed.map(c => c.id))
    for (const id of seenIds) this.lastRepairAllowed.delete(id)
    return Object.freeze({ updatedConnections: Object.freeze(changed), updatedCount: changed.length })
  }

  /** Resolves one saved connection and its credentials strictly inside main-process memory for read-only probes. */
  resolveForProbe(input: unknown): { config: S3StorageConnection; credentials: ConnectionCredentials } {
    this.assertReady()
    if (Buffer.byteLength(JSON.stringify(input) || '', 'utf8') > 4096) throw new Error('INVALID_CONNECTION_REQUEST')
    const request = record(input, ['connectionId', 'expectedRevision'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const existing = this.records.get(connectionId)
    if (!existing) throw new Error('CONNECTION_UNAVAILABLE')
    if (request.expectedRevision !== undefined && text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST') !== existing.revision) {
      throw new Error('CONNECTION_REVISION_CONFLICT')
    }
    const credentials = this.resolve(existing, this.credentials)
    return { config: existing, credentials }
  }

  /** Acknowledges legacyLockReview while preserving configLocked=true, dataReadOnly, and sealed secrets. */
  clearReviewFlag(input: unknown): S3StorageConnection {
    this.assertReady()
    if (Buffer.byteLength(JSON.stringify(input) || '', 'utf8') > 4096) throw new Error('INVALID_CONNECTION_REQUEST')
    const request = record(input, ['connectionId', 'expectedRevision', 'flag'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const expectedRevision = text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST')
    const flag = text(request.flag, 'INVALID_CONNECTION_REQUEST')
    if (flag !== 'legacyLockReview') throw new Error('INVALID_CONNECTION_REQUEST')
    const previous = this.records.get(connectionId)
    if (!previous || previous.revision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    if (!previous.reviewFlags?.includes('legacyLockReview')) return previous
    const nextFlags = previous.reviewFlags.filter(item => item !== 'legacyLockReview')
    const { reviewFlags: _removedFlags, ...baseConfig } = previous
    const nextConfig = createS3StorageConnection({
      ...baseConfig,
      configLocked: true,
      dataReadOnly: Boolean(previous.dataReadOnly),
      revision: this.makeId(),
      ...(nextFlags.length ? { reviewFlags: nextFlags } : {}),
    })
    const connections = new Map(this.records)
    connections.set(connectionId, nextConfig)
    const histories = new Map(this.histories)
    if (nextConfig.credentialRef.lifetime === 'persistent') {
      this.appendHistory(histories, this.createHistoryEntry(
        nextConfig,
        'edit',
        '确认保留当前数据只读策略并清除 legacyLockReview 迁移复核提醒',
      ))
    }
    this.commit(
      connections,
      new Map(this.credentials),
      nextConfig.credentialRef.lifetime === 'persistent',
      [nextConfig],
      histories,
      this.tombstones,
      [connectionId],
    )
    this.invalidateAuthorizationsForConnection(connectionId)
    return nextConfig
  }

  /** Resolves saved or form S3 credentials purely in main memory for bounded ListBuckets autocomplete. */
  resolveForBucketList(input: unknown): {
    readonly publicConfig: S3StorageConnection['publicConfig']
    readonly credentials: ConnectionCredentials
    readonly source: 'saved' | 'credential' | 'inline'
    readonly connectionId: string | null
    readonly connectionRevision: string | null
  } {
    this.assertReady()
    if (Buffer.byteLength(JSON.stringify(input) || '', 'utf8') > 32768) throw new Error('INVALID_CONNECTION_REQUEST')
    const request = record(input, ['connectionId', 'expectedRevision', 'publicConfig', 'credentialSelection', 'credentials'])
    if (request.connectionId !== undefined) {
      const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
      const existing = this.records.get(connectionId)
      if (!existing) throw new Error('CONNECTION_UNAVAILABLE')
      if (request.expectedRevision !== undefined && text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST') !== existing.revision) {
        throw new Error('CONNECTION_REVISION_CONFLICT')
      }
      return {
        publicConfig: existing.publicConfig,
        credentials: this.resolve(existing, this.credentials),
        source: 'saved',
        connectionId: existing.id,
        connectionRevision: existing.revision,
      }
    }
    const validated = createS3StorageConnection({
      schemaVersion: 1,
      provider: 's3',
      id: 'bucket-probe',
      displayName: 'bucket-probe',
      group: DEFAULT_GROUP_NAME,
      enabled: true,
      configLocked: true,
      dataReadOnly: true,
      revision: 'probe-rev',
      source: { kind: 'managed' },
      publicConfig: request.publicConfig,
      scopePolicy: { kind: 'allAuthorizedBuckets' },
      scopeRevision: 'probe-srev',
      credentialRef: { id: 'probe-cred', revision: 'probe-crev', lifetime: 'session' },
      defaultLocation: null,
    })
    if (request.credentialSelection !== undefined) {
      const sel = record(request.credentialSelection, ['id', 'revision'])
      const id = text(sel.id, 'INVALID_CREDENTIAL_REQUEST')
      const rev = text(sel.revision, 'INVALID_CREDENTIAL_REQUEST')
      const entity = this.credentials.get(id)
      const secret = entity?.revisions.get(rev)
      if (!entity || !secret) throw new Error('CREDENTIAL_UNAVAILABLE')
      return {
        publicConfig: validated.publicConfig,
        credentials: secret.credentials,
        source: 'credential',
        connectionId: null,
        connectionRevision: null,
      }
    }
    const credentials = credentialsFrom(request.credentials)
    return {
      publicConfig: validated.publicConfig,
      credentials,
      source: 'inline',
      connectionId: null,
      connectionRevision: null,
    }
  }

  listGroups(): readonly ConnectionGroupEntry[] {
    this.assertReady()
    const merged = new Map(this.groups)
    this.ensureGroupInMap(merged, DEFAULT_GROUP_NAME)
    for (const conn of this.records.values()) {
      this.ensureGroupInMap(merged, conn.group)
    }
    return Object.freeze([...merged.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)))
  }

  upsertGroup(input: unknown): { readonly groups: readonly ConnectionGroupEntry[]; readonly updatedConnections: readonly S3StorageConnection[] } {
    this.assertReady()
    const request = record(input, ['name', 'previousName', 'colorId', 'order'])
    const name = this.normalizeGroupName(request.name)
    const previousName = request.previousName !== undefined ? this.normalizeGroupName(request.previousName) : undefined
    let colorId: ConnectionGroupColorId | undefined
    if (request.colorId !== undefined) {
      if (typeof request.colorId !== 'string' || !VALID_GROUP_COLORS.has(request.colorId)) throw new Error('INVALID_CONNECTION_REQUEST')
      colorId = request.colorId as ConnectionGroupColorId
    }
    let explicitOrder: number | undefined
    if (request.order !== undefined) {
      if (typeof request.order !== 'number' || !Number.isSafeInteger(request.order) || request.order < 0 || request.order > 1000) {
        throw new Error('INVALID_CONNECTION_REQUEST')
      }
      explicitOrder = request.order
    }
    const groups = new Map(this.groups)
    this.ensureGroupInMap(groups, DEFAULT_GROUP_NAME)
    const connections = new Map(this.records)
    const histories = new Map(this.histories)
    const changed: S3StorageConnection[] = []
    const revoked: string[] = []

    if (previousName && previousName !== name) {
      if (previousName === DEFAULT_GROUP_NAME) throw new Error('INVALID_CONNECTION_REQUEST')
      const prevEntry = groups.get(previousName)
      if (!groups.has(name) && groups.size >= GROUP_LIMIT) throw new Error('CONNECTION_LIMIT')
      const nextColor = colorId ?? prevEntry?.colorId ?? this.nextColorForGroup(name, groups)
      const nextOrder = explicitOrder ?? prevEntry?.order ?? Math.max(0, ...[...groups.values()].map(g => g.order)) + 1
      groups.delete(previousName)
      groups.set(name, Object.freeze({ name, colorId: nextColor, order: nextOrder }))
      for (const conn of this.records.values()) {
        if (this.normalizeGroupName(conn.group) === previousName) {
          const updated = createS3StorageConnection({
            ...conn,
            group: name,
            revision: this.makeId(),
          })
          connections.set(conn.id, updated)
          changed.push(updated)
          revoked.push(conn.id)
          if (updated.credentialRef.lifetime === 'persistent') {
            this.appendHistory(histories, this.createHistoryEntry(updated, 'edit', `重命名连接分组：${previousName} → ${name}`))
          }
        }
      }
    } else {
      const existing = groups.get(name)
      if (!existing && groups.size >= GROUP_LIMIT) throw new Error('CONNECTION_LIMIT')
      const nextColor = colorId ?? existing?.colorId ?? this.nextColorForGroup(name, groups)
      const nextOrder = explicitOrder ?? existing?.order ?? (name === DEFAULT_GROUP_NAME ? 0 : Math.max(0, ...[...groups.values()].map(g => g.order)) + 1)
      groups.set(name, Object.freeze({ name, colorId: nextColor, order: nextOrder }))
    }

    this.commit(connections, new Map(this.credentials), true, changed, histories, this.tombstones, revoked, groups)
    return Object.freeze({
      groups: this.listGroups(),
      updatedConnections: Object.freeze(changed),
    })
  }

  deleteGroup(input: unknown): { readonly groups: readonly ConnectionGroupEntry[]; readonly updatedConnections: readonly S3StorageConnection[] } {
    this.assertReady()
    const request = record(input, ['name', 'reassignTo'])
    const name = this.normalizeGroupName(request.name)
    if (name === DEFAULT_GROUP_NAME) throw new Error('INVALID_CONNECTION_REQUEST')
    const reassignTo = request.reassignTo !== undefined ? this.normalizeGroupName(request.reassignTo) : DEFAULT_GROUP_NAME
    if (reassignTo === name) throw new Error('INVALID_CONNECTION_REQUEST')
    const groups = new Map(this.groups)
    this.ensureGroupInMap(groups, DEFAULT_GROUP_NAME)
    this.ensureGroupInMap(groups, reassignTo)
    groups.delete(name)
    const connections = new Map(this.records)
    const histories = new Map(this.histories)
    const changed: S3StorageConnection[] = []
    const revoked: string[] = []
    for (const conn of this.records.values()) {
      if (this.normalizeGroupName(conn.group) === name) {
        const updated = createS3StorageConnection({
          ...conn,
          group: reassignTo,
          revision: this.makeId(),
        })
        connections.set(conn.id, updated)
        changed.push(updated)
        revoked.push(conn.id)
        if (updated.credentialRef.lifetime === 'persistent') {
          this.appendHistory(histories, this.createHistoryEntry(updated, 'edit', `删除分组「${name}」并移至「${reassignTo}」`))
        }
      }
    }
    this.commit(connections, new Map(this.credentials), true, changed, histories, this.tombstones, revoked, groups)
    return Object.freeze({
      groups: this.listGroups(),
      updatedConnections: Object.freeze(changed),
    })
  }

  setGroup(input: unknown): { readonly connection: S3StorageConnection; readonly groups: readonly ConnectionGroupEntry[] } {
    this.assertReady()
    if (Buffer.byteLength(JSON.stringify(input) || '', 'utf8') > 4096) throw new Error('INVALID_CONNECTION_REQUEST')
    const request = record(input, ['connectionId', 'expectedRevision', 'group', 'colorId'])
    const connectionId = text(request.connectionId, 'INVALID_CONNECTION_REQUEST')
    const expectedRevision = text(request.expectedRevision, 'INVALID_CONNECTION_REQUEST')
    const previous = this.records.get(connectionId)
    if (!previous || previous.revision !== expectedRevision) throw new Error('CONNECTION_REVISION_CONFLICT')
    const nextGroup = this.normalizeGroupName(request.group)
    let explicitColor: ConnectionGroupColorId | undefined
    if (request.colorId !== undefined) {
      if (typeof request.colorId !== 'string' || !VALID_GROUP_COLORS.has(request.colorId)) throw new Error('INVALID_CONNECTION_REQUEST')
      explicitColor = request.colorId as ConnectionGroupColorId
    }
    const groups = new Map(this.groups)
    this.ensureGroupInMap(groups, nextGroup, explicitColor)
    const prevGroup = this.normalizeGroupName(previous.group)
    if (prevGroup === nextGroup && !explicitColor) {
      return Object.freeze({ connection: previous, groups: this.listGroups() })
    }
    if (prevGroup === nextGroup && explicitColor) {
      this.commit(new Map(this.records), new Map(this.credentials), true, [], new Map(this.histories), this.tombstones, [], groups)
      return Object.freeze({ connection: previous, groups: this.listGroups() })
    }
    const nextConfig = createS3StorageConnection({
      ...previous,
      group: nextGroup,
      configLocked: previous.configLocked,
      revision: this.makeId(),
    })
    const connections = new Map(this.records)
    connections.set(connectionId, nextConfig)
    const histories = new Map(this.histories)
    if (nextConfig.credentialRef.lifetime === 'persistent') {
      this.appendHistory(histories, this.createHistoryEntry(
        nextConfig,
        'edit',
        `调整连接分组：${prevGroup} → ${nextGroup}`,
      ))
    }
    this.commit(
      connections,
      new Map(this.credentials),
      nextConfig.credentialRef.lifetime === 'persistent',
      [nextConfig],
      histories,
      this.tombstones,
      [connectionId],
      groups,
    )
    this.invalidateAuthorizationsForConnection(connectionId)
    return Object.freeze({ connection: nextConfig, groups: this.listGroups() })
  }

  assertReady(): void {
    if (!this.initialized) throw new Error('CONNECTION_STORE_UNAVAILABLE')
  }
}
