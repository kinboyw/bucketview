import { createHash } from 'node:crypto'
import path from 'node:path'

export type CopySpecErrorCode =
  | 'INVALID_REQUEST'
  | 'UNEXPECTED_FIELD'
  | 'UNSUPPORTED_OPERATION'
  | 'UNSUPPORTED_POLICY'
  | 'NODE_MISMATCH'
  | 'CAPABILITY_UNAVAILABLE'
  | 'CONNECTION_UNAVAILABLE'
  | 'CONNECTION_CHANGED'
  | 'SCOPE_DENIED'
  | 'INVALID_PATH'
  | 'OVERLAPPING_LOCATIONS'

export class CopySpecError extends Error {
  constructor(readonly code: CopySpecErrorCode) {
    super(code)
    this.name = 'CopySpecError'
  }
}

export interface S3ScopeGrant {
  readonly bucket: string
  readonly prefix: string
  readonly read: boolean
  readonly write: boolean
}

export interface S3ConnectionSnapshot {
  readonly id: string
  readonly revision: string
  readonly credentialRevision: string
  readonly storageIdentity: string
  readonly grants: readonly S3ScopeGrant[]
}

export interface SessionLocalGrantSpec {
  readonly root: string
  readonly access: 'read' | 'write'
  readonly allowedItems?: readonly CopySelectionItem[]
}

export interface CopyValidationContext {
  readonly node: {
    readonly id: string
    readonly mode: 'local' | 'bareRc' | 'managed'
    readonly platform: 'win32' | 'posix'
    readonly ready: boolean
    readonly engineVersion: string
    readonly capabilityRevision: string
    readonly supportedBackends: readonly string[]
    readonly localRoots: readonly string[]
    readonly sessionGrants?: readonly SessionLocalGrantSpec[]
  }
  readonly connections: readonly S3ConnectionSnapshot[]
}

export type CopyLocation = Readonly<{
  type: 's3'
  connectionId: string
  connectionRevision: string
  credentialRevision: string
  storageIdentity: string
  bucket: string
  prefix: string
}> | Readonly<{
  type: 'local'
  nodeId: string
  path: string
}>

export type CopySelectionItem = Readonly<{
  name: string
  kind: 'file' | 'directory'
}>

export type CopySelection = Readonly<{ kind: 'directory' }> | Readonly<{
  kind: 'file'
  sourceName: string
  destinationName: string
}> | Readonly<{
  kind: 'items'
  items: readonly CopySelectionItem[]
}>

export type TransferOperation = 'copy' | 'move' | 'sync'

export type TransferConflictPolicy = 'overwrite' | 'skipExisting' | 'updateNewer'

export interface TransferExecutionOptions {
  readonly transfers: number
  readonly bwlimitKbps: number | null
  readonly conflictPolicy: TransferConflictPolicy
  readonly includePatterns?: readonly string[]
  readonly excludePatterns?: readonly string[]
}

export const DEFAULT_TRANSFER_OPTIONS: TransferExecutionOptions = Object.freeze({
  transfers: 4,
  bwlimitKbps: null,
  conflictPolicy: 'overwrite',
})

export interface CopyExecutionSpec {
  readonly schemaVersion: 1 | 2
  readonly operation: TransferOperation
  readonly nodeId: string
  readonly nodeMode: CopyValidationContext['node']['mode']
  readonly platform: CopyValidationContext['node']['platform']
  readonly engineVersion: string
  readonly capabilityRevision: string
  readonly source: CopyLocation
  readonly destination: CopyLocation
  readonly selection: CopySelection
  readonly verification: 'default' | 'checksum' | 'readback'
  readonly routePolicy: 'autoOnSelectedNode'
  readonly options?: TransferExecutionOptions
}

function fail(code: CopySpecErrorCode): never {
  throw new CopySpecError(code)
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_REQUEST')
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) fail('INVALID_REQUEST')
  return value as Record<string, unknown>
}

function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string' || !allowed.includes(key))) {
    fail('UNEXPECTED_FIELD')
  }
}

function text(value: unknown, maximum = 256, empty = false): string {
  if (typeof value !== 'string' || (!empty && value.length === 0) || value.includes('\0') ||
      Buffer.byteLength(value, 'utf8') > maximum) fail('INVALID_REQUEST')
  return value
}

function safeRelativeName(name: string, platform: 'win32' | 'posix'): void {
  const implementation = platform === 'win32' ? path.win32 : path.posix
  const segments = name.split(platform === 'win32' ? /[\\/]/ : /\//)
  if (implementation.isAbsolute(name) || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    fail('INVALID_PATH')
  }
  if (platform === 'win32' && segments.some((segment) =>
    /[<>:"|?*\x00-\x1f]/.test(segment) || /[. ]$/.test(segment) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(segment))) fail('INVALID_PATH')
}

function s3Name(name: string): void {
  if (name.split('/').some((segment) => segment === '.' || segment === '..')) fail('INVALID_PATH')
}

function inside(root: string, candidate: string, platform: 'win32' | 'posix'): boolean {
  const implementation = platform === 'win32' ? path.win32 : path.posix
  const relative = implementation.relative(root, candidate)
  return !implementation.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${implementation.sep}`)
}

function location(value: unknown, context: CopyValidationContext, access: 'read' | 'write' | 'readWrite'): CopyLocation {
  const input = record(value)
  if (input.type === 's3') {
    fields(input, ['type', 'connectionId', 'connectionRevision', 'bucket', 'prefix'])
    if (!context.node.supportedBackends.includes('s3')) fail('CAPABILITY_UNAVAILABLE')
    const connectionId = text(input.connectionId)
    const connectionRevision = text(input.connectionRevision)
    const connection = context.connections.find((candidate) => candidate.id === connectionId)
    if (!connection) fail('CONNECTION_UNAVAILABLE')
    if (connection.revision !== connectionRevision) fail('CONNECTION_CHANGED')
    const bucket = text(input.bucket)
    const prefix = text(input.prefix, 1024, true)
    if (/[\\/]/.test(bucket) || (prefix && (!prefix.endsWith('/') || prefix.startsWith('/')))) fail('INVALID_PATH')
    s3Name(prefix)
    if (!connection.grants.some((grant) => {
      const granted = access === 'readWrite' ? (grant.read && grant.write) : grant[access]
      return (grant.bucket === '' || grant.bucket === bucket) && granted && prefix.startsWith(grant.prefix)
    })) {
      fail('SCOPE_DENIED')
    }
    return Object.freeze({
      type: 's3', connectionId, connectionRevision, credentialRevision: connection.credentialRevision,
      storageIdentity: connection.storageIdentity, bucket, prefix
    })
  }
  if (input.type === 'local') {
    fields(input, ['type', 'nodeId', 'path'])
    if (!context.node.supportedBackends.includes('local')) fail('CAPABILITY_UNAVAILABLE')
    const nodeId = text(input.nodeId)
    if (nodeId !== context.node.id) fail('NODE_MISMATCH')
    const rawPath = text(input.path, 4096)
    const platform = context.node.platform
    const implementation = platform === 'win32' ? path.win32 : path.posix
    if (!implementation.isAbsolute(rawPath) || rawPath.startsWith('\\\\') || rawPath.startsWith('//') ||
        rawPath.split(platform === 'win32' ? /[\\/]/ : /\//).includes('..')) fail('INVALID_PATH')
    if (platform === 'win32') {
      if (!/^[a-z]:[\\/]/i.test(rawPath)) fail('INVALID_PATH')
      const relativePart = rawPath.slice(implementation.parse(rawPath).root.length)
      if (relativePart) safeRelativeName(relativePart, platform)
    }
    const normalized = implementation.normalize(rawPath)
    const inPersistedRoot = context.node.localRoots.some((root) => implementation.isAbsolute(root) && inside(root, normalized, platform))
    if (!inPersistedRoot) {
      const expectedGrantAccess = access === 'read' ? 'read' : 'write'
      const grants = context.node.sessionGrants ?? []
      const matching = grants.find((grant) =>
        grant.access === expectedGrantAccess &&
        implementation.isAbsolute(grant.root) &&
        inside(grant.root, normalized, platform)
      )
      if (!matching) fail('SCOPE_DENIED')
    }
    return Object.freeze({ type: 'local', nodeId, path: normalized })
  }
  return fail('CAPABILITY_UNAVAILABLE')
}

function selection(value: unknown, source: CopyLocation, destination: CopyLocation, platform: 'win32' | 'posix'): CopySelection {
  const input = record(value)
  if (input.kind === 'directory') {
    fields(input, ['kind'])
    return Object.freeze({ kind: 'directory' })
  }
  if (input.kind === 'file') {
    fields(input, ['kind', 'sourceName', 'destinationName'])
    const sourceName = text(input.sourceName, 1024)
    const destinationName = text(input.destinationName, 1024)
    for (const [endpoint, name] of [[source, sourceName], [destination, destinationName]] as const) {
      if (endpoint.type === 'local') safeRelativeName(name, platform)
      else {
        s3Name(name)
        if (name.startsWith('/') || Buffer.byteLength(endpoint.prefix + name, 'utf8') > 1024) fail('INVALID_PATH')
      }
    }
    return Object.freeze({ kind: 'file', sourceName, destinationName })
  }
  if (input.kind === 'items') {
    fields(input, ['kind', 'items'])
    if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 1000) fail('INVALID_REQUEST')
    const seen = new Set<string>()
    const parsed: CopySelectionItem[] = []
    for (const raw of input.items) {
      const entry = record(raw)
      fields(entry, ['name', 'kind'])
      if (entry.kind !== 'file' && entry.kind !== 'directory') fail('INVALID_REQUEST')
      const name = text(entry.name, 1024)
      if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') fail('INVALID_PATH')
      if (seen.has(name)) fail('INVALID_REQUEST')
      seen.add(name)
      for (const endpoint of [source, destination] as const) {
        if (endpoint.type === 'local') safeRelativeName(name, platform)
        else {
          const suffix = entry.kind === 'directory' ? '/' : ''
          if (Buffer.byteLength(endpoint.prefix + name + suffix, 'utf8') > 1024) fail('INVALID_PATH')
        }
      }
      parsed.push(Object.freeze({ name, kind: entry.kind }))
    }
    return Object.freeze({ kind: 'items', items: Object.freeze(parsed) })
  }
  return fail('INVALID_REQUEST')
}

function overlap(source: CopyLocation, destination: CopyLocation, chosen: CopySelection, operation: TransferOperation): void {
  if (source.type === 'local' && destination.type === 'local') fail('UNSUPPORTED_OPERATION')
  if (source.type === 's3' && destination.type === 's3' &&
      source.storageIdentity === destination.storageIdentity && source.bucket === destination.bucket) {
    if (chosen.kind === 'directory') {
      if (destination.prefix.startsWith(source.prefix) ||
          (operation !== 'copy' && source.prefix.startsWith(destination.prefix))) {
        fail('OVERLAPPING_LOCATIONS')
      }
      return
    }
    if (chosen.kind === 'file') {
      const sourcePath = source.prefix + chosen.sourceName
      const destinationPath = destination.prefix + chosen.destinationName
      if (sourcePath === destinationPath) fail('OVERLAPPING_LOCATIONS')
      return
    }
    for (const item of chosen.items) {
      const suffix = item.kind === 'directory' ? '/' : ''
      const sourcePath = source.prefix + item.name + suffix
      const destinationPath = destination.prefix + item.name + suffix
      if (item.kind === 'file') {
        if (sourcePath === destinationPath) fail('OVERLAPPING_LOCATIONS')
      } else if (destinationPath.startsWith(sourcePath) || sourcePath.startsWith(destinationPath) ||
          destination.prefix.startsWith(sourcePath)) {
        fail('OVERLAPPING_LOCATIONS')
      }
    }
  }
}

function assertSessionLocalSelectionScope(source: CopyLocation, context: CopyValidationContext, chosen: CopySelection): void {
  if (source.type !== 'local') return
  const platform = context.node.platform
  const implementation = platform === 'win32' ? path.win32 : path.posix
  const inPersisted = context.node.localRoots.some((root) => implementation.isAbsolute(root) && inside(root, source.path, platform))
  if (inPersisted) return
  const grant = (context.node.sessionGrants ?? []).find((candidate) =>
    candidate.access === 'read' &&
    implementation.isAbsolute(candidate.root) &&
    inside(candidate.root, source.path, platform)
  )
  if (!grant) fail('SCOPE_DENIED')
  if (!grant.allowedItems) return
  if (implementation.relative(grant.root, source.path) !== '') fail('SCOPE_DENIED')
  const allowed = new Map(grant.allowedItems.map((item) => [item.name, item.kind]))
  if (chosen.kind === 'directory') fail('SCOPE_DENIED')
  if (chosen.kind === 'file') {
    if (allowed.get(chosen.sourceName) !== 'file') fail('SCOPE_DENIED')
    return
  }
  for (const item of chosen.items) {
    if (allowed.get(item.name) !== item.kind) fail('SCOPE_DENIED')
  }
}

function parseFilterPatternList(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 32) fail('INVALID_REQUEST')
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') fail('INVALID_REQUEST')
    const trimmed = item.trim()
    if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed) || Buffer.byteLength(trimmed, 'utf8') > 128) {
      fail('INVALID_REQUEST')
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out.length ? Object.freeze(out) : undefined
}

function parseTransferOptions(value: unknown): TransferExecutionOptions {
  if (value === undefined) return DEFAULT_TRANSFER_OPTIONS
  const raw = record(value)
  fields(raw, ['transfers', 'bwlimitKbps', 'conflictPolicy', 'includePatterns', 'excludePatterns'])
  const transfers = raw.transfers === undefined ? DEFAULT_TRANSFER_OPTIONS.transfers : raw.transfers
  if (typeof transfers !== 'number' || !Number.isSafeInteger(transfers) || transfers < 1 || transfers > 16) {
    fail('INVALID_REQUEST')
  }
  const bwlimitKbps = raw.bwlimitKbps === undefined ? DEFAULT_TRANSFER_OPTIONS.bwlimitKbps : raw.bwlimitKbps
  if (bwlimitKbps !== null &&
      (typeof bwlimitKbps !== 'number' || !Number.isSafeInteger(bwlimitKbps) || bwlimitKbps < 64 || bwlimitKbps > 1048576)) {
    fail('INVALID_REQUEST')
  }
  const conflictPolicy = raw.conflictPolicy === undefined ? DEFAULT_TRANSFER_OPTIONS.conflictPolicy : raw.conflictPolicy
  if (conflictPolicy !== 'overwrite' && conflictPolicy !== 'skipExisting' && conflictPolicy !== 'updateNewer') {
    fail('UNSUPPORTED_POLICY')
  }
  const includePatterns = parseFilterPatternList(raw.includePatterns)
  const excludePatterns = parseFilterPatternList(raw.excludePatterns)
  return Object.freeze({
    transfers,
    bwlimitKbps,
    conflictPolicy,
    ...(includePatterns ? { includePatterns } : {}),
    ...(excludePatterns ? { excludePatterns } : {}),
  })
}

export function createCopyExecutionSpec(request: unknown, context: CopyValidationContext): Readonly<{
  spec: CopyExecutionSpec
  digest: string
}> {
  const input = record(request)
  fields(input, ['operation', 'nodeId', 'source', 'destination', 'selection', 'verification', 'routePolicy', 'options'])
  const operation = input.operation
  if (operation !== 'copy' && operation !== 'move' && operation !== 'sync') fail('UNSUPPORTED_OPERATION')
  if (text(input.nodeId) !== context.node.id) fail('NODE_MISMATCH')
  if (!context.node.ready || !context.node.engineVersion || !context.node.capabilityRevision) fail('CAPABILITY_UNAVAILABLE')
  const verification = input.verification === undefined ? 'default' : input.verification
  if (verification !== 'default' && verification !== 'checksum' && verification !== 'readback') fail('UNSUPPORTED_POLICY')
  if (input.routePolicy !== undefined && input.routePolicy !== 'autoOnSelectedNode') fail('UNSUPPORTED_POLICY')
  const options = parseTransferOptions(input.options)
  const source = location(input.source, context, operation === 'move' ? 'readWrite' : 'read')
  const destination = location(input.destination, context, 'write')
  const chosen = selection(input.selection, source, destination, context.node.platform)
  if (operation === 'sync' && chosen.kind !== 'directory') fail('UNSUPPORTED_OPERATION')
  assertSessionLocalSelectionScope(source, context, chosen)
  overlap(source, destination, chosen, operation)
  const spec: CopyExecutionSpec = Object.freeze({
    schemaVersion: 2, operation, nodeId: context.node.id, nodeMode: context.node.mode,
    platform: context.node.platform, engineVersion: context.node.engineVersion,
    capabilityRevision: context.node.capabilityRevision, source, destination, selection: chosen,
    verification, routePolicy: 'autoOnSelectedNode', options,
  })
  const digest = createHash('sha256').update(JSON.stringify(spec), 'utf8').digest('hex')
  return Object.freeze({ spec, digest })
}
