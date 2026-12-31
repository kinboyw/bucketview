import type { CopyExecutionSpec } from '../../common/storage-workbench/copy-spec'
import type { CopyRunDetail } from '../../common/storage-workbench/durable-copy'
import { buildPreview, type PreviewPlan } from './copy-preview'
import { CopyRunner, type RunnerEvent } from './copy-runner'
import type { RcdService } from './rcd-service'
import type { ResolvedCredential, S3EndpointConfig } from './spec-compiler'

export interface CopyServiceDependencies {
  readonly actorId: string
  readonly store: { call<Result>(command: never): Promise<Result> }
  readonly rcd: RcdService
  readonly resolveEndpoints: (spec: CopyExecutionSpec) => Promise<ReadonlyMap<string, S3EndpointConfig>>
  readonly resolveSecrets: (spec: CopyExecutionSpec) => Promise<ReadonlyMap<string, ResolvedCredential>>
  readonly makeId: () => string
  readonly report?: (event: RunnerEvent) => void
  readonly pollIntervalMs?: number
}

export class CopyService {
  readonly #active = new Map<string, CopyRunner>()

  constructor(private readonly dependencies: CopyServiceDependencies) {}

  async preview(spec: CopyExecutionSpec, digest: string): Promise<PreviewPlan> {
    const endpoints = await this.dependencies.resolveEndpoints(spec)
    const secrets = await this.dependencies.resolveSecrets(spec)
    return buildPreview({ spec, digest, endpoints, secrets, rcd: this.dependencies.rcd,
      makeId: this.dependencies.makeId })
  }

  async start(run: CopyRunDetail): Promise<void> {
    if (this.#active.has(run.runId)) throw new Error('RUN_ALREADY_ACTIVE')
    const runner = new CopyRunner({
      actorId: this.dependencies.actorId, store: this.dependencies.store as never,
      rcd: this.dependencies.rcd, resolveEndpoints: this.dependencies.resolveEndpoints,
      resolveSecrets: this.dependencies.resolveSecrets,
      report: this.dependencies.report ?? (() => {}),
      pollIntervalMs: this.dependencies.pollIntervalMs,
    })
    this.#active.set(run.runId, runner)
    try { await runner.run(run) } finally { this.#active.delete(run.runId) }
  }

  async cancel(runId: string): Promise<CopyRunDetail> {
    return this.dependencies.store.call({ action: 'requestCancel',
      input: { actorId: this.dependencies.actorId, runId } } as never) as Promise<CopyRunDetail>
  }

  activeRunIds(): readonly string[] { return Object.freeze([...this.#active.keys()]) }

  stopAll(): void {
    for (const runner of this.#active.values()) runner.stop()
    this.#active.clear()
  }
}
