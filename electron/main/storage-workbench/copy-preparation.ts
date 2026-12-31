import { CopySpecError, createCopyExecutionSpec, type CopyValidationContext } from '../../common/storage-workbench/copy-spec'
import type { CopyPreparationResult } from '../../common/storage-workbench/ipc'

export class CopyPreparationService {
  readonly #contexts = new Map<string, CopyValidationContext>()

  publishContext(context: CopyValidationContext): void {
    const node = context.node
    const snapshot: CopyValidationContext = Object.freeze({
      node: Object.freeze({
        id: node.id, mode: node.mode, platform: node.platform, ready: node.ready,
        engineVersion: node.engineVersion, capabilityRevision: node.capabilityRevision,
        supportedBackends: Object.freeze([...node.supportedBackends]),
        localRoots: Object.freeze([...node.localRoots])
      }),
      connections: Object.freeze(context.connections.map((connection) => Object.freeze({
        id: connection.id, revision: connection.revision, credentialRevision: connection.credentialRevision,
        storageIdentity: connection.storageIdentity,
        grants: Object.freeze(connection.grants.map((grant) => Object.freeze({
          bucket: grant.bucket, prefix: grant.prefix, read: grant.read, write: grant.write
        })))
      })))
    })
    this.#contexts.set(node.id, snapshot)
  }

  revokeContext(nodeId: string): void {
    this.#contexts.delete(nodeId)
  }

  prepareCopy(request: unknown): CopyPreparationResult {
    try {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw new CopySpecError('INVALID_REQUEST')
      const nodeId = (request as Record<string, unknown>).nodeId
      if (typeof nodeId !== 'string' || !nodeId || Buffer.byteLength(nodeId, 'utf8') > 256) {
        throw new CopySpecError('INVALID_REQUEST')
      }
      const context = this.#contexts.get(nodeId)
      if (!context) return Object.freeze({ success: false, error: 'CONTEXT_UNAVAILABLE' })
      return Object.freeze({ success: true, stage: 'specificationOnly', ...createCopyExecutionSpec(request, context) })
    } catch (error) {
      return Object.freeze({ success: false, error: error instanceof CopySpecError ? error.code : 'PREPARATION_UNAVAILABLE' })
    }
  }
}

export interface CopyPreparationFrame {
  readonly url: string
}

export interface CopyPreparationOwner {
  isDestroyed(): boolean
  readonly mainFrame: CopyPreparationFrame
}

export interface CopyPreparationEvent {
  readonly sender: CopyPreparationOwner
  readonly senderFrame: CopyPreparationFrame | null
}

export function createCopyPreparationHandler(
  service: CopyPreparationService,
  getOwner: () => CopyPreparationOwner | null,
  documentUrl: string
): (event: CopyPreparationEvent, request: unknown) => CopyPreparationResult {
  const expected = new URL(documentUrl)
  expected.hash = ''
  return (event, request) => {
    try {
      const owner = getOwner()
      if (!owner || owner.isDestroyed() || event.sender !== owner || !event.senderFrame ||
          event.senderFrame !== owner.mainFrame) return { success: false, error: 'FORBIDDEN' }
      const actual = new URL(event.senderFrame.url)
      actual.hash = ''
      if (actual.href !== expected.href) return { success: false, error: 'FORBIDDEN' }
      return service.prepareCopy(request)
    } catch {
      return { success: false, error: 'FORBIDDEN' }
    }
  }
}
