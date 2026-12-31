import {
  DEFAULT_TRANSFER_OPTIONS,
  type CopyExecutionSpec,
} from '../../common/storage-workbench/copy-spec'
import type { RcdService } from './rcd-service'
import { compileCopy, type ResolvedCredential, type S3EndpointConfig } from './spec-compiler'

export const PREVIEW_TTL_MS = 15 * 60 * 1000
export const PREVIEW_ITEM_LIMIT = 500
export const PREVIEW_LEDGER_SEED_LIMIT = 5000
export const PREVIEW_FS_NAME = 'bucketview-preview'
export const PREVIEW_DST_FS_NAME = 'bucketview-preview-dst'

export type PreviewItemAction = 'add' | 'update' | 'skip' | 'delete'

export interface PreviewItem {
  readonly path: string
  readonly destinationPath: string
  readonly size: number
  readonly modTime: string | null
  readonly changeAction?: PreviewItemAction
}

export interface PreviewPlan {
  readonly previewId: string
  readonly specDigest: string
  readonly capabilityRevision: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly completeness: 'complete' | 'incomplete'
  readonly action: CopyExecutionSpec['operation']
  readonly itemCount: number
  readonly totalBytes: number
  readonly deleteCount: number
  readonly overwriteCount: number
  readonly skipCount: number
  readonly emptySourceBlocked: boolean
  readonly items: readonly PreviewItem[]
  readonly seedItems?: readonly PreviewItem[]
  readonly truncated: boolean
  readonly dryRunVerified: boolean
}

export interface PreviewInput {
  readonly spec: CopyExecutionSpec
  readonly digest: string
  readonly endpoints: ReadonlyMap<string, S3EndpointConfig>
  readonly secrets: ReadonlyMap<string, ResolvedCredential>
  readonly rcd: RcdService
  readonly makeId: () => string
  readonly itemLimit?: number
}

export class PreviewError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'PreviewError'
  }
}

const fail = (code: string): never => { throw new PreviewError(code) }

interface ListEntry { readonly Path?: unknown; readonly Size?: unknown; readonly ModTime?: unknown; readonly IsDir?: unknown }

function globToRegExp(pattern: string): { regex: RegExp; pathAnchored: boolean } {
  const normalized = pattern.trim().replace(/\\/g, '/')
  const pathAnchored = normalized.includes('/')
  const clean = normalized.startsWith('/') ? normalized.slice(1) : normalized
  let expr = '^'
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        expr += '.*'
        i += 1
        if (clean[i + 1] === '/') {
          expr += '(?:/)?'
          i += 1
        }
      } else {
        expr += '[^/]*'
      }
    } else if (ch === '?') {
      expr += '[^/]'
    } else if ('+^$.()|[]{}'.includes(ch)) {
      expr += '\\' + ch
    } else {
      expr += ch
    }
  }
  expr += '$'
  return { regex: new RegExp(expr), pathAnchored }
}

function matchesGlobPattern(entryPath: string, pattern: string): boolean {
  const rel = entryPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const base = rel.split('/').pop() || rel
  const { regex, pathAnchored } = globToRegExp(pattern)
  if (!pathAnchored) return regex.test(base)
  if (pattern.startsWith('/')) return regex.test(rel)
  if (regex.test(rel)) return true
  const parts = rel.split('/')
  for (let idx = 1; idx < parts.length; idx += 1) {
    if (regex.test(parts.slice(idx).join('/'))) return true
  }
  return false
}

export function matchesTransferFilters(
  entryPath: string,
  options: CopyExecutionSpec['options'],
): boolean {
  const excludes = options?.excludePatterns
  if (excludes?.length && excludes.some(pattern => matchesGlobPattern(entryPath, pattern))) {
    return false
  }
  const includes = options?.includePatterns
  if (includes?.length && !includes.some(pattern => matchesGlobPattern(entryPath, pattern))) {
    return false
  }
  return true
}

function matchesSelection(entryPath: string, selection: CopyExecutionSpec['selection']): boolean {
  if (selection.kind !== 'items') return true
  return selection.items.some(item =>
    item.kind === 'file' ? entryPath === item.name : entryPath.startsWith(item.name + '/')
  )
}

async function waitForJob(rcd: RcdService, jobId: string, timeoutMs: number): Promise<{ finished: boolean; success: boolean }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const body = await rcd.call('job/status', { jobid: jobId }, 20000) as Record<string, unknown>
    if (body.finished === true) return { finished: true, success: body.success === true }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  return { finished: false, success: false }
}

function parseModTimeMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function destDisplayPath(spec: CopyExecutionSpec, relPath: string): string {
  return spec.destination.type === 's3' ? spec.destination.prefix + relPath : relPath
}

function resolveChangeAction(
  dstMeta: { size: number; modTimeMs: number | null } | undefined,
  srcModTime: string | null,
  conflictPolicy: NonNullable<CopyExecutionSpec['options']>['conflictPolicy'],
): PreviewItemAction {
  if (!dstMeta) return 'add'
  if (conflictPolicy === 'skipExisting') return 'skip'
  if (conflictPolicy === 'updateNewer') {
    const srcMs = parseModTimeMs(srcModTime)
    if (srcMs !== null && dstMeta.modTimeMs !== null && srcMs <= dstMeta.modTimeMs) return 'skip'
  }
  return 'update'
}

async function listDestinationEntries(
  spec: CopyExecutionSpec,
  rcd: RcdService,
): Promise<Map<string, { size: number; modTime: string | null; modTimeMs: number | null }>> {
  const result = new Map<string, { size: number; modTime: string | null; modTimeMs: number | null }>()
  try {
    if (spec.selection.kind === 'file') {
      const stat = await rcd.call('operations/stat', {
        fs: destinationFsName(spec),
        remote: spec.selection.destinationName,
      }, 30000) as { item?: ListEntry | null }
      const item = stat?.item
      if (item && item.IsDir !== true) {
        const modTime = typeof item.ModTime === 'string' ? item.ModTime : null
        const size = typeof item.Size === 'number' && Number.isFinite(item.Size) && item.Size >= 0 ? item.Size : 0
        result.set(spec.selection.destinationName, { size, modTime, modTimeMs: parseModTimeMs(modTime) })
      }
      return result
    }
    const listed = await rcd.call('operations/list', {
      fs: destinationFsName(spec),
      remote: '',
      opt: { recurse: true, filesOnly: true },
    }, 60000) as { list?: unknown }
    if (!Array.isArray(listed?.list)) return result
    for (const entry of listed.list as ListEntry[]) {
      const entryPath = typeof entry.Path === 'string' ? entry.Path : ''
      if (!entryPath) continue
      const modTime = typeof entry.ModTime === 'string' ? entry.ModTime : null
      const size = typeof entry.Size === 'number' && Number.isFinite(entry.Size) && entry.Size >= 0 ? entry.Size : 0
      result.set(entryPath, { size, modTime, modTimeMs: parseModTimeMs(modTime) })
    }
  } catch {
    // Missing destination prefix/folder produces an empty destination set.
  }
  return result
}

export async function buildPreview(input: PreviewInput): Promise<PreviewPlan> {
  const limit = input.itemLimit ?? PREVIEW_ITEM_LIMIT
  const seedLimit = Math.max(limit, PREVIEW_LEDGER_SEED_LIMIT)
  const compiled = compileCopy({ spec: input.spec, endpoints: input.endpoints, secrets: input.secrets })
  const conflictPolicy = (input.spec.options ?? DEFAULT_TRANSFER_OPTIONS).conflictPolicy
  await input.rcd.start()
  const srcReg = previewFsConfig(input)
  if (srcReg) await input.rcd.registerFs(srcReg.name, srcReg.config)
  const dstReg = previewDstFsConfig(input)
  if (dstReg) await input.rcd.registerFs(dstReg.name, dstReg.config)
  const dryRun = await input.rcd.call(compiled.method, {
    ...compiled.payload,
    _config: { ...compiled._config, DryRun: true },
  }, 60000) as { jobid?: unknown }
  const jobId = dryRun?.jobid === undefined ? '' : String(dryRun.jobid)
  if (jobId) {
    const status = await waitForJob(input.rcd, jobId, 120000)
    if (!status.finished || !status.success) fail('PREVIEW_FAILED')
  }
  const dstMap = await listDestinationEntries(input.spec, input.rcd)
  const sourcePaths = new Set<string>()
  const transferItems: PreviewItem[] = []
  const seedTransferItems: PreviewItem[] = []
  let totalBytes = 0
  let totalCount = 0
  let overwriteCount = 0
  let skipCount = 0
  if (input.spec.selection.kind === 'file') {
    const stat = await input.rcd.call('operations/stat', {
      fs: sourceFsName(input.spec), remote: input.spec.selection.sourceName,
    }, 60000) as { item?: ListEntry | null }
    const statItem = stat?.item
    if (!statItem || statItem.IsDir === true) return fail('PREVIEW_LIST_FAILED')
    const size = typeof statItem.Size === 'number' && Number.isFinite(statItem.Size) && statItem.Size >= 0 ? statItem.Size : 0
    const modTime = typeof statItem.ModTime === 'string' ? statItem.ModTime : null
    const relTarget = input.spec.selection.destinationName
    const changeAction = resolveChangeAction(dstMap.get(relTarget), modTime, conflictPolicy)
    if (changeAction === 'update') overwriteCount += 1
    else if (changeAction === 'skip') skipCount += 1
    totalBytes = size
    totalCount = 1
    sourcePaths.add(relTarget)
    const builtItem = Object.freeze({
      path: input.spec.selection.sourceName,
      destinationPath: destDisplayPath(input.spec, relTarget),
      size,
      modTime,
      changeAction,
    })
    transferItems.push(builtItem)
    seedTransferItems.push(builtItem)
  } else {
    let entries: ListEntry[]
    if (input.spec.selection.kind === 'items') {
      entries = []
      const fileItems = input.spec.selection.items.filter(item => item.kind === 'file')
      const dirItems = input.spec.selection.items.filter(item => item.kind === 'directory')
      if (fileItems.length > 0) {
        const listedFiles = await input.rcd.call('operations/list', {
          fs: sourceFsName(input.spec), remote: '', opt: { recurse: false, filesOnly: true },
        }, 120000) as { list?: unknown }
        const fileList = Array.isArray(listedFiles?.list) ? listedFiles.list as ListEntry[] : fail('PREVIEW_LIST_FAILED')
        entries.push(...fileList)
      }
      for (const dirItem of dirItems) {
        const listedDir = await input.rcd.call('operations/list', {
          fs: sourceFsName(input.spec), remote: dirItem.name, opt: { recurse: true, filesOnly: true },
        }, 120000) as { list?: unknown }
        const dirList = Array.isArray(listedDir?.list) ? listedDir.list as ListEntry[] : fail('PREVIEW_LIST_FAILED')
        for (const sub of dirList) {
          const subPath = typeof sub.Path === 'string' ? sub.Path : ''
          if (!subPath) continue
          entries.push({ ...sub, Path: `${dirItem.name}/${subPath}` })
        }
      }
    } else {
      const listed = await input.rcd.call('operations/list', {
        fs: sourceFsName(input.spec), remote: '', opt: { recurse: true, filesOnly: true },
      }, 120000) as { list?: unknown }
      entries = Array.isArray(listed?.list) ? listed.list as ListEntry[] : fail('PREVIEW_LIST_FAILED')
    }
    for (const entry of entries) {
      const entryPath = typeof entry.Path === 'string' ? entry.Path : ''
      if (!entryPath || !matchesSelection(entryPath, input.spec.selection) || !matchesTransferFilters(entryPath, input.spec.options)) continue
      totalCount += 1
      sourcePaths.add(entryPath)
      const size = typeof entry.Size === 'number' && Number.isFinite(entry.Size) && entry.Size >= 0 ? entry.Size : 0
      const modTime = typeof entry.ModTime === 'string' ? entry.ModTime : null
      const changeAction = resolveChangeAction(dstMap.get(entryPath), modTime, conflictPolicy)
      if (changeAction === 'update') overwriteCount += 1
      else if (changeAction === 'skip') skipCount += 1
      totalBytes += size
      if (seedTransferItems.length < seedLimit) {
        const builtItem = Object.freeze({
          path: entryPath,
          destinationPath: destDisplayPath(input.spec, entryPath),
          size,
          modTime,
          changeAction,
        })
        if (transferItems.length < limit) transferItems.push(builtItem)
        seedTransferItems.push(builtItem)
      }
    }
  }
  const deleteItems: PreviewItem[] = []
  const seedDeleteItems: PreviewItem[] = []
  let deleteCount = 0
  if (input.spec.operation === 'sync') {
    for (const [dstPath, dstMeta] of dstMap.entries()) {
      if (sourcePaths.has(dstPath) || !matchesTransferFilters(dstPath, input.spec.options)) continue
      deleteCount += 1
      if (seedDeleteItems.length < seedLimit) {
        const builtDelete = Object.freeze({
          path: dstPath,
          destinationPath: destDisplayPath(input.spec, dstPath),
          size: dstMeta.size,
          modTime: dstMeta.modTime,
          changeAction: 'delete' as const,
        })
        if (deleteItems.length < limit) deleteItems.push(builtDelete)
        seedDeleteItems.push(builtDelete)
      }
    }
  }
  const combinedItems = deleteItems.length > 0
    ? [...deleteItems, ...transferItems].slice(0, limit)
    : transferItems
  const combinedSeedItems = seedDeleteItems.length > 0
    ? [...seedDeleteItems, ...seedTransferItems].slice(0, PREVIEW_LEDGER_SEED_LIMIT)
    : seedTransferItems.slice(0, PREVIEW_LEDGER_SEED_LIMIT)
  const totalDisplayed = totalCount + deleteCount
  const truncated = totalDisplayed > limit
  const emptySourceBlocked = input.spec.operation === 'sync' && totalCount === 0
  const createdAt = Date.now()
  return Object.freeze({
    previewId: input.makeId(), specDigest: input.digest, capabilityRevision: input.spec.capabilityRevision,
    createdAt, expiresAt: createdAt + PREVIEW_TTL_MS,
    completeness: truncated ? 'incomplete' : 'complete', action: input.spec.operation,
    itemCount: totalCount, totalBytes, deleteCount, overwriteCount, skipCount, emptySourceBlocked,
    items: Object.freeze(combinedItems),
    seedItems: Object.freeze(combinedSeedItems),
    truncated, dryRunVerified: Boolean(jobId),
  })
}

function sourceFsName(spec: CopyExecutionSpec): string {
  return spec.source.type === 's3' ? `${PREVIEW_FS_NAME}:${spec.source.bucket}/${spec.source.prefix}` : spec.source.path
}

function destinationFsName(spec: CopyExecutionSpec): string {
  return spec.destination.type === 's3'
    ? `${PREVIEW_DST_FS_NAME}:${spec.destination.bucket}/${spec.destination.prefix}`
    : spec.destination.path
}

export function previewFsConfig(input: PreviewInput): { name: string; config: Record<string, string> } | null {
  const location = input.spec.source.type === 's3' ? input.spec.source : input.spec.destination
  if (location.type !== 's3') return null
  const compiled = compileCopy({ spec: input.spec, endpoints: input.endpoints, secrets: input.secrets })
  const compiledFs = input.spec.source.type === 's3' ? compiled.srcFs : compiled.dstFs
  const { _root, type: _type, ...config } = compiledFs
  return { name: PREVIEW_FS_NAME, config: Object.freeze(config as Record<string, string>) }
}

function previewDstFsConfig(input: PreviewInput): { name: string; config: Record<string, string> } | null {
  if (input.spec.destination.type !== 's3') return null
  const compiled = compileCopy({ spec: input.spec, endpoints: input.endpoints, secrets: input.secrets })
  const { _root, type: _type, ...config } = compiled.dstFs
  return { name: PREVIEW_DST_FS_NAME, config: Object.freeze(config as Record<string, string>) }
}
