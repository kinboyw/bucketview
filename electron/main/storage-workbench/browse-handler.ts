import { createHash, randomUUID } from 'node:crypto'
import type { BrowseLocation, BrowseSearchRequest } from '../../common/storage-workbench/browse-ipc'
import type { ReadOnlyBrowseService } from './read-only-browse'

export interface BrowseOwnerFrame { readonly url: string }
export interface BrowseOwner {
  readonly id: number
  readonly mainFrame: BrowseOwnerFrame
  isDestroyed(): boolean
}
export interface BrowseEvent { readonly sender: BrowseOwner; readonly senderFrame: BrowseOwnerFrame | null }

export function createMainFrameGuard(getOwner: () => BrowseOwner | null, documentUrl: string) {
  const expected = new URL(documentUrl)
  expected.hash = ''
  return (event: BrowseEvent): number => {
    const owner = getOwner()
    if (!owner || owner.isDestroyed() || event.sender !== owner || event.senderFrame !== owner.mainFrame) throw new Error('FORBIDDEN')
    const actual = new URL(owner.mainFrame.url)
    actual.hash = ''
    if (actual.href !== expected.href) throw new Error('FORBIDDEN')
    return owner.id
  }
}

export function createBrowseHandlers(service: ReadOnlyBrowseService, getOwner: () => BrowseOwner | null, documentUrl: string,
  report: (event: Readonly<{ phase: 'started' | 'completed' | 'failed'; requestId: string; locationAlias: string;
    durationMs?: number; itemCount?: number; code?: string }>) => void = () => {}) {
  const ownerFor = createMainFrameGuard(getOwner, documentUrl)
  const safeFailure = (error: unknown, defaultCode: string): never => {
    const code = error instanceof Error ? error.message : ''
    if (['FORBIDDEN', 'INVALID_BROWSE_REQUEST', 'BROWSE_CONNECTION_UNAVAILABLE', 'BROWSE_SESSION_LIMIT',
      'BROWSE_SESSION_CLOSED', 'BROWSE_CONNECTION_CHANGED', 'BROWSE_OUTSIDE_SCOPE', 'BROWSE_INVALID_CURSOR',
      'BROWSE_INVALID_PAGE', 'BROWSE_SEARCH_UNSUPPORTED'].includes(code)) throw new Error(code)
    throw new Error(defaultCode)
  }
  const emit = (event: Parameters<typeof report>[0]) => { try { report(event) } catch {} }
  return {
    connections: (event: BrowseEvent) => { ownerFor(event); return service.connectionsForRenderer() },
    open: (event: BrowseEvent, connectionId: string, revision: string) => {
      try { return service.open(ownerFor(event), connectionId, revision) }
      catch (error) { return safeFailure(error, 'BROWSE_OPEN_FAILED') }
    },
    list: async (event: BrowseEvent, sessionId: string, location: BrowseLocation, cursor: string | null, pageSize: number) => {
      const ownerId = ownerFor(event)
      const requestId = randomUUID()
      const locationAlias = createHash('sha256').update(JSON.stringify([location?.bucket, location?.rawPath])).digest('hex').slice(0, 12)
      const startedAt = performance.now()
      emit({ phase: 'started', requestId, locationAlias })
      try {
        const page = await service.list(ownerId, sessionId, location, cursor, pageSize)
        emit({ phase: 'completed', requestId, locationAlias, durationMs: Math.round(performance.now() - startedAt), itemCount: page.entries.length })
        return page
      } catch (error) {
        try { safeFailure(error, 'BROWSE_READ_FAILED') } catch (safeError) {
          const code = safeError instanceof Error ? safeError.message : 'BROWSE_READ_FAILED'
          emit({ phase: 'failed', requestId, locationAlias, durationMs: Math.round(performance.now() - startedAt), code })
          throw safeError
        }
      }
    },
    close: (event: BrowseEvent, sessionId: string) => service.close(ownerFor(event), sessionId),
    search: async (event: BrowseEvent, request: BrowseSearchRequest) => {
      const ownerId = ownerFor(event)
      const requestId = randomUUID()
      const locationAlias = createHash('sha256')
        .update(JSON.stringify([request?.location?.bucket, request?.location?.rawPath]))
        .digest('hex')
        .slice(0, 12)
      const startedAt = performance.now()
      emit({ phase: 'started', requestId, locationAlias })
      try {
        const page = await service.search(ownerId, request)
        emit({
          phase: 'completed',
          requestId,
          locationAlias,
          durationMs: Math.round(performance.now() - startedAt),
          itemCount: page.entries.length,
        })
        return page
      } catch (error) {
        try {
          safeFailure(error, 'BROWSE_READ_FAILED')
        } catch (safeError) {
          const code = safeError instanceof Error ? safeError.message : 'BROWSE_READ_FAILED'
          emit({ phase: 'failed', requestId, locationAlias, durationMs: Math.round(performance.now() - startedAt), code })
          throw safeError
        }
      }
    },
    cancelSearch: (event: BrowseEvent, sessionId: string, searchId: string) => {
      service.cancelSearch(ownerFor(event), sessionId, searchId)
    },
  }
}
