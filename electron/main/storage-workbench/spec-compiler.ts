import type {
  CopyExecutionSpec,
  CopyLocation,
  TransferExecutionOptions,
} from '../../common/storage-workbench/copy-spec'

export interface S3AdvancedEndpointOptions {
  readonly chunkSize?: string
  readonly uploadCutoff?: string
  readonly copyCutoff?: string
  readonly uploadConcurrency?: number
  readonly listChunk?: number
  readonly acl?: string
  readonly storageClass?: string
  readonly serverSideEncryption?: string
  readonly disableChecksum?: boolean
  readonly requesterPays?: boolean
  readonly noCheckBucket?: boolean
}

const DEFAULT_OPTIONS: TransferExecutionOptions = Object.freeze({
  transfers: 4,
  bwlimitKbps: null,
  conflictPolicy: 'overwrite',
})

export interface ResolvedCredential {
  readonly accessKeyId: string
  readonly accessKeySecret: string
}

export interface S3EndpointConfig {
  readonly endpoint: string
  readonly region: string
  readonly pathStyle: boolean
  readonly s3Provider?: string
  readonly advancedConfig?: S3AdvancedEndpointOptions
}

export interface CompileInput {
  readonly spec: CopyExecutionSpec
  readonly endpoints: ReadonlyMap<string, S3EndpointConfig>
  readonly secrets: ReadonlyMap<string, ResolvedCredential>
}

export interface CompiledFs {
  readonly type: string
  readonly _root: string
  readonly [key: string]: string
}

export interface CompiledFilter {
  readonly IncludeRule?: readonly string[]
  readonly ExcludeRule?: readonly string[]
  readonly FilterRule?: readonly string[]
}

export interface CompiledCopy {
  readonly method: 'sync/copy' | 'sync/move' | 'sync/sync' | 'operations/copyfile' | 'operations/movefile'
  readonly payload: Readonly<Record<string, unknown>>
  readonly srcFs: CompiledFs
  readonly dstFs: CompiledFs
  readonly _async: boolean
  readonly _config: Readonly<Record<string, unknown>>
  readonly _filter?: CompiledFilter
}

export function escapeRcloneFilterLiteral(value: string): string {
  return value.replace(/[\\*?[\]{}]/g, ch => '\\' + ch)
}

export class CompileError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'CompileError'
  }
}

const fail = (code: string): never => { throw new CompileError(code) }

function fsFor(location: CopyLocation, role: 'source' | 'destination', input: CompileInput): CompiledFs {
  if (location.type === 's3') {
    const endpoint = input.endpoints.get(location.connectionId) ?? fail(role === 'source' ? 'SOURCE_ENDPOINT_MISSING' : 'DESTINATION_ENDPOINT_MISSING')
    const secret = input.secrets.get(location.credentialRevision) ?? fail(role === 'source' ? 'SOURCE_CREDENTIAL_MISSING' : 'DESTINATION_CREDENTIAL_MISSING')
    if (!/^https?:\/\/[^\s?#'\\]+$/i.test(endpoint.endpoint)) fail('ENDPOINT_INVALID')
    if (!endpoint.region.trim() || endpoint.region.includes('\0')) fail('REGION_INVALID')
    if (!secret.accessKeyId || !secret.accessKeySecret) fail('CREDENTIAL_INVALID')
    const adv = endpoint.advancedConfig
    return Object.freeze({
      type: 's3', provider: endpoint.s3Provider || 'Other', env_auth: 'false',
      access_key_id: secret.accessKeyId, secret_access_key: secret.accessKeySecret,
      endpoint: endpoint.endpoint, region: endpoint.region,
      force_path_style: endpoint.pathStyle ? 'true' : 'false',
      ...(adv?.chunkSize ? { chunk_size: adv.chunkSize } : {}),
      ...(adv?.uploadCutoff ? { upload_cutoff: adv.uploadCutoff } : {}),
      ...(adv?.copyCutoff ? { copy_cutoff: adv.copyCutoff } : {}),
      ...(adv?.uploadConcurrency !== undefined ? { upload_concurrency: String(adv.uploadConcurrency) } : {}),
      ...(adv?.listChunk !== undefined ? { list_chunk: String(adv.listChunk) } : {}),
      ...(adv?.acl ? { acl: adv.acl } : {}),
      ...(adv?.storageClass ? { storage_class: adv.storageClass } : {}),
      ...(adv?.serverSideEncryption ? { server_side_encryption: adv.serverSideEncryption } : {}),
      ...(adv?.disableChecksum !== undefined ? { disable_checksum: adv.disableChecksum ? 'true' : 'false' } : {}),
      ...(adv?.requesterPays !== undefined ? { requester_pays: adv.requesterPays ? 'true' : 'false' } : {}),
      ...(adv?.noCheckBucket !== undefined ? { no_check_bucket: adv.noCheckBucket ? 'true' : 'false' } : {}),
      _root: `${location.bucket}/${location.prefix}`,
    })
  }
  if (!/^[A-Za-z]:[\\/]/.test(location.path) && !location.path.startsWith('/')) fail('LOCAL_PATH_INVALID')
  return Object.freeze({ type: 'local', _root: location.path })
}

function buildRcConfig(spec: CopyExecutionSpec): Readonly<Record<string, unknown>> {
  const opts = spec.options ?? DEFAULT_OPTIONS
  // Enforce atomic temp suffix (.partial) and bounded R2 stream/request retries on every transfer run.
  const config: Record<string, unknown> = {
    Transfers: opts.transfers,
    Inplace: false,
    PartialSuffix: '.partial',
    Retries: 3,
    LowLevelRetries: 5,
  }
  // Emit BwLimit for compiled spec traceability; rcd live throttling is applied dynamically via core/bwlimit in RcdService.
  if (opts.bwlimitKbps !== null) config.BwLimit = `${opts.bwlimitKbps}k`
  if (opts.conflictPolicy === 'skipExisting') config.IgnoreExisting = true
  else if (opts.conflictPolicy === 'updateNewer') config.UpdateOlder = true
  if (spec.verification === 'checksum') config.CheckSum = true
  return Object.freeze(config)
}

export function compileCopy(input: CompileInput): CompiledCopy {
  const { spec } = input
  if (spec.operation !== 'copy' && spec.operation !== 'move' && spec.operation !== 'sync') fail('UNSUPPORTED_OPERATION')
  if (spec.operation === 'sync' && spec.selection.kind !== 'directory') fail('UNSUPPORTED_OPERATION')
  const source = fsFor(spec.source, 'source', input)
  const destination = fsFor(spec.destination, 'destination', input)
  const _config = buildRcConfig(spec)
  if (spec.selection.kind === 'file') {
    const method = spec.operation === 'move' ? 'operations/movefile' : 'operations/copyfile'
    const payload = Object.freeze({
      srcFs: source,
      srcRemote: spec.selection.sourceName,
      dstFs: destination,
      dstRemote: spec.selection.destinationName,
      _config,
      _async: true,
    })
    return Object.freeze({ method, payload, srcFs: source, dstFs: destination, _config, _async: true })
  }
  const syncMethod = spec.operation === 'move' ? 'sync/move' : spec.operation === 'sync' ? 'sync/sync' : 'sync/copy'
  const userIncludes = spec.options?.includePatterns ?? []
  const userExcludes = spec.options?.excludePatterns ?? []
  if (spec.selection.kind === 'items') {
    const itemRules = Object.freeze(spec.selection.items.map(item =>
      item.kind === 'directory'
        ? `/${escapeRcloneFilterLiteral(item.name)}/**`
        : `/${escapeRcloneFilterLiteral(item.name)}`
    ))
    let _filter: CompiledFilter
    if (!userExcludes.length && !userIncludes.length) {
      _filter = Object.freeze({ IncludeRule: itemRules })
    } else {
      const combined: string[] = []
      for (const pat of userExcludes) combined.push(`- ${pat}`)
      if (userIncludes.length) {
        for (const item of spec.selection.items) {
          const escaped = escapeRcloneFilterLiteral(item.name)
          if (item.kind === 'file') {
            combined.push(`+ /${escaped}`)
          } else {
            for (const inc of userIncludes) {
              const cleanInc = inc.replace(/^\/+/, '')
              combined.push(`+ /${escaped}/${cleanInc}`)
              combined.push(`+ /${escaped}/**/${cleanInc}`)
            }
          }
        }
      } else {
        for (const itemRule of itemRules) combined.push(`+ ${itemRule}`)
      }
      combined.push('- **')
      _filter = Object.freeze({ FilterRule: Object.freeze(combined) })
    }
    const payload = Object.freeze({ srcFs: source, dstFs: destination, _filter, _config, _async: true })
    return Object.freeze({ method: syncMethod, payload, srcFs: source, dstFs: destination, _config, _async: true, _filter })
  }
  if (userExcludes.length || userIncludes.length) {
    let _filter: CompiledFilter
    if (userExcludes.length && !userIncludes.length) {
      _filter = Object.freeze({ ExcludeRule: Object.freeze([...userExcludes]) })
    } else if (userIncludes.length && !userExcludes.length) {
      _filter = Object.freeze({ IncludeRule: Object.freeze([...userIncludes]) })
    } else {
      const combined = [
        ...userExcludes.map(p => `- ${p}`),
        ...userIncludes.map(p => `+ ${p}`),
        '- **',
      ]
      _filter = Object.freeze({ FilterRule: Object.freeze(combined) })
    }
    const payload = Object.freeze({ srcFs: source, dstFs: destination, _filter, _config, _async: true })
    return Object.freeze({ method: syncMethod, payload, srcFs: source, dstFs: destination, _config, _async: true, _filter })
  }
  const payload = Object.freeze({ srcFs: source, dstFs: destination, _config, _async: true })
  return Object.freeze({ method: syncMethod, payload, srcFs: source, dstFs: destination, _config, _async: true })
}

export function redactForLog(value: unknown): string {
  const sensitive = new Set(['access_key_id', 'secret_access_key', 'session_token'])
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      output[key] = sensitive.has(key) ? '<redacted>' : walk(child)
    }
    return output
  }
  return JSON.stringify(walk(value)) ?? ''
}

export function verificationFlags(spec: CopyExecutionSpec): readonly string[] {
  if (spec.verification === 'checksum') return Object.freeze(['--checksum'])
  return Object.freeze([])
}
