import { randomUUID } from 'node:crypto'
import { createS3StorageConnection, isS3LocationAllowed } from '../../../src/common/storage-connection'
import type { S3StorageConnection } from '../../../src/common/storage-connection'
import type { BrowseEntry, BrowseLocation, BrowsePage, BrowseSearchPage, BrowseSearchRequest } from '../../common/storage-workbench/browse-ipc'

export const REMOTE_SEARCH_MAX_SCANNED = 5000
export const REMOTE_SEARCH_MAX_MATCHES = 500

export interface BrowseClient {
  list(location: BrowseLocation, cursor: string | null, pageSize: number): Promise<BrowsePage>
  listRecursivePage?(location: BrowseLocation, cursor: string | null, pageSize: number, signal?: AbortSignal): Promise<BrowsePage>
  destroy(): void
}

interface TrustedConnection {
  readonly config: S3StorageConnection
  readonly accessKeyId: string
  readonly accessKeySecret: string
}

interface BrowseSession {
  readonly ownerId: number
  readonly connectionId: string
  readonly revision: string
  readonly client: BrowseClient
  readonly cursors: Map<string, { locationKey: string; upstream: string }>
  readonly pendingCursors: Set<string>
  readonly searchCursors: Map<string, { searchKey: string; upstream: string }>
  readonly activeSearches: Map<string, AbortController>
}

export class ReadOnlyBrowseService {
  private readonly connections = new Map<string, TrustedConnection>()
  private readonly sessions = new Map<string, BrowseSession>()

  constructor(private readonly createClient: (config: S3StorageConnection, accessKeyId: string, accessKeySecret: string) => BrowseClient,
    private readonly makeId: () => string = randomUUID) {}

  publishConnection(config: unknown, credentials: { accessKeyId: string; accessKeySecret: string }): void {
    const connection = createS3StorageConnection(config)
    if (typeof credentials?.accessKeyId !== 'string' || !credentials.accessKeyId ||
        typeof credentials.accessKeySecret !== 'string' || !credentials.accessKeySecret) throw new Error('INVALID_CREDENTIALS')
    this.revokeConnection(connection.id)
    this.connections.set(connection.id, { config: connection, accessKeyId: credentials.accessKeyId,
      accessKeySecret: credentials.accessKeySecret })
  }

  revokeConnection(connectionId: string): void {
    this.connections.delete(connectionId)
    for (const [sessionId, session] of this.sessions) {
      if (session.connectionId === connectionId) this.close(session.ownerId, sessionId)
    }
  }

  connectionsForRenderer(): readonly S3StorageConnection[] {
    return [...this.connections.values()].map(({ config }) => config)
  }

  trustedConnection(connectionId: string): { config: S3StorageConnection; accessKeyId: string; accessKeySecret: string } | null {
    const trusted = this.connections.get(connectionId)
    if (!trusted) return null
    return { config: trusted.config, accessKeyId: trusted.accessKeyId, accessKeySecret: trusted.accessKeySecret }
  }

  open(ownerId: number, connectionId: string, revision: string): string {
    const trusted = this.connections.get(connectionId)
    if (!trusted || !trusted.config.enabled || trusted.config.revision !== revision) throw new Error('BROWSE_CONNECTION_UNAVAILABLE')
    if ([...this.sessions.values()].filter(session => session.ownerId === ownerId).length >= 8) throw new Error('BROWSE_SESSION_LIMIT')
    const client = this.createClient(trusted.config, trusted.accessKeyId, trusted.accessKeySecret)
    try {
      const sessionId = this.makeId()
      if (this.sessions.has(sessionId)) throw new Error('BROWSE_SESSION_COLLISION')
      this.sessions.set(sessionId, {
        ownerId,
        connectionId,
        revision,
        client,
        cursors: new Map(),
        pendingCursors: new Set(),
        searchCursors: new Map(),
        activeSearches: new Map(),
      })
      return sessionId
    } catch (error) {
      client.destroy()
      throw error
    }
  }

  async list(ownerId: number, sessionId: string, location: BrowseLocation, cursor: string | null, pageSize: number): Promise<BrowsePage> {
    const session = this.sessions.get(sessionId)
    if (!session || session.ownerId !== ownerId) throw new Error('BROWSE_SESSION_CLOSED')
    const config = this.connections.get(session.connectionId)?.config
    if (!config || !config.enabled || config.revision !== session.revision) throw new Error('BROWSE_CONNECTION_CHANGED')
    if (!location || typeof location.bucket !== 'string' || typeof location.rawPath !== 'string' ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500 || (cursor !== null && typeof cursor !== 'string')) {
      throw new Error('INVALID_BROWSE_REQUEST')
    }
    if (location.bucket === '' && location.rawPath === '') {
      if (config.scopePolicy.kind !== 'allAuthorizedBuckets') throw new Error('BROWSE_OUTSIDE_SCOPE')
    } else if (!isS3LocationAllowed(config, { connectionId: config.id, container: location.bucket,
      rawPath: location.rawPath, scopeRevision: config.scopeRevision })) throw new Error('BROWSE_OUTSIDE_SCOPE')
    const locationKey = JSON.stringify([location.bucket, location.rawPath])
    const cursorRecord = cursor === null ? undefined : session.cursors.get(cursor)
    if (cursor !== null && (!cursorRecord || cursorRecord.locationKey !== locationKey || session.pendingCursors.has(cursor))) {
      throw new Error('BROWSE_INVALID_CURSOR')
    }
    if (cursor !== null) session.pendingCursors.add(cursor)
    let response: BrowsePage
    try {
      response = await session.client.list({ bucket: location.bucket, rawPath: location.rawPath }, cursorRecord?.upstream ?? null, pageSize)
    } finally {
      if (cursor !== null) session.pendingCursors.delete(cursor)
    }
    if (this.sessions.get(sessionId) !== session || this.connections.get(session.connectionId)?.config !== config) throw new Error('BROWSE_SESSION_CLOSED')
    if (!response || !Array.isArray(response.entries) || response.entries.length > pageSize ||
        (response.nextCursor !== null && (typeof response.nextCursor !== 'string' || !response.nextCursor))) {
      throw new Error('BROWSE_INVALID_PAGE')
    }
    const prefix = location.rawPath ? (location.rawPath.endsWith('/') ? location.rawPath : location.rawPath + '/') : ''
    for (const entry of response.entries) {
      if (!entry || typeof entry.name !== 'string' || !entry.name || entry.name.includes('/') ||
          typeof entry.objectName !== 'string' || !entry.objectName ||
          (location.bucket && entry.objectName !== prefix + entry.name + (entry.type === 'directory' ? '/' : '')) ||
          (!location.bucket && (entry.objectName !== entry.name || entry.type !== 'directory'))) {
        throw new Error('BROWSE_INVALID_PAGE')
      }
    }
    if (cursor !== null) session.cursors.delete(cursor)
    const nextCursor = response.nextCursor ? this.makeId() : null
    if (nextCursor) {
      if (session.cursors.has(nextCursor)) throw new Error('BROWSE_CURSOR_COLLISION')
      session.cursors.set(nextCursor, { locationKey, upstream: response.nextCursor! })
      if (session.cursors.size > 32) session.cursors.delete(session.cursors.keys().next().value!)
    }
    return { entries: response.entries, nextCursor }
  }

  async search(ownerId: number, request: BrowseSearchRequest): Promise<BrowseSearchPage> {
    if (!request || typeof request !== 'object') throw new Error('INVALID_BROWSE_REQUEST')
    const { sessionId, searchId, location, query, cursor } = request
    if (
      typeof sessionId !== 'string' ||
      !sessionId ||
      typeof searchId !== 'string' ||
      !searchId ||
      searchId.length > 128 ||
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > 256 ||
      (cursor !== null && typeof cursor !== 'string')
    ) {
      throw new Error('INVALID_BROWSE_REQUEST')
    }
    const session = this.sessions.get(sessionId)
    if (!session || session.ownerId !== ownerId) throw new Error('BROWSE_SESSION_CLOSED')
    const config = this.connections.get(session.connectionId)?.config
    if (!config || !config.enabled || config.revision !== session.revision) throw new Error('BROWSE_CONNECTION_CHANGED')
    if (!location || typeof location.bucket !== 'string' || !location.bucket || typeof location.rawPath !== 'string') {
      throw new Error('INVALID_BROWSE_REQUEST')
    }
    if (
      !isS3LocationAllowed(config, {
        connectionId: config.id,
        container: location.bucket,
        rawPath: location.rawPath,
        scopeRevision: config.scopeRevision,
      })
    ) {
      throw new Error('BROWSE_OUTSIDE_SCOPE')
    }
    if (typeof session.client.listRecursivePage !== 'function') {
      throw new Error('BROWSE_SEARCH_UNSUPPORTED')
    }
    const requestedCap = request.maxScanned ?? REMOTE_SEARCH_MAX_SCANNED
    if (!Number.isInteger(requestedCap) || requestedCap < 1 || requestedCap > REMOTE_SEARCH_MAX_SCANNED) {
      throw new Error('INVALID_BROWSE_REQUEST')
    }
    const needle = query.trim().toLowerCase()
    const prefix = location.rawPath ? (location.rawPath.endsWith('/') ? location.rawPath : location.rawPath + '/') : ''
    const searchKey = JSON.stringify([location.bucket, prefix, needle])
    const cursorRecord = cursor === null ? undefined : session.searchCursors.get(cursor)
    if (cursor !== null && (!cursorRecord || cursorRecord.searchKey !== searchKey)) {
      throw new Error('BROWSE_INVALID_CURSOR')
    }
    if (cursor !== null) session.searchCursors.delete(cursor)

    const previousAbort = session.activeSearches.get(searchId)
    previousAbort?.abort()
    const controller = new AbortController()
    session.activeSearches.set(searchId, controller)

    let scannedCount = 0
    let upstreamCursor: string | null = cursorRecord?.upstream ?? null
    const matches: BrowseEntry[] = []
    let aborted = false

    try {
      while (scannedCount < requestedCap && matches.length < REMOTE_SEARCH_MAX_MATCHES) {
        if (controller.signal.aborted) {
          aborted = true
          break
        }
        const batchSize = Math.min(1000, requestedCap - scannedCount)
        let page: BrowsePage
        try {
          page = await session.client.listRecursivePage(
            { bucket: location.bucket, rawPath: prefix },
            upstreamCursor,
            batchSize,
            controller.signal,
          )
        } catch (err) {
          if (controller.signal.aborted) {
            aborted = true
            break
          }
          throw err
        }
        if (this.sessions.get(sessionId) !== session || this.connections.get(session.connectionId)?.config !== config) {
          throw new Error('BROWSE_SESSION_CLOSED')
        }
        if (!page || !Array.isArray(page.entries) || page.entries.length > batchSize) {
          throw new Error('BROWSE_INVALID_PAGE')
        }
        scannedCount += page.entries.length
        for (const entry of page.entries) {
          if (
            !entry ||
            typeof entry.name !== 'string' ||
            !entry.name ||
            typeof entry.objectName !== 'string' ||
            !entry.objectName.startsWith(prefix)
          ) {
            throw new Error('BROWSE_INVALID_PAGE')
          }
          if (entry.name.toLowerCase().includes(needle)) {
            matches.push(entry)
            if (matches.length >= REMOTE_SEARCH_MAX_MATCHES) break
          }
        }
        upstreamCursor = page.nextCursor
        if (!upstreamCursor || page.entries.length === 0) break
      }
    } finally {
      if (session.activeSearches.get(searchId) === controller) {
        session.activeSearches.delete(searchId)
      }
    }

    let nextCursor: string | null = null
    if (!aborted && upstreamCursor) {
      nextCursor = this.makeId()
      session.searchCursors.set(nextCursor, { searchKey, upstream: upstreamCursor })
      if (session.searchCursors.size > 32) {
        session.searchCursors.delete(session.searchCursors.keys().next().value!)
      }
    }
    return { entries: matches, scannedCount, nextCursor, aborted }
  }

  cancelSearch(ownerId: number, sessionId: string, searchId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || session.ownerId !== ownerId) return
    const controller = session.activeSearches.get(searchId)
    if (controller) {
      controller.abort()
      session.activeSearches.delete(searchId)
    }
  }

  close(ownerId: number, sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || session.ownerId !== ownerId) return
    this.sessions.delete(sessionId)
    for (const controller of session.activeSearches.values()) controller.abort()
    session.activeSearches.clear()
    session.searchCursors.clear()
    session.cursors.clear()
    session.pendingCursors.clear()
    session.client.destroy()
  }

  closeOwner(ownerId: number): void {
    for (const [sessionId, session] of this.sessions) if (session.ownerId === ownerId) this.close(ownerId, sessionId)
  }
}
