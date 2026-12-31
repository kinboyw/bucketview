import { createHash } from 'node:crypto'
import { ListBucketsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import type { S3StorageConnection } from '../../../src/common/storage-connection'
import type { BrowseLocation, BrowsePage } from '../../common/storage-workbench/browse-ipc'
import type { ConnectionTestResult } from '../../common/storage-workbench/connection-ipc'
import type { BrowseClient } from './read-only-browse'

function buildS3Client(publicConfig: S3StorageConnection['publicConfig'], accessKeyId: string, accessKeySecret: string): S3Client {
  const endpoint = new URL(publicConfig.endpoint.includes('://') ? publicConfig.endpoint
    : `${publicConfig.useSSL === false ? 'http' : 'https'}://${publicConfig.endpoint}`)
  return new S3Client({ endpoint: endpoint.href, region: publicConfig.region || 'us-east-1',
    forcePathStyle: publicConfig.pathStyle ?? true,
    credentials: { accessKeyId, secretAccessKey: accessKeySecret },
  })
}

function classifyProbeError(error: unknown): { code: string; summary: string } {
  const rec = error && typeof error === 'object' ? error as { name?: unknown; Code?: unknown; code?: unknown; $metadata?: { httpStatusCode?: number } } : {}
  const status = rec.$metadata?.httpStatusCode
  const tag = String(rec.Code || rec.code || rec.name || '')
  if (status === 401 || status === 403 || /AccessDenied|SignatureDoesNotMatch|InvalidAccessKeyId|ExpiredToken|Auth/i.test(tag)) {
    return { code: 'AUTH_FAILED', summary: '鉴权失败或无只读列举权限，请核对凭据与作用域权限。' }
  }
  if (status === 404 || /NoSuchBucket|NotFound/i.test(tag)) {
    return { code: 'BUCKET_NOT_FOUND', summary: '目标存储桶不存在或当前作用域不可见。' }
  }
  return { code: 'ENDPOINT_UNREACHABLE', summary: '无法连通 S3 端点或请求超时，请检查 Endpoint、SSL 与网络策略。' }
}

/** Executes a bounded read-only probe (`ListBuckets` or `MaxKeys=1` `ListObjectsV2`) without claiming write IAM rights. */
export async function probeS3ConnectionReadOnly(
  config: S3StorageConnection,
  accessKeyId: string,
  accessKeySecret: string,
): Promise<ConnectionTestResult> {
  const started = Date.now()
  const checkedAt = new Date().toISOString()
  let client: S3Client | null = null
  const signal = AbortSignal.timeout(10000)
  try {
    client = buildS3Client(config.publicConfig, accessKeyId, accessKeySecret)
    if (config.scopePolicy.kind === 'allAuthorizedBuckets') {
      const result = await client.send(new ListBucketsCommand({ MaxBuckets: 10 }), { abortSignal: signal })
      const count = result.Buckets?.length ?? 0
      return Object.freeze({
        ok: true,
        reachable: true,
        accessMode: 'readProbeOnly',
        scopeKind: config.scopePolicy.kind,
        checkedAt,
        latencyMs: Math.max(1, Date.now() - started),
        summary: `只读连通成功：已验证凭据并列举授权桶（样本 ${count} 个），不代表具备写入权限。`,
        errorCode: null,
      })
    }
    const requesterPays = config.publicConfig.advancedConfig?.requesterPays ? { RequestPayer: 'requester' as const } : {}
    const prefix = config.scopePolicy.kind === 'prefix'
      ? (config.scopePolicy.prefix.endsWith('/') ? config.scopePolicy.prefix : `${config.scopePolicy.prefix}/`)
      : undefined
    await client.send(new ListObjectsV2Command({
      Bucket: config.scopePolicy.bucket,
      Prefix: prefix || undefined,
      Delimiter: '/',
      MaxKeys: 1,
      ...requesterPays,
    }), { abortSignal: signal })
    return Object.freeze({
      ok: true,
      reachable: true,
      accessMode: 'readProbeOnly',
      scopeKind: config.scopePolicy.kind,
      checkedAt,
      latencyMs: Math.max(1, Date.now() - started),
      summary: '只读连通成功：已验证作用域只读列举可达，不代表具备写入权限。',
      errorCode: null,
    })
  } catch (error) {
    const classified = classifyProbeError(error)
    return Object.freeze({
      ok: false,
      reachable: false,
      accessMode: 'readProbeOnly',
      scopeKind: config.scopePolicy.kind,
      checkedAt,
      latencyMs: Math.max(1, Date.now() - started),
      summary: classified.summary,
      errorCode: classified.code,
    })
  } finally {
    client?.destroy()
  }
}

/** Lists readable S3 bucket names without returning secrets or modifying bucket state. */
export async function listS3Buckets(
  publicConfig: S3StorageConnection['publicConfig'],
  accessKeyId: string,
  accessKeySecret: string,
): Promise<{ readonly ok: boolean; readonly buckets: readonly string[]; readonly summary: string; readonly errorCode: string | null }> {
  let client: S3Client | null = null
  const signal = AbortSignal.timeout(10000)
  try {
    client = buildS3Client(publicConfig, accessKeyId, accessKeySecret)
  } catch {
    return Object.freeze({
      ok: false,
      buckets: Object.freeze([]),
      summary: 'Endpoint 格式无效，请核对 http:// 或 https:// 地址。',
      errorCode: 'INVALID_ENDPOINT',
    })
  }
  try {
    const names = new Set<string>()
    let token: string | undefined
    for (let page = 0; page < 5; page += 1) {
      const res = await client.send(new ListBucketsCommand({ MaxBuckets: 200, ContinuationToken: token }), { abortSignal: signal })
      for (const bucket of res.Buckets ?? []) {
        if (bucket.Name) names.add(bucket.Name)
      }
      token = res.ContinuationToken
      if (!token || names.size >= 1000) break
    }
    const buckets = Object.freeze([...names].sort((a, b) => a.localeCompare(b)))
    return Object.freeze({
      ok: true,
      buckets,
      summary: buckets.length ? `已列举 ${buckets.length} 个可用存储桶` : '当前凭据下暂无存储桶（可手动输入）',
      errorCode: null,
    })
  } catch (error) {
    const classified = classifyProbeError(error)
    return Object.freeze({
      ok: false,
      buckets: Object.freeze([]),
      summary: classified.summary,
      errorCode: classified.code,
    })
  } finally {
    client?.destroy()
  }
}

export interface S3ReadTelemetryEvent {
  readonly operation: string
  readonly status: 'succeeded' | 'failed'
  readonly durationMs: number
  readonly httpStatus: number | null
  readonly serviceRequestId: string | null
  readonly errorCode: string | null
  readonly locationAlias: string | null
}

function readSdkMetadata(value: unknown): { httpStatus: number | null; serviceRequestId: string | null; code: string | null } {
  const rec = value && typeof value === 'object' ? value as { Code?: unknown; code?: unknown; name?: unknown; $metadata?: { httpStatusCode?: number; requestId?: string } } : {}
  return {
    httpStatus: typeof rec.$metadata?.httpStatusCode === 'number' ? rec.$metadata.httpStatusCode : null,
    serviceRequestId: typeof rec.$metadata?.requestId === 'string' && rec.$metadata.requestId ? rec.$metadata.requestId : null,
    code: typeof rec.Code === 'string' ? rec.Code : typeof rec.code === 'string' ? rec.code : typeof rec.name === 'string' ? rec.name : null,
  }
}

export function createS3ReadOnlyClient(
  config: S3StorageConnection,
  accessKeyId: string,
  accessKeySecret: string,
  telemetry?: (event: S3ReadTelemetryEvent) => void,
): BrowseClient {
  const client = buildS3Client(config.publicConfig, accessKeyId, accessKeySecret)
  const emit = (event: S3ReadTelemetryEvent) => {
    try { telemetry?.(event) } catch {}
  }
  const alias = (bucket: string, rawPath: string) =>
    createHash('sha256').update(bucket || '').update('\0').update(rawPath || '').digest('hex').slice(0, 12)
  return {
    async list(location: BrowseLocation, cursor: string | null, pageSize: number): Promise<BrowsePage> {
      const startedAt = performance.now()
      const locationAlias = alias(location.bucket, location.rawPath)
      if (!location.bucket) {
        let result
        try {
          result = await client.send(new ListBucketsCommand({ MaxBuckets: pageSize, ContinuationToken: cursor || undefined }))
        } catch (error) {
          const meta = readSdkMetadata(error)
          emit({ operation: 's3.ListBuckets', status: 'failed', durationMs: Math.round(performance.now() - startedAt),
            httpStatus: meta.httpStatus, serviceRequestId: meta.serviceRequestId, errorCode: meta.code, locationAlias })
          throw error
        }
        const meta = readSdkMetadata(result)
        emit({ operation: 's3.ListBuckets', status: 'succeeded', durationMs: Math.round(performance.now() - startedAt),
          httpStatus: meta.httpStatus, serviceRequestId: meta.serviceRequestId, errorCode: null, locationAlias })
        const buckets = result.Buckets || []
        if (buckets.length > pageSize || (result.ContinuationToken && result.ContinuationToken === cursor) ||
            (result.ContinuationToken && !buckets.length)) throw new Error('BROWSE_INVALID_PAGE')
        return { entries: buckets.map(bucket => ({ name: bucket.Name || '', objectName: bucket.Name || '', type: 'directory' as const }))
          .filter(bucket => !!bucket.name), nextCursor: result.ContinuationToken || null }
      }
      const prefix = location.rawPath ? (location.rawPath.endsWith('/') ? location.rawPath : location.rawPath + '/') : ''
      const maxKeys = Math.min(pageSize, config.publicConfig.advancedConfig?.listChunk ?? pageSize)
      const requesterPays = config.publicConfig.advancedConfig?.requesterPays ? { RequestPayer: 'requester' as const } : {}
      let result
      try {
        result = await client.send(new ListObjectsV2Command({ Bucket: location.bucket, Prefix: prefix || undefined,
          Delimiter: '/', MaxKeys: maxKeys, ContinuationToken: cursor || undefined, ...requesterPays }))
      } catch (error) {
        const meta = readSdkMetadata(error)
        emit({ operation: 's3.ListObjectsV2', status: 'failed', durationMs: Math.round(performance.now() - startedAt),
          httpStatus: meta.httpStatus, serviceRequestId: meta.serviceRequestId, errorCode: meta.code, locationAlias })
        throw error
      }
      const meta = readSdkMetadata(result)
      emit({ operation: 's3.ListObjectsV2', status: 'succeeded', durationMs: Math.round(performance.now() - startedAt),
        httpStatus: meta.httpStatus, serviceRequestId: meta.serviceRequestId, errorCode: null, locationAlias })
      const contents = result.Contents || []
      const directories = result.CommonPrefixes || []
      if (contents.length + directories.length > pageSize ||
          (result.IsTruncated && !result.NextContinuationToken) ||
          (result.NextContinuationToken && (result.NextContinuationToken === cursor || !result.IsTruncated))) {
        throw new Error('BROWSE_INVALID_PAGE')
      }
      const entries: BrowsePage['entries'][number][] = []
      for (const item of contents) {
        if (!item.Key || !item.Key.startsWith(prefix)) throw new Error('BROWSE_INVALID_PAGE')
        if (!item.Key.endsWith('/')) {
          const name = item.Key.slice(prefix.length)
          if (!name || name.includes('/')) throw new Error('BROWSE_INVALID_PAGE')
          if (name === '__XLDIR__') continue
          entries.push({ name, objectName: item.Key,
          ...(item.Size === undefined ? {} : { size: item.Size }),
          ...(item.LastModified ? { lastModified: item.LastModified.toISOString() } : {}) })
        }
      }
      for (const item of directories) {
        if (!item.Prefix || !item.Prefix.startsWith(prefix) || !item.Prefix.endsWith('/')) throw new Error('BROWSE_INVALID_PAGE')
        const name = item.Prefix.slice(prefix.length, -1)
        if (!name || name.includes('/')) throw new Error('BROWSE_INVALID_PAGE')
        entries.push({ name, objectName: item.Prefix, type: 'directory' })
      }
      return { entries, nextCursor: result.NextContinuationToken || null }
    },
    async listRecursivePage(location: BrowseLocation, cursor: string | null, pageSize: number, signal?: AbortSignal): Promise<BrowsePage> {
      if (!location.bucket) throw new Error('INVALID_BROWSE_REQUEST')
      const startedAt = performance.now()
      const locationAlias = alias(location.bucket, location.rawPath)
      const prefix = location.rawPath ? (location.rawPath.endsWith('/') ? location.rawPath : location.rawPath + '/') : ''
      const maxKeys = Math.min(1000, Math.max(1, pageSize))
      const requesterPays = config.publicConfig.advancedConfig?.requesterPays ? { RequestPayer: 'requester' as const } : {}
      let result
      try {
        result = await client.send(
          new ListObjectsV2Command({
            Bucket: location.bucket,
            Prefix: prefix || undefined,
            MaxKeys: maxKeys,
            ContinuationToken: cursor || undefined,
            ...requesterPays,
          }),
          signal ? { abortSignal: signal } : undefined,
        )
      } catch (error) {
        const meta = readSdkMetadata(error)
        emit({
          operation: 's3.ListObjectsV2.search',
          status: 'failed',
          durationMs: Math.round(performance.now() - startedAt),
          httpStatus: meta.httpStatus,
          serviceRequestId: meta.serviceRequestId,
          errorCode: meta.code,
          locationAlias,
        })
        throw error
      }
      const meta = readSdkMetadata(result)
      emit({
        operation: 's3.ListObjectsV2.search',
        status: 'succeeded',
        durationMs: Math.round(performance.now() - startedAt),
        httpStatus: meta.httpStatus,
        serviceRequestId: meta.serviceRequestId,
        errorCode: null,
        locationAlias,
      })
      const contents = result.Contents || []
      if (
        contents.length > maxKeys ||
        (result.IsTruncated && !result.NextContinuationToken) ||
        (result.NextContinuationToken && (result.NextContinuationToken === cursor || !result.IsTruncated))
      ) {
        throw new Error('BROWSE_INVALID_PAGE')
      }
      const entries: BrowsePage['entries'][number][] = []
      for (const item of contents) {
        if (!item.Key || !item.Key.startsWith(prefix)) throw new Error('BROWSE_INVALID_PAGE')
        const rel = item.Key.slice(prefix.length)
        if (!rel || rel === '__XLDIR__' || rel.endsWith('/__XLDIR__')) continue
        if (item.Key.endsWith('/')) {
          const cleanDir = rel.slice(0, -1)
          if (!cleanDir) continue
          entries.push({ name: cleanDir, objectName: item.Key, type: 'directory' })
        } else {
          entries.push({
            name: rel,
            objectName: item.Key,
            ...(item.Size === undefined ? {} : { size: item.Size }),
            ...(item.LastModified ? { lastModified: item.LastModified.toISOString() } : {}),
          })
        }
      }
      return { entries, nextCursor: result.NextContinuationToken || null }
    },
    destroy: () => client.destroy(),
  }
}
