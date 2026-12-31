import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import type { CopyValidationContext, SessionLocalGrantSpec } from '../../common/storage-workbench/copy-spec'

export interface RcdServiceOptions {
  readonly binary: string
  readonly startupTimeoutMs?: number
}

export interface RcdReady {
  readonly baseUrl: string
  readonly authorization: string
  readonly pid: number
  readonly engineVersion: string
}

export class RcdError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'RcdError'
  }
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      server.close(() => port ? resolve(port) : reject(new RcdError('RCD_NO_PORT')))
    })
  })
}

export class RcdService {
  #child: ChildProcess | null = null
  #ready: RcdReady | null = null
  #starting: Promise<RcdReady> | null = null
  #disposed = false
  #registered = new Map<string, string>()
  #bwLimits = new Map<string, number>()
  #activeBwRate = 'off'
  #bwSyncChain: Promise<void> = Promise.resolve()

  constructor(private readonly options: RcdServiceOptions) {}

  get ready(): RcdReady | null { return this.#ready }

  async start(): Promise<RcdReady> {
    if (this.#disposed) throw new RcdError('RCD_DISPOSED')
    if (this.#ready) return this.#ready
    if (this.#starting) return this.#starting
    this.#starting = this.#spawn()
    try {
      this.#ready = await this.#starting
      return this.#ready
    } finally {
      this.#starting = null
    }
  }

  async #spawn(): Promise<RcdReady> {
    const user = 'bucketview'
    const pass = randomBytes(32).toString('base64url')
    const authorization = 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')
    const port = await freeLoopbackPort()
    const child = spawn(this.options.binary, [
      'rcd', '--rc-addr', `127.0.0.1:${port}`, '--rc-user', user, '--rc-pass', pass,
      '--rc-serve=false', '--log-level', 'ERROR',
      '--rc-job-expire-duration', '24h', '--rc-job-expire-interval', '1m',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, RCLONE_CONFIG: '' } })
    this.#child = child
    let stderr = ''
    child.stderr?.on('data', (data: Buffer) => { if (stderr.length < 8192) stderr += data.toString('utf8') })
    let exited: Promise<never> = new Promise<never>((_, reject) => {
      child.once('error', () => reject(new RcdError('RCD_START_FAILED')))
      child.once('exit', () => reject(new RcdError('RCD_EXITED')))
    })
    exited.catch(() => {})
    try {
      const baseUrl = `http://127.0.0.1:${port}/`
      const version = await this.#awaitVersion(baseUrl, authorization, exited)
      return Object.freeze({ baseUrl, authorization, pid: child.pid ?? 0, engineVersion: version })
    } catch (error) {
      this.#kill()
      if (error instanceof RcdError) throw error
      throw new RcdError(/permission|EACCES|denied/i.test(stderr) ? 'RCD_LOOPBACK_DENIED' : 'RCD_START_FAILED')
    }
  }

  async #awaitVersion(baseUrl: string, authorization: string, exited: Promise<never>): Promise<string> {
    const deadline = Date.now() + (this.options.startupTimeoutMs ?? 20000)
    let lastError: unknown = null
    while (Date.now() < deadline) {
      try {
        const response = await Promise.race([
          fetch(new URL('core/version', baseUrl), { method: 'POST',
            headers: { Authorization: authorization, 'Content-Type': 'application/json' },
            body: '{}', signal: AbortSignal.timeout(3000) }),
          exited,
        ])
        if (response.ok) {
          const body = await response.json() as { version?: unknown }
          if (typeof body.version === 'string' && body.version) return body.version
        }
        lastError = new RcdError('RCD_VERSION_FAILED')
      } catch (error) {
        lastError = error
      }
      await delay(150)
    }
    throw lastError instanceof RcdError ? lastError : new RcdError('RCD_START_TIMEOUT')
  }

  async call(method: string, payload: unknown, timeoutMs = 60000): Promise<unknown> {
    const ready = this.#ready
    if (!ready) throw new RcdError('RCD_NOT_READY')
    if (!/^[a-z]+\/[a-zA-Z0-9_/]+$/.test(method)) throw new RcdError('RCD_INVALID_METHOD')
    try {
      const response = await fetch(new URL(method, ready.baseUrl), {
        method: 'POST',
        headers: { Authorization: ready.authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await response.text()
      let body: unknown = null
      try { body = text ? JSON.parse(text) : null } catch { throw new RcdError('RCD_INVALID_RESPONSE') }
      if (!response.ok) {
        const message = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
          ? (body as { error: string }).error : ''
        if (/job not found/i.test(message)) throw new RcdError('RCD_JOB_NOT_FOUND')
        throw new RcdError('RCD_CALL_FAILED')
      }
      return body
    } catch (error) {
      if (error instanceof RcdError) throw error
      if ((error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError') throw new RcdError('RCD_TIMEOUT')
      throw new RcdError('RCD_UNAVAILABLE')
    }
  }

  async registerFs(name: string, config: Readonly<Record<string, string>>): Promise<string> {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)) throw new RcdError('RCD_INVALID_NAME')
    const existing = this.#registered.get(name)
    if (existing) {
      const parameters = config as Record<string, string | number | boolean>
      await this.call('config/update', { name, parameters }, 20000)
      return name
    }
    await this.call('config/create', { name, type: 's3', parameters: config }, 30000)
    this.#registered.set(name, 'registered')
    return name
  }

  async forgetFs(name: string): Promise<void> {
    if (!this.#registered.delete(name)) return
    try { await this.call('config/delete', { name }, 15000) } catch {}
  }

  forgetAll(): void {
    this.#registered.clear()
  }

  /** Acquires a reference-counted rclone global bandwidth cap (KiB/s) via core/bwlimit. */
  async acquireBwLimit(leaseId: string, kbps: number): Promise<void> {
    if (!Number.isFinite(kbps) || kbps <= 0) return
    const normalized = Math.max(1, Math.round(kbps))
    const hadPrevious = this.#bwLimits.has(leaseId)
    const previous = this.#bwLimits.get(leaseId)
    this.#bwLimits.set(leaseId, normalized)
    try {
      await this.#enqueueBwSync(false)
    } catch (error) {
      if (hadPrevious && previous !== undefined) this.#bwLimits.set(leaseId, previous)
      else this.#bwLimits.delete(leaseId)
      throw error
    }
  }

  /** Releases a run's bandwidth lease and restores the lowest remaining cap or 'off'. */
  async releaseBwLimit(leaseId: string): Promise<void> {
    if (!this.#bwLimits.delete(leaseId)) return
    await this.#enqueueBwSync(true)
  }

  async #enqueueBwSync(ignoreFailure: boolean): Promise<void> {
    const next = this.#bwSyncChain.then(async () => {
      const target = this.#bwLimits.size > 0
        ? `${Math.min(...this.#bwLimits.values())}k`
        : 'off'
      if (this.#disposed || !this.#ready) {
        this.#activeBwRate = 'off'
        return
      }
      if (target === this.#activeBwRate) return
      try {
        await this.call('core/bwlimit', { rate: target }, 10000)
        this.#activeBwRate = target
      } catch (error) {
        if (!ignoreFailure) throw error
        this.#activeBwRate = 'off'
      }
    })
    this.#bwSyncChain = next.catch(() => {})
    await next
  }

  #kill(): void {
    const child = this.#child
    this.#child = null
    this.#bwLimits.clear()
    this.#activeBwRate = 'off'
    if (!child || child.exitCode !== null) return
    try { child.kill() } catch {}
  }

  dispose(): void {
    this.#disposed = true
    this.#ready = null
    this.#kill()
  }
}

export function localCopyContext(
  engineVersion: string,
  roots: readonly string[],
  connections: CopyValidationContext['connections'],
  sessionGrants: readonly SessionLocalGrantSpec[] = [],
): CopyValidationContext {
  return Object.freeze({
    node: Object.freeze({
      id: 'local-desktop', mode: 'bareRc' as const,
      platform: process.platform === 'win32' ? 'win32' as const : 'posix' as const,
      ready: true, engineVersion, capabilityRevision: 'local-rclone-1',
      supportedBackends: Object.freeze(['s3', 'local']),
      localRoots: Object.freeze([...roots]),
      sessionGrants: Object.freeze(sessionGrants.map(grant => Object.freeze({ ...grant }))),
    }),
    connections: Object.freeze(connections.map(connection => Object.freeze({ ...connection }))),
  })
}
