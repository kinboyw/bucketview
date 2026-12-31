import { createHash, randomUUID } from 'node:crypto'
import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { isS3LocationAllowed, type S3StorageConnection } from '../../../src/common/storage-connection'
import type {
  S3CreateDirectoryResponse,
  S3DeleteFailureView,
  S3DeletePreviewItemView,
  S3DeletePreviewResponse,
  S3ExecuteDeleteResponse,
  S3HeadObjectResponse,
  S3PutTextObjectResponse,
  S3RenameObjectResponse,
  S3SignDisposition,
  S3SignReadUrlResponse,
} from '../../common/storage-workbench/s3-ops-ipc'

export const DELETE_PREVIEW_TTL_MS = 15 * 60 * 1000
export const DELETE_PREVIEW_ITEM_LIMIT = 500
export const DELETE_MAX_KEYS_LIMIT = 10_000
export const SIGN_READ_MIN_EXPIRES_SECONDS = 60
export const SIGN_READ_MAX_EXPIRES_SECONDS = 7 * 24 * 3600
export const SIGN_READ_EXPIRES_SECONDS = 3600
export const PUT_TEXT_MAX_BYTES = 2 * 1024 * 1024

export interface TrustedS3Connection {
  readonly config: S3StorageConnection
  readonly accessKeyId: string
  readonly accessKeySecret: string
}

export interface S3ObjectListItem {
  readonly key: string
  readonly size: number
}

export interface S3ObjectListPage {
  readonly items: readonly S3ObjectListItem[]
  readonly nextCursor: string | null
}

export interface S3BatchDeleteOutcome {
  readonly deletedKeys: readonly string[]
  readonly errors: readonly { readonly key: string; readonly code: string }[]
}

export interface S3ObjectHeadMetadata {
  readonly size: number
  readonly lastModified: string
  readonly contentType: string
  readonly cacheControl?: string
  readonly eTag: string
  readonly storageClass: string
  readonly metadata: Readonly<Record<string, string>>
}

export interface S3ReplaceMetadataOptions {
  readonly contentType?: string
  readonly cacheControl?: string
  readonly metadata: Readonly<Record<string, string>>
  readonly ifMatchETag?: string
}

export interface S3PutTextOptions {
  readonly contentType: string
  readonly cacheControl?: string
  readonly metadata?: Readonly<Record<string, string>>
  readonly ifMatchETag?: string
}

export interface S3ObjectClient {
  putEmptyObject(bucket: string, key: string): Promise<void>
  listObjects(bucket: string, prefix: string, cursor: string | null): Promise<S3ObjectListPage>
  objectExists?(bucket: string, key: string): Promise<boolean>
  headObject?(bucket: string, key: string): Promise<S3ObjectHeadMetadata | null>
  copyObject?(bucket: string, sourceKey: string, targetKey: string): Promise<void>
  replaceObjectMetadata?(bucket: string, key: string, options: S3ReplaceMetadataOptions): Promise<void>
  putTextObject?(bucket: string, key: string, body: Buffer, options: S3PutTextOptions): Promise<{ eTag: string }>
  deleteObjects(bucket: string, keys: readonly string[]): Promise<S3BatchDeleteOutcome>
  getSignedReadUrl(
    bucket: string,
    key: string,
    contentType: string | undefined,
    expiresInSeconds: number,
    options?: { readonly contentDisposition?: string },
  ): Promise<string>
  destroy(): void
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
}

function inferContentType(key: string): string | undefined {
  const dot = key.lastIndexOf('.')
  if (dot < 0) return undefined
  const ext = key.slice(dot + 1).toLowerCase()
  return MIME_BY_EXT[ext]
}

function isAliyunOssConnection(config: S3StorageConnection): boolean {
  if (config.publicConfig.s3Provider === 'Alibaba') return true
  const rawEndpoint = config.publicConfig.endpoint.trim()
  if (!rawEndpoint) return false
  try {
    const parsed = new URL(rawEndpoint.includes('://') ? rawEndpoint : `https://${rawEndpoint}`)
    const host = parsed.hostname.toLowerCase()
    return host === 'aliyuncs.com' || host.endsWith('.aliyuncs.com')
  } catch {
    return rawEndpoint.toLowerCase().includes('.aliyuncs.com')
  }
}

function isS3NotFoundError(error: unknown): boolean {
  const status = error as { $metadata?: { httpStatusCode?: number }; name?: string; Code?: string } | null
  return status?.$metadata?.httpStatusCode === 404 || status?.name === 'NotFound' || status?.Code === 'NotFound' || status?.Code === 'NoSuchKey'
}

function isS3PreconditionFailedError(error: unknown): boolean {
  const status = error as { $metadata?: { httpStatusCode?: number }; name?: string; Code?: string } | null
  return (
    status?.$metadata?.httpStatusCode === 412 ||
    status?.name === 'PreconditionFailed' ||
    status?.Code === 'PreconditionFailed'
  )
}

function isS3IfMatchUnsupportedError(error: unknown): boolean {
  const status = error as { $metadata?: { httpStatusCode?: number }; name?: string; Code?: string } | null
  const code = String(status?.Code || status?.name || '')
  return status?.$metadata?.httpStatusCode === 501 || /NotImplemented|UnsupportedHeader/i.test(code)
}

function encodeS3CopySource(bucket: string, key: string): string {
  const encodedKey = key.split('/').map(segment => encodeURIComponent(segment)).join('/')
  return `${encodeURIComponent(bucket)}/${encodedKey}`
}

function buildAttachmentDisposition(key: string): string {
  const base = (key.split('/').pop() || 'download').replace(/[\r\n"]/g, '_')
  const asciiFallback = base.replace(/[^\x20-\x7e]/g, '_') || 'download'
  const rfc5987 = encodeURIComponent(base).replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987}`
}

function sanitizeMetadata(raw: Record<string, string> | undefined): Readonly<Record<string, string>> {
  const clean: Record<string, string> = {}
  if (!raw) return Object.freeze(clean)
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 32) break
    if (typeof k !== 'string' || typeof v !== 'string') continue
    clean[k.slice(0, 128)] = v.replace(/[\x00-\x1f]/g, ' ').slice(0, 1024)
    count += 1
  }
  return Object.freeze(clean)
}

export function createAwsS3ObjectClient(config: S3StorageConnection, accessKeyId: string, accessKeySecret: string): S3ObjectClient {
  const endpoint = new URL(
    config.publicConfig.endpoint.includes('://')
      ? config.publicConfig.endpoint
      : `${config.publicConfig.useSSL === false ? 'http' : 'https'}://${config.publicConfig.endpoint}`
  )
  const client = new S3Client({
    endpoint: endpoint.href,
    region: config.publicConfig.region || 'us-east-1',
    forcePathStyle: config.publicConfig.pathStyle ?? true,
    credentials: { accessKeyId, secretAccessKey: accessKeySecret },
  })
  // MinIO requires Content-Md5 on POST ?delete even when SDK defaults to CRC32 checksums.
  client.middlewareStack.add(
    next => async args => {
      const request = args.request as {
        method?: string
        query?: Record<string, unknown>
        body?: unknown
        headers?: Record<string, string>
      } | undefined
      if (
        request?.method === 'POST' &&
        request.query &&
        'delete' in request.query &&
        typeof request.body === 'string' &&
        !request.headers?.['content-md5']
      ) {
        request.headers = request.headers || {}
        request.headers['content-md5'] = createHash('md5').update(request.body, 'utf8').digest('base64')
      }
      return next(args)
    },
    { step: 'build', name: 's3OpsDeleteContentMd5' }
  )
  const adv = config.publicConfig.advancedConfig
  const requesterPays = adv?.requesterPays ? { RequestPayer: 'requester' as const } : {}
  return {
    async putEmptyObject(bucket: string, key: string): Promise<void> {
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: Buffer.from(''),
        ...(adv?.acl ? { ACL: adv.acl as never } : {}),
        ...(adv?.storageClass ? { StorageClass: adv.storageClass as never } : {}),
        ...(adv?.serverSideEncryption ? { ServerSideEncryption: adv.serverSideEncryption } : {}),
        ...requesterPays,
      }))
    },
    async objectExists(bucket: string, key: string): Promise<boolean> {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key, ...requesterPays }))
        return true
      } catch (error) {
        if (isS3NotFoundError(error)) return false
        throw error
      }
    },
    async headObject(bucket: string, key: string): Promise<S3ObjectHeadMetadata | null> {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key, ...requesterPays }))
        return {
          size: typeof res.ContentLength === 'number' && Number.isFinite(res.ContentLength) && res.ContentLength >= 0 ? res.ContentLength : 0,
          lastModified: res.LastModified instanceof Date ? res.LastModified.toISOString() : '',
          contentType: typeof res.ContentType === 'string' ? res.ContentType : '',
          cacheControl: typeof res.CacheControl === 'string' ? res.CacheControl : '',
          eTag: typeof res.ETag === 'string' ? res.ETag.replace(/^"+|"+$/g, '') : '',
          storageClass: typeof res.StorageClass === 'string' ? res.StorageClass : 'STANDARD',
          metadata: sanitizeMetadata(res.Metadata),
        }
      } catch (error) {
        if (isS3NotFoundError(error)) return null
        throw error
      }
    },
    async copyObject(bucket: string, sourceKey: string, targetKey: string): Promise<void> {
      await client.send(new CopyObjectCommand({
        Bucket: bucket,
        Key: targetKey,
        CopySource: encodeS3CopySource(bucket, sourceKey),
        MetadataDirective: 'COPY',
        ...(adv?.acl ? { ACL: adv.acl as never } : {}),
        ...(adv?.storageClass ? { StorageClass: adv.storageClass as never } : {}),
        ...(adv?.serverSideEncryption ? { ServerSideEncryption: adv.serverSideEncryption } : {}),
        ...requesterPays,
      }))
    },
    async replaceObjectMetadata(bucket: string, key: string, options: S3ReplaceMetadataOptions): Promise<void> {
      try {
        await client.send(new CopyObjectCommand({
          Bucket: bucket,
          Key: key,
          CopySource: encodeS3CopySource(bucket, key),
          MetadataDirective: 'REPLACE',
          ...(options.contentType ? { ContentType: options.contentType } : {}),
          ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
          Metadata: { ...options.metadata },
          ...(options.ifMatchETag ? { CopySourceIfMatch: `"${options.ifMatchETag.replace(/^"+|"+$/g, '')}"` } : {}),
          ...(adv?.acl ? { ACL: adv.acl as never } : {}),
          ...(adv?.storageClass ? { StorageClass: adv.storageClass as never } : {}),
          ...(adv?.serverSideEncryption ? { ServerSideEncryption: adv.serverSideEncryption } : {}),
          ...requesterPays,
        }))
      } catch (error) {
        if (isS3PreconditionFailedError(error)) throw new S3OpsError('ETAG_CONFLICT')
        throw error
      }
    },
    async putTextObject(bucket: string, key: string, body: Buffer, options: S3PutTextOptions): Promise<{ eTag: string }> {
      const baseInput = {
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
        ...(options.metadata && Object.keys(options.metadata).length ? { Metadata: { ...options.metadata } } : {}),
        ...(adv?.acl ? { ACL: adv.acl as never } : {}),
        ...(adv?.storageClass ? { StorageClass: adv.storageClass as never } : {}),
        ...(adv?.serverSideEncryption ? { ServerSideEncryption: adv.serverSideEncryption } : {}),
        ...requesterPays,
      }
      try {
        const res = await client.send(new PutObjectCommand({
          ...baseInput,
          ...(options.ifMatchETag ? { IfMatch: `"${options.ifMatchETag.replace(/^"+|"+$/g, '')}"` } : {}),
        }))
        return { eTag: typeof res.ETag === 'string' ? res.ETag.replace(/^"+|"+$/g, '') : '' }
      } catch (error) {
        if (isS3PreconditionFailedError(error)) throw new S3OpsError('ETAG_CONFLICT')
        if (options.ifMatchETag && isS3IfMatchUnsupportedError(error)) {
          const fallbackRes = await client.send(new PutObjectCommand(baseInput))
          return { eTag: typeof fallbackRes.ETag === 'string' ? fallbackRes.ETag.replace(/^"+|"+$/g, '') : '' }
        }
        throw error
      }
    },
    async listObjects(bucket: string, prefix: string, cursor: string | null): Promise<S3ObjectListPage> {
      const response = await client.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        MaxKeys: adv?.listChunk ?? 1000,
        ContinuationToken: cursor || undefined,
        ...requesterPays,
      }))
      if (response.IsTruncated && !response.NextContinuationToken) throw new Error('S3_LIST_INCOMPLETE')
      if (response.NextContinuationToken && response.NextContinuationToken === cursor) throw new Error('S3_LIST_INCOMPLETE')
      const items: S3ObjectListItem[] = []
      for (const entry of response.Contents || []) {
        if (!entry.Key) continue
        items.push({
          key: entry.Key,
          size: typeof entry.Size === 'number' && Number.isFinite(entry.Size) && entry.Size >= 0 ? entry.Size : 0,
        })
      }
      return { items, nextCursor: response.NextContinuationToken || null }
    },
    async deleteObjects(bucket: string, keys: readonly string[]): Promise<S3BatchDeleteOutcome> {
      const response = await client.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: keys.map(Key => ({ Key })),
          Quiet: false,
        },
        ...requesterPays,
      }))
      const deletedKeys = (response.Deleted || [])
        .map(item => item.Key)
        .filter((key): key is string => typeof key === 'string' && key.length > 0)
      const errors = (response.Errors || [])
        .filter(item => typeof item.Key === 'string' && item.Key.length > 0)
        .map(item => ({ key: item.Key as string, code: String(item.Code || 'DELETE_ERROR') }))
      return { deletedKeys, errors }
    },
    async getSignedReadUrl(
      bucket: string,
      key: string,
      contentType: string | undefined,
      expiresInSeconds: number,
      options?: { readonly contentDisposition?: string },
    ): Promise<string> {
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(contentType ? { ResponseContentType: contentType } : {}),
        ...(options?.contentDisposition ? { ResponseContentDisposition: options.contentDisposition } : {}),
      })
      return getSignedUrl(client, command, { expiresIn: expiresInSeconds })
    },
    destroy: () => client.destroy(),
  }
}

export class S3OpsError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'S3OpsError'
  }
}

function fail(code: string): never {
  throw new S3OpsError(code)
}

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('INVALID_REQUEST')
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return fail('INVALID_REQUEST')
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !allowed.includes(key))) {
    return fail('INVALID_REQUEST')
  }
  return value as Record<string, unknown>
}

function text(value: unknown, maxBytes = 256, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.length) || value.includes('\0') ||
      /[\x00-\x1f]/.test(value) || Buffer.byteLength(value, 'utf8') > maxBytes) {
    return fail('INVALID_REQUEST')
  }
  return value
}

function validateS3Prefix(prefix: string): void {
  if (!prefix) return
  if (prefix.startsWith('/') || !prefix.endsWith('/') || prefix.includes('\\')) fail('INVALID_PATH')
  if (prefix.split('/').some(seg => seg === '.' || seg === '..')) fail('INVALID_PATH')
}

function validateEntryName(name: string): void {
  if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') fail('INVALID_PATH')
}

function validateS3Key(key: string): void {
  if (!key || key.startsWith('/') || key.endsWith('/') || key.includes('\\')) fail('INVALID_PATH')
  if (key.split('/').some(seg => !seg || seg === '.' || seg === '..')) fail('INVALID_PATH')
}

interface PendingDelete {
  readonly deletePreviewId: string
  readonly connectionId: string
  readonly connectionRevision: string
  readonly bucket: string
  readonly keys: readonly string[]
  readonly expiresAt: number
}

export class S3ObjectOperationService {
  readonly #previews = new Map<string, PendingDelete>()
  readonly #consumedRequests = new Set<string>()

  constructor(
    private readonly resolveConnection: (connectionId: string) => TrustedS3Connection | null,
    private readonly createClient: (config: S3StorageConnection, accessKeyId: string, accessKeySecret: string) => S3ObjectClient = createAwsS3ObjectClient,
    private readonly makeId: () => string = randomUUID,
    private readonly now: () => number = Date.now,
  ) {}

  #requireTrusted(connectionId: string, expectedRevision: string, write: boolean): TrustedS3Connection {
    const trusted = this.resolveConnection(connectionId)
    if (!trusted || !trusted.config.enabled) return fail('CONNECTION_UNAVAILABLE')
    if (trusted.config.revision !== expectedRevision) return fail('CONNECTION_CHANGED')
    if (write && trusted.config.dataReadOnly) return fail('CONNECTION_DATA_READ_ONLY')
    return trusted
  }

  #assertLocationScope(config: S3StorageConnection, bucket: string, rawPath: string): void {
    if (!bucket || /[/\\]/.test(bucket)) fail('INVALID_PATH')
    if (!isS3LocationAllowed(config, {
      connectionId: config.id,
      container: bucket,
      rawPath,
      scopeRevision: config.scopeRevision,
    })) {
      fail('SCOPE_DENIED')
    }
  }

  #pruneExpired(): void {
    const current = this.now()
    for (const [id, entry] of this.#previews) {
      if (current >= entry.expiresAt) this.#previews.delete(id)
    }
  }

  invalidateConnection(connectionId: string): void {
    for (const [id, entry] of this.#previews) {
      if (entry.connectionId === connectionId) this.#previews.delete(id)
    }
  }

  async createDirectory(input: unknown): Promise<S3CreateDirectoryResponse> {
    const req = record(input, ['connectionId', 'expectedRevision', 'bucket', 'parentPrefix', 'folderName'])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const parentPrefix = text(req.parentPrefix, 1024, true)
    const folderName = text(req.folderName, 256)
    validateS3Prefix(parentPrefix)
    validateEntryName(folderName)
    const prefix = `${parentPrefix}${folderName}/`
    const markerKey = `${prefix}__XLDIR__`
    if (Buffer.byteLength(markerKey, 'utf8') > 1024) fail('INVALID_PATH')
    const trusted = this.#requireTrusted(connectionId, expectedRevision, true)
    this.#assertLocationScope(trusted.config, bucket, prefix)
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      await client.putEmptyObject(bucket, markerKey)
      return Object.freeze({ key: markerKey, prefix })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('S3_WRITE_FAILED')
    } finally {
      client.destroy()
    }
  }

  async previewDelete(input: unknown): Promise<S3DeletePreviewResponse> {
    this.#pruneExpired()
    const req = record(input, ['connectionId', 'expectedRevision', 'bucket', 'parentPrefix', 'targets'])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const parentPrefix = text(req.parentPrefix, 1024, true)
    validateS3Prefix(parentPrefix)
    if (!Array.isArray(req.targets) || req.targets.length === 0 || req.targets.length > 1000) fail('INVALID_REQUEST')
    const seen = new Set<string>()
    const parsedTargets: { name: string; kind: 'file' | 'directory' }[] = []
    for (const rawTarget of req.targets) {
      const target = record(rawTarget, ['name', 'kind'])
      if (target.kind !== 'file' && target.kind !== 'directory') fail('INVALID_REQUEST')
      const name = text(target.name, 1024)
      validateEntryName(name)
      const dedupKey = `${target.kind}\0${name}`
      if (seen.has(dedupKey)) fail('INVALID_REQUEST')
      seen.add(dedupKey)
      const targetPath = `${parentPrefix}${name}${target.kind === 'directory' ? '/' : ''}`
      if (Buffer.byteLength(targetPath, 'utf8') > 1024) fail('INVALID_PATH')
      parsedTargets.push({ name, kind: target.kind })
    }

    const trusted = this.#requireTrusted(connectionId, expectedRevision, true)
    for (const target of parsedTargets) {
      const targetPath = `${parentPrefix}${target.name}${target.kind === 'directory' ? '/' : ''}`
      this.#assertLocationScope(trusted.config, bucket, targetPath)
    }

    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    const allKeys: string[] = []
    const keySet = new Set<string>()
    const previewItems: S3DeletePreviewItemView[] = []
    let totalBytes = 0

    try {
      for (const target of parsedTargets) {
        if (target.kind === 'file') {
          const exactKey = `${parentPrefix}${target.name}`
          if (!keySet.has(exactKey)) {
            keySet.add(exactKey)
            allKeys.push(exactKey)
            let size = 0
            const listed = await client.listObjects(bucket, exactKey, null)
            const matched = listed.items.find(item => item.key === exactKey)
            if (matched) size = matched.size
            totalBytes += size
            if (previewItems.length < DELETE_PREVIEW_ITEM_LIMIT) {
              previewItems.push(Object.freeze({ key: exactKey, size }))
            }
            if (allKeys.length > DELETE_MAX_KEYS_LIMIT) fail('DELETE_TOO_MANY_ITEMS')
          }
          continue
        }

        const dirPrefix = `${parentPrefix}${target.name}/`
        let cursor: string | null = null
        do {
          const page = await client.listObjects(bucket, dirPrefix, cursor)
          for (const item of page.items) {
            if (!item.key.startsWith(dirPrefix)) fail('S3_LIST_INCOMPLETE')
            if (keySet.has(item.key)) continue
            keySet.add(item.key)
            allKeys.push(item.key)
            if (allKeys.length > DELETE_MAX_KEYS_LIMIT) fail('DELETE_TOO_MANY_ITEMS')
            totalBytes += item.size
            if (previewItems.length < DELETE_PREVIEW_ITEM_LIMIT) {
              previewItems.push(Object.freeze({ key: item.key, size: item.size }))
            }
          }
          cursor = page.nextCursor
        } while (cursor !== null)

        // MinIO hides __XLDIR__ directory markers from un-delimited ListObjectsV2 results;
        // probe the directory marker via HeadObject when absent from Contents so empty folders still delete cleanly.
        const markerKey = `${dirPrefix}__XLDIR__`
        if (!keySet.has(markerKey) && client.objectExists && await client.objectExists(bucket, markerKey)) {
          keySet.add(markerKey)
          allKeys.push(markerKey)
          if (allKeys.length > DELETE_MAX_KEYS_LIMIT) fail('DELETE_TOO_MANY_ITEMS')
          if (previewItems.length < DELETE_PREVIEW_ITEM_LIMIT) {
            previewItems.push(Object.freeze({ key: markerKey, size: 0 }))
          }
        }
      }

      const deletePreviewId = this.makeId()
      const expiresAt = this.now() + DELETE_PREVIEW_TTL_MS
      this.#previews.set(deletePreviewId, Object.freeze({
        deletePreviewId,
        connectionId,
        connectionRevision: trusted.config.revision,
        bucket,
        keys: Object.freeze([...allKeys]),
        expiresAt,
      }))

      return Object.freeze({
        deletePreviewId,
        bucket,
        totalCount: allKeys.length,
        totalBytes,
        items: Object.freeze(previewItems),
        truncated: allKeys.length > DELETE_PREVIEW_ITEM_LIMIT,
        expiresAt,
      })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('DELETE_PREVIEW_FAILED')
    } finally {
      client.destroy()
    }
  }

  async executeDelete(input: unknown): Promise<S3ExecuteDeleteResponse> {
    const req = record(input, ['deletePreviewId', 'requestId'])
    const deletePreviewId = text(req.deletePreviewId)
    const requestId = text(req.requestId)
    if (this.#consumedRequests.has(requestId)) fail('REQUEST_CONFLICT')
    const pending = this.#previews.get(deletePreviewId)
    if (!pending) {
      this.#pruneExpired()
      return fail('PREVIEW_UNAVAILABLE')
    }
    this.#previews.delete(deletePreviewId)
    this.#pruneExpired()
    if (this.now() >= pending.expiresAt) return fail('PREVIEW_EXPIRED')

    this.#consumedRequests.add(requestId)
    if (this.#consumedRequests.size > 2000) {
      const oldest = this.#consumedRequests.values().next().value
      if (oldest) this.#consumedRequests.delete(oldest)
    }

    const trusted = this.#requireTrusted(pending.connectionId, pending.connectionRevision, true)
    for (const key of pending.keys) {
      this.#assertLocationScope(trusted.config, pending.bucket, key)
    }

    if (!pending.keys.length) {
      return Object.freeze({
        status: 'succeeded',
        totalCount: 0,
        deletedCount: 0,
        failedCount: 0,
        failures: Object.freeze([]),
        truncatedFailures: false,
      })
    }

    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    let deletedCount = 0
    const failures: S3DeleteFailureView[] = []

    try {
      for (let i = 0; i < pending.keys.length; i += 1000) {
        const batch = pending.keys.slice(i, i + 1000)
        try {
          const outcome = await client.deleteObjects(pending.bucket, batch)
          const deletedSet = new Set(outcome.deletedKeys)
          const errorMap = new Map(outcome.errors.map(item => [item.key, item.code]))
          for (const key of batch) {
            // MinIO reports deleted `<prefix>/__XLDIR__` markers back as `<prefix>//`.
            const minioNormalizedMarker = key.endsWith('/__XLDIR__')
              ? `${key.slice(0, -'__XLDIR__'.length)}/`
              : null
            const keyDeleted = deletedSet.has(key) || (minioNormalizedMarker !== null && deletedSet.has(minioNormalizedMarker))
            const keyError = errorMap.get(key) || (minioNormalizedMarker ? errorMap.get(minioNormalizedMarker) : undefined)
            if (keyDeleted && !keyError) {
              deletedCount += 1
            } else if (!keyError && client.objectExists) {
              const stillExists = await client.objectExists(pending.bucket, key).catch(() => true)
              if (!stillExists) {
                deletedCount += 1
              } else {
                failures.push(Object.freeze({ key, code: 'DELETE_UNCONFIRMED' }))
              }
            } else {
              failures.push(Object.freeze({ key, code: keyError || 'DELETE_UNCONFIRMED' }))
            }
          }
        } catch {
          for (const key of batch) {
            failures.push(Object.freeze({ key, code: 'DELETE_BATCH_FAILED' }))
          }
        }
      }

      const failedCount = failures.length
      const status: S3ExecuteDeleteResponse['status'] =
        failedCount === 0 ? 'succeeded' : deletedCount > 0 ? 'partial' : 'failed'

      return Object.freeze({
        status,
        totalCount: pending.keys.length,
        deletedCount,
        failedCount,
        failures: Object.freeze(failures.slice(0, 200)),
        truncatedFailures: failures.length > 200,
      })
    } finally {
      client.destroy()
    }
  }

  async signReadUrl(input: unknown): Promise<S3SignReadUrlResponse> {
    const req = record(input, ['connectionId', 'expectedRevision', 'bucket', 'key', 'expiresInSeconds', 'disposition', 'responseContentType'])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const key = text(req.key, 1024)
    validateS3Key(key)
    let expiresInSeconds = SIGN_READ_EXPIRES_SECONDS
    if (req.expiresInSeconds !== undefined) {
      if (
        typeof req.expiresInSeconds !== 'number' ||
        !Number.isInteger(req.expiresInSeconds) ||
        req.expiresInSeconds < SIGN_READ_MIN_EXPIRES_SECONDS ||
        req.expiresInSeconds > SIGN_READ_MAX_EXPIRES_SECONDS
      ) {
        return fail('INVALID_REQUEST')
      }
      expiresInSeconds = req.expiresInSeconds
    }
    let disposition: S3SignDisposition = 'inline'
    if (req.disposition !== undefined) {
      if (req.disposition !== 'inline' && req.disposition !== 'attachment') {
        return fail('INVALID_REQUEST')
      }
      disposition = req.disposition
    }
    if (req.responseContentType !== undefined && req.responseContentType !== 'auto' && req.responseContentType !== 'omit') {
      return fail('INVALID_REQUEST')
    }
    const trusted = this.#requireTrusted(connectionId, expectedRevision, false)
    this.#assertLocationScope(trusted.config, bucket, key)
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      const omitContentType =
        req.responseContentType === 'omit' ||
        req.disposition !== undefined ||
        isAliyunOssConnection(trusted.config)
      const responseContentType = omitContentType ? undefined : inferContentType(key)
      const contentDisposition = disposition === 'attachment' ? buildAttachmentDisposition(key) : undefined
      const url = await client.getSignedReadUrl(
        bucket,
        key,
        responseContentType,
        expiresInSeconds,
        contentDisposition ? { contentDisposition } : undefined,
      )
      return Object.freeze({
        url,
        expiresAt: this.now() + expiresInSeconds * 1000,
        expiresInSeconds,
        disposition,
      })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('SIGN_URL_FAILED')
    } finally {
      client.destroy()
    }
  }

  async headObject(input: unknown): Promise<S3HeadObjectResponse> {
    const req = record(input, ['connectionId', 'expectedRevision', 'bucket', 'key'])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const key = text(req.key, 1024)
    validateS3Key(key)
    const trusted = this.#requireTrusted(connectionId, expectedRevision, false)
    this.#assertLocationScope(trusted.config, bucket, key)
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      if (!client.headObject) return fail('HEAD_OBJECT_FAILED')
      const head = await client.headObject(bucket, key)
      if (!head) return fail('OBJECT_NOT_FOUND')
      return Object.freeze({
        bucket,
        key,
        size: head.size,
        lastModified: head.lastModified,
        contentType: head.contentType,
        cacheControl: head.cacheControl || '',
        eTag: head.eTag,
        storageClass: head.storageClass,
        metadata: head.metadata,
      })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('HEAD_OBJECT_FAILED')
    } finally {
      client.destroy()
    }
  }

  async renameObject(input: unknown): Promise<S3RenameObjectResponse> {
    const req = record(input, ['connectionId', 'expectedRevision', 'bucket', 'sourceKey', 'newName'])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const sourceKey = text(req.sourceKey, 1024)
    const newName = text(req.newName, 256)
    validateS3Key(sourceKey)
    validateEntryName(newName)
    if (!newName.trim()) fail('INVALID_PATH')
    const slash = sourceKey.lastIndexOf('/')
    const parentPrefix = slash >= 0 ? sourceKey.slice(0, slash + 1) : ''
    const targetKey = `${parentPrefix}${newName}`
    if (Buffer.byteLength(targetKey, 'utf8') > 1024) fail('INVALID_PATH')
    if (targetKey === sourceKey) fail('INVALID_REQUEST')
    const trusted = this.#requireTrusted(connectionId, expectedRevision, true)
    this.#assertLocationScope(trusted.config, bucket, sourceKey)
    this.#assertLocationScope(trusted.config, bucket, targetKey)
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      if (!client.copyObject) return fail('RENAME_FAILED')
      if (client.objectExists) {
        if (!(await client.objectExists(bucket, sourceKey))) return fail('OBJECT_NOT_FOUND')
        if (await client.objectExists(bucket, targetKey)) return fail('OBJECT_ALREADY_EXISTS')
      }
      await client.copyObject(bucket, sourceKey, targetKey)
      const outcome = await client.deleteObjects(bucket, [sourceKey])
      const deleted = outcome.errors.length === 0 && (
        outcome.deletedKeys.includes(sourceKey) ||
        (client.objectExists ? !(await client.objectExists(bucket, sourceKey)) : false)
      )
      if (!deleted) return fail('RENAME_FAILED')
      return Object.freeze({ bucket, sourceKey, targetKey, parentPrefix })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('RENAME_FAILED')
    } finally {
      client.destroy()
    }
  }

  async updateObjectMetadata(input: unknown): Promise<S3HeadObjectResponse> {
    const req = record(input, [
      'connectionId', 'expectedRevision', 'bucket', 'key',
      'expectedETag', 'contentType', 'cacheControl', 'metadata',
    ])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const key = text(req.key, 1024)
    validateS3Key(key)
    const expectedETag = req.expectedETag !== undefined
      ? text(req.expectedETag, 256, true).trim().replace(/^"+|"+$/g, '')
      : ''
    const contentType = req.contentType !== undefined ? text(req.contentType, 256, true).trim() : undefined
    const cacheControl = req.cacheControl !== undefined ? text(req.cacheControl, 256, true).trim() : undefined
    if (contentType && /[^\x20-\x7e]/.test(contentType)) fail('INVALID_REQUEST')
    if (cacheControl && /[^\x20-\x7e]/.test(cacheControl)) fail('INVALID_REQUEST')

    const cleanMeta: Record<string, string> = {}
    if (req.metadata !== undefined) {
      if (!req.metadata || typeof req.metadata !== 'object' || Array.isArray(req.metadata)) fail('INVALID_REQUEST')
      const entries = Object.entries(req.metadata as Record<string, unknown>)
      if (entries.length > 32) fail('INVALID_REQUEST')
      for (const [rawKey, rawVal] of entries) {
        if (typeof rawVal !== 'string') fail('INVALID_REQUEST')
        const normalizedKey = rawKey.trim().toLowerCase().replace(/^x-amz-meta-/, '')
        if (!/^[a-z0-9_-]{1,64}$/.test(normalizedKey)) fail('INVALID_REQUEST')
        const cleanVal = text(rawVal, 512, true).trim()
        cleanMeta[normalizedKey] = cleanVal
      }
    }

    const trusted = this.#requireTrusted(connectionId, expectedRevision, true)
    this.#assertLocationScope(trusted.config, bucket, key)
    const slash = key.lastIndexOf('/')
    const parentPrefix = slash >= 0 ? key.slice(0, slash + 1) : ''
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      if (!client.headObject || !client.replaceObjectMetadata) return fail('METADATA_UPDATE_FAILED')
      const current = await client.headObject(bucket, key)
      if (!current) return fail('OBJECT_NOT_FOUND')
      const liveETag = current.eTag.replace(/^"+|"+$/g, '')
      if (expectedETag && liveETag !== expectedETag) return fail('ETAG_CONFLICT')

      const nextContentType = contentType !== undefined ? (contentType || current.contentType) : current.contentType
      const nextCacheControl = cacheControl !== undefined ? cacheControl : (current.cacheControl || '')
      const nextMeta = req.metadata !== undefined ? Object.freeze(cleanMeta) : current.metadata

      await client.replaceObjectMetadata(bucket, key, {
        contentType: nextContentType || undefined,
        cacheControl: nextCacheControl || undefined,
        metadata: nextMeta,
        ifMatchETag: liveETag || undefined,
      })

      const refreshed = await client.headObject(bucket, key)
      const finalHead = refreshed || {
        ...current,
        contentType: nextContentType,
        cacheControl: nextCacheControl,
        metadata: nextMeta,
      }
      return Object.freeze({
        bucket,
        key,
        size: finalHead.size,
        lastModified: finalHead.lastModified,
        contentType: finalHead.contentType,
        cacheControl: finalHead.cacheControl || '',
        eTag: finalHead.eTag,
        storageClass: finalHead.storageClass,
        metadata: finalHead.metadata,
        parentPrefix,
      })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('METADATA_UPDATE_FAILED')
    } finally {
      client.destroy()
    }
  }

  async putTextObject(input: unknown): Promise<S3PutTextObjectResponse> {
    const req = record(input, ['connectionId', 'expectedRevision', 'bucket', 'key', 'content', 'expectedETag', 'contentType'])
    const connectionId = text(req.connectionId)
    const expectedRevision = text(req.expectedRevision)
    const bucket = text(req.bucket)
    const key = text(req.key, 1024)
    validateS3Key(key)
    const expectedETag = text(req.expectedETag, 256).trim().replace(/^"+|"+$/g, '')
    if (!expectedETag) fail('INVALID_REQUEST')
    if (typeof req.content !== 'string' || req.content.includes('\0')) fail('INVALID_REQUEST')
    const body = Buffer.from(req.content, 'utf8')
    if (body.byteLength > PUT_TEXT_MAX_BYTES) fail('PAYLOAD_TOO_LARGE')
    const requestedCt = req.contentType !== undefined ? text(req.contentType, 256, true).trim() : ''
    if (requestedCt && /[^\x20-\x7e]/.test(requestedCt)) fail('INVALID_REQUEST')

    const trusted = this.#requireTrusted(connectionId, expectedRevision, true)
    this.#assertLocationScope(trusted.config, bucket, key)
    const slash = key.lastIndexOf('/')
    const parentPrefix = slash >= 0 ? key.slice(0, slash + 1) : ''
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      if (!client.headObject || !client.putTextObject) return fail('TEXT_SAVE_FAILED')
      const current = await client.headObject(bucket, key)
      if (!current) return fail('OBJECT_NOT_FOUND')
      const liveETag = current.eTag.replace(/^"+|"+$/g, '')
      if (liveETag !== expectedETag) return fail('ETAG_CONFLICT')

      const effectiveCt = requestedCt || current.contentType || inferContentType(key) || 'text/plain; charset=utf-8'
      const written = await client.putTextObject(bucket, key, body, {
        contentType: effectiveCt,
        cacheControl: current.cacheControl || undefined,
        metadata: current.metadata,
        ifMatchETag: liveETag,
      })
      let nextETag = written.eTag
      if (!nextETag) {
        const after = await client.headObject(bucket, key)
        nextETag = after?.eTag || liveETag
      }
      return Object.freeze({
        bucket,
        key,
        size: body.byteLength,
        eTag: nextETag,
        parentPrefix,
      })
    } catch (error) {
      if (error instanceof S3OpsError) throw error
      return fail('TEXT_SAVE_FAILED')
    } finally {
      client.destroy()
    }
  }
}
