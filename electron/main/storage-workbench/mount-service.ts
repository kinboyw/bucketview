import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { S3StorageConnection } from '../../../src/common/storage-connection'
import type {
  MountEntryView,
  MountEnvironmentSnapshot,
  MountListResponse,
  MountRefreshStatus,
  MountRuntimeStatus,
  MountTargetConfig,
  MountVfsStats,
  SaveMountRequest,
  VfsCacheMode,
} from '../../common/storage-workbench/mount-ipc'
import { getDriveSnapshot } from '../../preload/drivelist'
import { detectHostFuseDriver } from '../../common/winfsp-bin'

export class MountServiceError extends Error {
  constructor(readonly code: string, readonly detail?: string) {
    super(code)
    this.name = 'MountServiceError'
  }
}

export interface TrustedMountConnection {
  readonly config: S3StorageConnection
  readonly accessKeyId: string
  readonly accessKeySecret: string
}

export interface MountProcessHandle {
  readonly pid: number
  readonly waitSpawn: Promise<void>
  onceExit(cb: (code: number | null, signal: string | null) => void): void
  kill(signal?: NodeJS.Signals | number): void
}

export interface MountServiceTelemetryEvent {
  readonly operation: string
  readonly status: 'succeeded' | 'failed'
  readonly connectionId?: string | null
  readonly errorCode?: string | null
  readonly durationMs?: number | null
}

export interface MountServiceOptions {
  readonly userDataDir: string
  readonly platform?: 'win32' | 'posix'
  readonly hostPlatform?: NodeJS.Platform
  readonly defaultMountRoot?: string
  readonly resolveConnection: (connectionId: string) => TrustedMountConnection | null
  readonly resolveRcloneBinary: () => Promise<string | null>
  readonly getDriveSnapshot?: () => Promise<{ status: 'complete' | 'unavailable'; usedLetters: readonly string[] }>
  readonly checkWinFsp?: () => boolean
  readonly allocatePort?: () => Promise<number>
  readonly isPathAccessible?: (mountPoint: string) => boolean
  readonly getExeNameForPid?: (pid: number) => string
  readonly isPidAlive?: (pid: number) => boolean
  readonly spawnMount?: (binary: string, args: readonly string[], env: NodeJS.ProcessEnv) => MountProcessHandle
  readonly rcPost?: (port: number, auth: { user: string; pass: string }, method: string, payload: Record<string, unknown>) => Promise<{ ok: boolean; status: number; body: unknown }>
  readonly makeId?: () => string
  readonly nowIso?: () => string
  readonly onChanged?: (mountId: string) => void
  readonly onTelemetry?: (event: MountServiceTelemetryEvent) => void
  readonly mountPollAttempts?: number
  readonly mountPollDelayMs?: number
  readonly unmountGraceTimeoutMs?: number
}

interface RcSessionState {
  readonly user: string
  readonly pass: string
  readonly pid: number
  readonly rcPort: number
  readonly processHandle?: MountProcessHandle
}

interface MountRuntimeState {
  status: MountRuntimeStatus
  effectiveReadOnly: boolean
  pid: number | null
  rcPort: number | null
  statusNote: string | null
  vfsStats: MountVfsStats | null
  lastRefresh: MountRefreshStatus | null
  rcSession: RcSessionState | null
}

const VALID_CACHE_MODES = new Set<VfsCacheMode>(['off', 'minimal', 'writes', 'full'])

async function defaultFreePort(): Promise<number> {
  const { createServer } = await import('node:net')
  return await new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      srv.close(() => port ? resolve(port) : reject(new MountServiceError('MOUNT_START_FAILED')))
    })
  })
}

async function defaultRcPost(
  port: number,
  auth: { user: string; pass: string },
  method: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${auth.user}:${auth.pass}`, 'utf8').toString('base64'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload ?? {}),
      signal: AbortSignal.timeout(3500),
    })
    const text = await res.text()
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      return { ok: false, status: res.status, body: null }
    }
    if (!res.ok || !body || typeof body !== 'object' || Array.isArray(body) || (body as { error?: unknown }).error) {
      return { ok: false, status: res.status, body }
    }
    return { ok: true, status: res.status, body }
  } catch {
    return { ok: false, status: 0, body: null }
  }
}

function defaultProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function defaultGetExeName(pid: number, platform: 'win32' | 'posix'): string {
  if (platform !== 'win32') {
    try {
      return execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 1500 }).trim()
    } catch {
      return ''
    }
  }
  try {
    const koffi = require('koffi')
    const kernel32 = koffi.load('kernel32.dll')
    const OpenProcess = kernel32.func('__stdcall', 'OpenProcess', 'void *', ['uint32', 'bool', 'uint32'])
    const QueryFullProcessImageNameW = kernel32.func('__stdcall', 'QueryFullProcessImageNameW', 'bool', ['void *', 'uint32', '_Out_ str16', '_Inout_ uint32 *'])
    const CloseHandle = kernel32.func('__stdcall', 'CloseHandle', 'bool', ['void *'])
    const hProc = OpenProcess(0x1000, false, pid)
    if (!hProc) return ''
    try {
      const len = [512]
      const buf = ' '.repeat(512)
      if (QueryFullProcessImageNameW(hProc, 0, buf, len)) {
        return buf.slice(0, len[0])
      }
    } finally {
      CloseHandle(hProc)
    }
  } catch {}
  return ''
}

function defaultSpawnMount(binary: string, args: readonly string[], env: NodeJS.ProcessEnv): MountProcessHandle {
  const child: ChildProcess = spawn(binary, [...args], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
    env,
  })
  const waitSpawn = new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve())
    child.once('error', err => reject(err))
  })
  return {
    get pid() { return child.pid ?? 0 },
    waitSpawn,
    onceExit(cb) { child.once('exit', cb) },
    kill(signal) {
      try { child.kill(signal) } catch {}
    },
  }
}

export function isMountPathWithinScope(bucketPath: string, mountPrefix: string): boolean {
  const normTarget = bucketPath.replace(/^\/+|\/+$/g, '')
  const normMount = mountPrefix.replace(/^\/+|\/+$/g, '')
  if (!normMount) return true
  if (!normTarget) return false
  return normTarget === normMount || normTarget.startsWith(normMount + '/')
}

export function appLocationToMountVfsDir(appDir: string, mountPrefix: string): string {
  const normDir = appDir.replace(/^\/+|\/+$/g, '')
  const normPrefix = mountPrefix.replace(/^\/+|\/+$/g, '')
  if (!normPrefix) return normDir
  if (!normDir || normDir === normPrefix) return ''
  if (normDir.startsWith(normPrefix + '/')) return normDir.slice(normPrefix.length + 1)
  return normDir
}

export class MountService {
  readonly #platform: 'win32' | 'posix'
  readonly #isDarwin: boolean
  readonly #storePath: string
  readonly #runtimeDir: string
  readonly #configs = new Map<string, MountTargetConfig>()
  readonly #runtimes = new Map<string, MountRuntimeState>()
  readonly #locks = new Map<string, Promise<void>>()
  readonly #makeId: () => string
  readonly #nowIso: () => string
  #initialized = false

  constructor(private readonly options: MountServiceOptions) {
    this.#platform = options.platform ?? (process.platform === 'win32' ? 'win32' : 'posix')
    this.#isDarwin = this.#platform !== 'win32' && (options.hostPlatform ?? process.platform) === 'darwin'
    this.#storePath = path.join(options.userDataDir, 'workbench-mounts.json')
    this.#runtimeDir = path.join(options.userDataDir, 'workbench-mount-runtime')
    this.#makeId = options.makeId ?? randomUUID
    this.#nowIso = options.nowIso ?? (() => new Date().toISOString())
  }

  initialize(): void {
    if (this.#initialized) return
    this.#configs.clear()
    this.#runtimes.clear()
    fs.mkdirSync(this.#runtimeDir, { recursive: true })
    if (fs.existsSync(this.#storePath)) {
      const raw = fs.readFileSync(this.#storePath, 'utf8')
      const doc = JSON.parse(raw) as { schemaVersion?: number; mounts?: unknown[] }
      if (!doc || doc.schemaVersion !== 1 || !Array.isArray(doc.mounts)) {
        throw new MountServiceError('MOUNT_STORE_UNAVAILABLE')
      }
      for (const item of doc.mounts) {
        const cfg = this.#validateStoredConfig(item)
        this.#configs.set(cfg.id, cfg)
        this.#ensureRuntime(cfg)
        this.#reconcileOrphanPidOnInit(cfg)
      }
    }
    this.#initialized = true
  }

  #assertReady(): void {
    if (!this.#initialized) this.initialize()
  }

  #validateStoredConfig(raw: unknown): MountTargetConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MountServiceError('MOUNT_STORE_UNAVAILABLE')
    const rec = raw as Record<string, unknown>
    const str = (key: string, allowEmpty = false) => {
      const val = rec[key]
      if (typeof val !== 'string' || val.includes('\0') || (!allowEmpty && !val.trim())) {
        throw new MountServiceError('MOUNT_STORE_UNAVAILABLE')
      }
      return val.trim()
    }
    const mode = VALID_CACHE_MODES.has(rec.vfsCacheMode as VfsCacheMode) ? (rec.vfsCacheMode as VfsCacheMode) : 'off'
    return Object.freeze({
      id: str('id'),
      name: str('name'),
      connectionId: str('connectionId'),
      bucket: str('bucket'),
      pathPrefix: typeof rec.pathPrefix === 'string' ? rec.pathPrefix.replace(/^\/+|\/+$/g, '') : '',
      mountPoint: str('mountPoint'),
      vfsCacheMode: mode,
      cacheDir: typeof rec.cacheDir === 'string' && rec.cacheDir.trim() ? rec.cacheDir.trim() : null,
      readOnly: Boolean(rec.readOnly),
      autoMount: Boolean(rec.autoMount),
      nodeId: 'local-desktop',
      createdAt: str('createdAt'),
      updatedAt: str('updatedAt'),
    })
  }

  #persist(): void {
    fs.mkdirSync(path.dirname(this.#storePath), { recursive: true })
    const payload = JSON.stringify({
      schemaVersion: 1,
      mounts: [...this.#configs.values()],
    }, null, 2)
    const tmp = `${this.#storePath}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, payload, 'utf8')
    fs.renameSync(tmp, this.#storePath)
  }

  #ensureRuntime(cfg: MountTargetConfig): MountRuntimeState {
    let rt = this.#runtimes.get(cfg.id)
    if (!rt) {
      const trusted = this.options.resolveConnection(cfg.connectionId)
      rt = {
        status: 'unmounted',
        effectiveReadOnly: Boolean(cfg.readOnly || trusted?.config.dataReadOnly),
        pid: null,
        rcPort: null,
        statusNote: null,
        vfsStats: null,
        lastRefresh: null,
        rcSession: null,
      }
      this.#runtimes.set(cfg.id, rt)
    } else {
      const trusted = this.options.resolveConnection(cfg.connectionId)
      rt.effectiveReadOnly = Boolean(cfg.readOnly || trusted?.config.dataReadOnly)
    }
    return rt
  }

  #runtimeFile(id: string, suffix: 'pid' | 'rc' | 'log'): string {
    const stem = createHash('sha256').update(id).digest('hex').slice(0, 32)
    return path.join(this.#runtimeDir, `${stem}.${suffix}`)
  }

  #ensureEmptyConfigFile(): string {
    fs.mkdirSync(this.#runtimeDir, { recursive: true })
    const emptyConf = path.join(this.#runtimeDir, 'empty.conf')
    fs.writeFileSync(emptyConf, '', 'utf8')
    return emptyConf
  }

  #readSanitizedMountError(logFile: string, secrets: readonly string[]): string {
    try {
      if (!fs.existsSync(logFile)) return ''
      const raw = fs.readFileSync(logFile, 'utf8')
      const tail = raw.length > 8192 ? raw.slice(-8192) : raw
      const lines = tail.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const errors = lines.filter(line => /\b(CRITICAL|ERROR|FATAL)\b/i.test(line))
      const picked = (errors.length ? errors.slice(-3) : lines.slice(-3)).join(' | ')
      let sanitized = picked
      for (const secret of secrets) {
        if (secret && secret.length >= 3) {
          sanitized = sanitized.split(secret).join('<redacted>')
        }
      }
      return sanitized.length > 280 ? `${sanitized.slice(0, 277)}...` : sanitized
    } catch {
      return ''
    }
  }

  #readRuntimeInt(id: string, suffix: 'pid' | 'rc'): number | null {
    try {
      const raw = fs.readFileSync(this.#runtimeFile(id, suffix), 'utf8').trim()
      const num = Number(raw)
      return Number.isInteger(num) && num > 0 ? num : null
    } catch {
      return null
    }
  }

  #reconcileOrphanPidOnInit(cfg: MountTargetConfig): void {
    const pid = this.#readRuntimeInt(cfg.id, 'pid')
    if (!pid) return
    const alive = (this.options.isPidAlive ?? defaultProcessAlive)(pid)
    if (!alive) {
      try { fs.unlinkSync(this.#runtimeFile(cfg.id, 'pid')) } catch {}
      try { fs.unlinkSync(this.#runtimeFile(cfg.id, 'rc')) } catch {}
      return
    }
    const rt = this.#ensureRuntime(cfg)
    rt.status = 'needsAttention'
    rt.pid = pid
    rt.rcPort = this.#readRuntimeInt(cfg.id, 'rc')
    rt.statusNote = `发现残留运行进程 (PID=${pid})，因缺乏受控 RC 会话归属证明，已进入需核对状态，禁止自动强杀或清盘。`
  }

  async #withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#locks.get(id) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const chained = prev.then(() => gate)
    this.#locks.set(id, chained)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.#locks.get(id) === chained) this.#locks.delete(id)
    }
  }

  #viewFor(cfg: MountTargetConfig): MountEntryView {
    const rt = this.#ensureRuntime(cfg)
    return Object.freeze({
      config: cfg,
      status: rt.status,
      effectiveReadOnly: rt.effectiveReadOnly,
      pid: rt.pid,
      rcPort: rt.rcPort,
      statusNote: rt.statusNote,
      vfsStats: rt.vfsStats,
      lastRefresh: rt.lastRefresh,
    })
  }

  async getEnvironmentSnapshot(): Promise<MountEnvironmentSnapshot> {
    const snap = this.options.getDriveSnapshot
      ? await this.options.getDriveSnapshot()
      : await getDriveSnapshot().then(res => ({
          status: res.status,
          usedLetters: res.drives.map(d => d.mountpoint.toUpperCase()),
        }))
    const usedSet = new Set(snap.usedLetters.map(l => l.toUpperCase()))
    const availableLetters: string[] = []
    if (this.#platform === 'win32' && snap.status === 'complete') {
      for (let i = 0; i < 26; i += 1) {
        const letter = `${String.fromCharCode(65 + i)}:`
        if (!usedSet.has(letter)) availableLetters.push(letter)
      }
    }
    const targetOs: NodeJS.Platform =
      this.#platform === 'win32' ? 'win32' : (this.#isDarwin ? 'darwin' : 'linux')
    const hostDriver = detectHostFuseDriver(targetOs)
    const winfspInstalled = this.options.checkWinFsp ? this.options.checkWinFsp() : hostDriver.installed
    const defaultMountRoot =
      this.#platform === 'win32'
        ? undefined
        : (this.options.defaultMountRoot ?? path.join(os.homedir(), 'BucketMounts'))
    return Object.freeze({
      platform: this.#platform,
      driveStatus: snap.status,
      usedLetters: Object.freeze([...usedSet]),
      availableLetters: Object.freeze(availableLetters),
      winfspInstalled,
      fuseDriverLabel: this.#platform === 'win32' ? 'WinFsp' : hostDriver.label,
      ...(defaultMountRoot ? { defaultMountRoot } : {}),
      nodeId: 'local-desktop',
    })
  }

  async list(): Promise<MountListResponse> {
    this.#assertReady()
    for (const cfg of this.#configs.values()) {
      const rt = this.#ensureRuntime(cfg)
      if (rt.status === 'mounted' && rt.rcSession) {
        rt.vfsStats = await this.#queryVfsStats(rt.rcSession)
      }
    }
    const entries = [...this.#configs.values()].map(cfg => this.#viewFor(cfg))
    const environment = await this.getEnvironmentSnapshot()
    return Object.freeze({
      entries: Object.freeze(entries),
      environment,
    })
  }

  #assertConnectionScope(connectionId: string, bucket: string, pathPrefix: string): TrustedMountConnection {
    const trusted = this.options.resolveConnection(connectionId)
    if (!trusted || !trusted.config.enabled) throw new MountServiceError('CONNECTION_UNAVAILABLE')
    const scope = trusted.config.scopePolicy
    if (scope.kind === 'bucket' && scope.bucket !== bucket) {
      throw new MountServiceError('SCOPE_DENIED')
    }
    if (scope.kind === 'prefix') {
      if (scope.bucket !== bucket || !isMountPathWithinScope(pathPrefix, scope.prefix)) {
        throw new MountServiceError('SCOPE_DENIED')
      }
    }
    return trusted
  }

  #normalizeMountPoint(raw: string): string {
    const trimmed = raw.trim()
    if (this.#platform === 'win32') {
      if (!/^[A-Za-z]:$/.test(trimmed)) throw new MountServiceError('INVALID_MOUNT_REQUEST', 'Windows 挂载点必须为盘符格式（如 M:）')
      return trimmed.toUpperCase()
    }
    if (!path.isAbsolute(trimmed) || trimmed === '/') throw new MountServiceError('INVALID_MOUNT_REQUEST', '挂载点必须是有效非根绝对路径')
    return trimmed
  }

  save(raw: SaveMountRequest): MountEntryView {
    this.#assertReady()
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MountServiceError('INVALID_MOUNT_REQUEST')
    if (typeof raw.connectionId !== 'string' || !raw.connectionId.trim()) throw new MountServiceError('INVALID_MOUNT_REQUEST')
    if (typeof raw.bucket !== 'string' || !raw.bucket.trim() || raw.bucket.includes('/')) throw new MountServiceError('INVALID_MOUNT_REQUEST')
    if (typeof raw.mountPoint !== 'string' || !raw.mountPoint.trim()) throw new MountServiceError('INVALID_MOUNT_REQUEST')

    const connectionId = raw.connectionId.trim()
    const bucket = raw.bucket.trim()
    const pathPrefix = typeof raw.pathPrefix === 'string' ? raw.pathPrefix.replace(/^\/+|\/+$/g, '').trim() : ''
    if (pathPrefix.includes('..') || pathPrefix.includes('\\') || pathPrefix.includes('\0')) {
      throw new MountServiceError('INVALID_MOUNT_REQUEST')
    }
    this.#assertConnectionScope(connectionId, bucket, pathPrefix)
    const mountPoint = this.#normalizeMountPoint(raw.mountPoint)

    const cacheMode: VfsCacheMode = VALID_CACHE_MODES.has(raw.vfsCacheMode as VfsCacheMode)
      ? (raw.vfsCacheMode as VfsCacheMode)
      : 'writes'
    const cacheDir = typeof raw.cacheDir === 'string' && raw.cacheDir.trim() ? raw.cacheDir.trim() : null
    if (cacheDir && (!path.isAbsolute(cacheDir) || cacheDir.includes('..') || cacheDir.includes('\0'))) {
      throw new MountServiceError('INVALID_MOUNT_REQUEST')
    }

    const existing = raw.id ? this.#configs.get(raw.id) : undefined
    if (raw.id && !existing) throw new MountServiceError('MOUNT_NOT_FOUND')
    if (existing) {
      const rt = this.#ensureRuntime(existing)
      if (rt.status === 'mounted' || rt.status === 'mounting' || rt.status === 'unmounting') {
        throw new MountServiceError('MOUNT_BUSY', '请先卸载当前挂载后再修改配置。')
      }
    }

    for (const other of this.#configs.values()) {
      if (other.id !== raw.id && other.mountPoint.toLowerCase() === mountPoint.toLowerCase()) {
        throw new MountServiceError('MOUNT_POINT_OCCUPIED', `挂载点 ${mountPoint} 已被另一个挂载配置占用。`)
      }
    }

    const now = this.#nowIso()
    const id = existing ? existing.id : this.#makeId()
    const name = typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, 64)
      : `${bucket}${pathPrefix ? '/' + pathPrefix : ''} (${mountPoint})`

    const config: MountTargetConfig = Object.freeze({
      id,
      name,
      connectionId,
      bucket,
      pathPrefix,
      mountPoint,
      vfsCacheMode: cacheMode,
      cacheDir,
      readOnly: Boolean(raw.readOnly),
      autoMount: Boolean(raw.autoMount),
      nodeId: 'local-desktop',
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    })

    const prev = existing
    this.#configs.set(id, config)
    try {
      this.#persist()
    } catch {
      if (prev) this.#configs.set(id, prev)
      else this.#configs.delete(id)
      throw new MountServiceError('MOUNT_STORE_UNAVAILABLE')
    }
    this.#ensureRuntime(config)
    this.options.onChanged?.(id)
    return this.#viewFor(config)
  }

  remove(id: string): void {
    this.#assertReady()
    const cfg = this.#configs.get(id)
    if (!cfg) throw new MountServiceError('MOUNT_NOT_FOUND')
    const rt = this.#ensureRuntime(cfg)
    if (rt.status !== 'unmounted' && rt.status !== 'error') {
      throw new MountServiceError('MOUNT_BUSY', '活跃或需核对的挂载不可直接删除，请先安全卸载/核对。')
    }
    this.#configs.delete(id)
    this.#runtimes.delete(id)
    try {
      this.#persist()
    } catch {
      this.#configs.set(id, cfg)
      this.#runtimes.set(id, rt)
      throw new MountServiceError('MOUNT_STORE_UNAVAILABLE')
    }
    this.options.onChanged?.(id)
  }

  async mount(id: string): Promise<MountEntryView> {
    this.#assertReady()
    return await this.#withLock(id, async () => {
      const cfg = this.#configs.get(id)
      if (!cfg) throw new MountServiceError('MOUNT_NOT_FOUND')
      const rt = this.#ensureRuntime(cfg)
      if (rt.status === 'mounted') return this.#viewFor(cfg)
      if (rt.status === 'needsAttention') {
        throw new MountServiceError('MOUNT_OWNERSHIP_UNVERIFIED', rt.statusNote || undefined)
      }
      if (rt.status === 'mounting' || rt.status === 'unmounting') {
        throw new MountServiceError('MOUNT_BUSY')
      }

      const started = performance.now()
      const trusted = this.#assertConnectionScope(cfg.connectionId, cfg.bucket, cfg.pathPrefix)
      const effectiveReadOnly = Boolean(cfg.readOnly || trusted.config.dataReadOnly)
      rt.effectiveReadOnly = effectiveReadOnly

      const targetOs: NodeJS.Platform =
        this.#platform === 'win32' ? 'win32' : (this.#isDarwin ? 'darwin' : 'linux')
      const winfspOk = this.options.checkWinFsp
        ? this.options.checkWinFsp()
        : detectHostFuseDriver(targetOs).installed
      if (!winfspOk) {
        this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'WINFSP_UNAVAILABLE', started)
        throw new MountServiceError(
          'WINFSP_UNAVAILABLE',
          this.#platform === 'win32'
            ? undefined
            : (this.#isDarwin ? '未检测到 macOS 系统内置 /sbin/mount_nfs 组件' : '未检测到 Linux /dev/fuse 组件'),
        )
      }
      if (this.#platform !== 'win32') {
        try {
          if (fs.existsSync(cfg.mountPoint)) {
            const st = fs.lstatSync(cfg.mountPoint)
            if (st.isSymbolicLink() || !st.isDirectory()) {
              this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'INVALID_MOUNT_REQUEST', started)
              throw new MountServiceError('INVALID_MOUNT_REQUEST', '挂载点必须是普通文件夹，不能是文件或符号链接。')
            }
            const existingEntries = fs.readdirSync(cfg.mountPoint)
            if (existingEntries.length > 0) {
              this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'MOUNT_POINT_NOT_EMPTY', started)
              throw new MountServiceError('MOUNT_POINT_NOT_EMPTY', '目标挂载文件夹非空，已阻止挂载以防遮盖本地已有文件。')
            }
          } else {
            fs.mkdirSync(cfg.mountPoint, { recursive: true })
          }
        } catch (err) {
          if (err instanceof MountServiceError) throw err
          const msg = err instanceof Error ? err.message : '无法创建本地挂载目录'
          this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'MOUNT_START_FAILED', started)
          throw new MountServiceError('MOUNT_START_FAILED', msg)
        }
      }

      const envSnap = await this.getEnvironmentSnapshot()
      if (this.#platform === 'win32') {
        if (envSnap.driveStatus !== 'complete') {
          this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'DRIVE_DISCOVERY_UNAVAILABLE', started)
          throw new MountServiceError('DRIVE_DISCOVERY_UNAVAILABLE')
        }
        if (envSnap.usedLetters.includes(cfg.mountPoint.toUpperCase())) {
          this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'MOUNT_POINT_OCCUPIED', started)
          throw new MountServiceError('MOUNT_POINT_OCCUPIED', `盘符 ${cfg.mountPoint} 已被占用，拒绝强制清盘。`)
        }
      }

      const binary = await this.options.resolveRcloneBinary()
      if (!binary) {
        this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'RCLONE_UNAVAILABLE', started)
        throw new MountServiceError('RCLONE_UNAVAILABLE')
      }

      rt.status = 'mounting'
      rt.statusNote = null
      this.options.onChanged?.(id)

      const rcPort = await (this.options.allocatePort ?? defaultFreePort)()
      const rcUser = 'bvmount'
      const rcPass = randomBytes(24).toString('base64url')
      const rcCall = this.options.rcPost ?? defaultRcPost
      const pidFile = this.#runtimeFile(id, 'pid')
      const rcFile = this.#runtimeFile(id, 'rc')
      const logFile = this.#runtimeFile(id, 'log')
      const emptyConf = this.#ensureEmptyConfigFile()
      try { fs.unlinkSync(logFile) } catch {}
      const endpointUrl = trusted.config.publicConfig.endpoint.includes('://')
        ? trusted.config.publicConfig.endpoint
        : `${trusted.config.publicConfig.useSSL === false ? 'http' : 'https'}://${trusted.config.publicConfig.endpoint}`

      const mountEnv: NodeJS.ProcessEnv = {
        ...process.env,
        RCLONE_CONFIG: emptyConf,
        RCLONE_CONFIG_BVMOUNT_TYPE: 's3',
        RCLONE_CONFIG_BVMOUNT_PROVIDER: trusted.config.publicConfig.s3Provider || 'Other',
        RCLONE_CONFIG_BVMOUNT_ENV_AUTH: 'false',
        RCLONE_CONFIG_BVMOUNT_ACCESS_KEY_ID: trusted.accessKeyId,
        RCLONE_CONFIG_BVMOUNT_SECRET_ACCESS_KEY: trusted.accessKeySecret,
        RCLONE_CONFIG_BVMOUNT_ENDPOINT: endpointUrl,
        RCLONE_CONFIG_BVMOUNT_REGION: trusted.config.publicConfig.region || 'us-east-1',
        RCLONE_CONFIG_BVMOUNT_FORCE_PATH_STYLE: (trusted.config.publicConfig.pathStyle ?? true) ? 'true' : 'false',
      }

      const remotePath = cfg.pathPrefix ? `BVMOUNT:${cfg.bucket}/${cfg.pathPrefix}` : `BVMOUNT:${cfg.bucket}`
      const volname = `${cfg.name}_${cfg.bucket}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 32)
      const mountSubcommand = this.#isDarwin ? 'nfsmount' : 'mount'
      const effectiveCacheMode: VfsCacheMode =
        this.#isDarwin && !effectiveReadOnly && cfg.vfsCacheMode === 'off'
          ? 'writes'
          : cfg.vfsCacheMode
      const args: string[] = [
        mountSubcommand, remotePath, cfg.mountPoint,
        '--config', emptyConf,
        '--log-file', logFile, '--log-level', 'INFO',
        '--s3-chunk-size', trusted.config.publicConfig.advancedConfig?.chunkSize || '64Mi',
        '--contimeout', '5s', '--timeout', '30s', '--low-level-retries', '3',
        '--volname', volname,
        '--dir-cache-time', '10m',
        '--rc', `--rc-user=${rcUser}`, `--rc-pass=${rcPass}`, `--rc-addr=127.0.0.1:${rcPort}`,
      ]
      if (effectiveReadOnly) args.push('--read-only')
      if (effectiveCacheMode !== 'off') {
        args.push('--vfs-cache-mode', effectiveCacheMode, '--vfs-cache-max-age', '5m')
        if (cfg.cacheDir) args.push('--cache-dir', cfg.cacheDir)
      }

      const spawnFn = this.options.spawnMount ?? defaultSpawnMount
      let handle: MountProcessHandle
      try {
        handle = spawnFn(binary, args, mountEnv)
        await handle.waitSpawn
      } catch (err) {
        rt.status = 'error'
        rt.statusNote = err instanceof Error ? err.message : 'rclone mount 启动失败'
        this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'MOUNT_START_FAILED', started)
        this.options.onChanged?.(id)
        throw new MountServiceError('MOUNT_START_FAILED', rt.statusNote)
      }

      const pid = handle.pid
      fs.writeFileSync(pidFile, String(pid), 'utf8')
      fs.writeFileSync(rcFile, String(rcPort), 'utf8')
      const session: RcSessionState = { user: rcUser, pass: rcPass, pid, rcPort, processHandle: handle }
      rt.rcSession = session
      rt.pid = pid
      rt.rcPort = rcPort
      let earlyExitNote: string | null = null

      handle.onceExit((code, signal) => {
        if (rt.rcSession !== session) return
        earlyExitNote = `挂载进程提前退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
        rt.rcSession = null
        rt.pid = null
        rt.rcPort = null
        rt.vfsStats = null
        try { fs.unlinkSync(pidFile) } catch {}
        try { fs.unlinkSync(rcFile) } catch {}
        if (rt.status === 'mounted' || rt.status === 'mounting') {
          rt.status = 'error'
          rt.statusNote = earlyExitNote
          this.options.onChanged?.(id)
        }
      })

      const maxAttempts = this.options.mountPollAttempts ?? 60
      const pollDelay = this.options.mountPollDelayMs ?? 300
      let ready = false
      for (let i = 0; i < maxAttempts; i += 1) {
        if (earlyExitNote !== null || rt.rcSession !== session) break
        const accessible = this.options.isPathAccessible
          ? this.options.isPathAccessible(cfg.mountPoint)
          : this.#defaultPathAccessible(cfg.mountPoint)
        if (accessible) {
          const ping = await rcCall(rcPort, { user: rcUser, pass: rcPass }, 'core/version', {})
          if (ping.ok) {
            ready = true
            break
          }
        }
        if (earlyExitNote !== null || rt.rcSession !== session) break
        await new Promise(resolve => setTimeout(resolve, pollDelay))
      }

      if (!ready) {
        await this.#stopOwnedProcess(id, rt)
        const logDetail = this.#readSanitizedMountError(logFile, [trusted.accessKeyId, trusted.accessKeySecret, rcPass])
        const detail = logDetail || earlyExitNote || '挂载超时或 RC 控制端点无响应'
        rt.status = 'error'
        rt.statusNote = detail
        this.#emitTelemetry('mount.start', 'failed', cfg.connectionId, 'MOUNT_START_FAILED', started)
        this.options.onChanged?.(id)
        throw new MountServiceError('MOUNT_START_FAILED', detail)
      }

      rt.status = 'mounted'
      rt.statusNote = null
      rt.vfsStats = await this.#queryVfsStats(session)
      this.#emitTelemetry('mount.start', 'succeeded', cfg.connectionId, null, started)
      this.options.onChanged?.(id)
      return this.#viewFor(cfg)
    })
  }

  async unmount(id: string, opts: { confirmDiscardDirty?: boolean } = {}): Promise<MountEntryView> {
    this.#assertReady()
    return await this.#withLock(id, async () => {
      const cfg = this.#configs.get(id)
      if (!cfg) throw new MountServiceError('MOUNT_NOT_FOUND')
      const rt = this.#ensureRuntime(cfg)
      const started = performance.now()

      if (rt.status === 'needsAttention') {
        throw new MountServiceError('MOUNT_OWNERSHIP_UNVERIFIED', rt.statusNote || undefined)
      }
      if (rt.status === 'unmounted') return this.#viewFor(cfg)

      if (rt.rcSession) {
        const stats = await this.#queryVfsStats(rt.rcSession)
        rt.vfsStats = stats
        if (stats && (stats.uploadsInProgress > 0 || stats.uploadsQueued > 0) && !opts.confirmDiscardDirty) {
          this.#emitTelemetry('mount.unmount', 'failed', cfg.connectionId, 'MOUNT_HAS_DIRTY_UPLOADS', started)
          throw new MountServiceError(
            'MOUNT_HAS_DIRTY_UPLOADS',
            `尚有待上传 VFS 缓存（进行中 ${stats.uploadsInProgress} / 队列中 ${stats.uploadsQueued}），为防止丢失未上传内容已阻止卸载。`,
          )
        }
      }

      rt.status = 'unmounting'
      this.options.onChanged?.(id)

      const stopped = await this.#stopOwnedProcess(id, rt, cfg.mountPoint)
      if (!stopped) {
        rt.status = 'needsAttention'
        rt.statusNote = '进程归属未通过 core/pid 与可执行名校验，拒绝强杀未知进程。'
        this.#emitTelemetry('mount.unmount', 'failed', cfg.connectionId, 'MOUNT_OWNERSHIP_UNVERIFIED', started)
        this.options.onChanged?.(id)
        throw new MountServiceError('MOUNT_OWNERSHIP_UNVERIFIED', rt.statusNote)
      }

      rt.status = 'unmounted'
      rt.pid = null
      rt.rcPort = null
      rt.vfsStats = null
      rt.statusNote = null
      this.#emitTelemetry('mount.unmount', 'succeeded', cfg.connectionId, null, started)
      this.options.onChanged?.(id)
      return this.#viewFor(cfg)
    })
  }

  async refreshVfs(id: string, dir = ''): Promise<MountEntryView> {
    this.#assertReady()
    const cfg = this.#configs.get(id)
    if (!cfg) throw new MountServiceError('MOUNT_NOT_FOUND')
    const rt = this.#ensureRuntime(cfg)
    if (rt.status !== 'mounted' || !rt.rcSession) {
      throw new MountServiceError('MOUNT_NOT_ACTIVE', '仅已挂载目标可刷新 VFS 缓存。')
    }
    await this.#refreshMountTarget(cfg, rt, dir)
    this.options.onChanged?.(id)
    return this.#viewFor(cfg)
  }

  /**
   * 写入或传输完成后仅刷新作用域匹配的已挂载目标 VFS；刷新失败仅独立记录日志/诊断，绝不影响上游写操作结论 (AT-036)。
   */
  async notifyS3LocationChanged(connectionId: string, bucket: string, appPrefix: string): Promise<void> {
    if (!this.#initialized) return
    for (const cfg of this.#configs.values()) {
      if (cfg.connectionId !== connectionId || cfg.bucket !== bucket) continue
      const rt = this.#ensureRuntime(cfg)
      if (rt.status !== 'mounted' || !rt.rcSession) continue
      if (!isMountPathWithinScope(appPrefix, cfg.pathPrefix)) continue
      try {
        await this.#refreshMountTarget(cfg, rt, appPrefix)
      } catch {}
    }
  }

  onConnectionChanged(connectionId: string): void {
    if (!this.#initialized) return
    const trusted = this.options.resolveConnection(connectionId)
    for (const cfg of this.#configs.values()) {
      if (cfg.connectionId !== connectionId) continue
      const rt = this.#ensureRuntime(cfg)
      if (rt.status === 'mounted' && trusted) {
        const nextRo = Boolean(cfg.readOnly || trusted.config.dataReadOnly)
        if (nextRo !== rt.effectiveReadOnly || !trusted.config.enabled) {
          rt.statusNote = !trusted.config.enabled
            ? '连接已被停用，请及时卸载该挂载。'
            : '连接权限策略已变更，重新挂载后生效。'
          this.options.onChanged?.(cfg.id)
        }
      }
    }
  }

  activeMountCount(): number {
    let count = 0
    for (const rt of this.#runtimes.values()) {
      if (rt.status === 'mounted' || rt.status === 'mounting') count += 1
    }
    return count
  }

  async shutdown(): Promise<void> {
    if (!this.#initialized) return
    for (const cfg of this.#configs.values()) {
      const rt = this.#ensureRuntime(cfg)
      if (rt.status !== 'mounted' || !rt.rcSession) continue
      try {
        const stats = await this.#queryVfsStats(rt.rcSession)
        if (stats && (stats.uploadsInProgress > 0 || stats.uploadsQueued > 0)) {
          this.#emitTelemetry('mount.shutdown', 'failed', cfg.connectionId, 'MOUNT_HAS_DIRTY_UPLOADS')
          continue
        }
        await this.unmount(cfg.id)
      } catch {}
    }
  }

  async #refreshMountTarget(cfg: MountTargetConfig, rt: MountRuntimeState, appDir: string): Promise<void> {
    if (!rt.rcSession) return
    const started = performance.now()
    const vfsDir = appLocationToMountVfsDir(appDir, cfg.pathPrefix)
    const rcCall = this.options.rcPost ?? defaultRcPost
    const auth = { user: rt.rcSession.user, pass: rt.rcSession.pass }
    const forgetParams: Record<string, unknown> = vfsDir ? { dir: vfsDir } : {}
    const refreshParams: Record<string, unknown> = { recursive: 'true', ...(vfsDir ? { dir: vfsDir } : {}) }

    const forgetRes = await rcCall(rt.rcSession.rcPort, auth, 'vfs/forget', forgetParams)
    const refreshRes = await rcCall(rt.rcSession.rcPort, auth, 'vfs/refresh', refreshParams)
    const ok = forgetRes.ok && refreshRes.ok
    rt.lastRefresh = Object.freeze({
      at: this.#nowIso(),
      dir: vfsDir || '/',
      ok,
      message: ok ? 'VFS 目录缓存已刷新' : 'VFS 刷新请求失败（不影响远端写入结果）',
    })
    this.#emitTelemetry('mount.vfsRefresh', ok ? 'succeeded' : 'failed', cfg.connectionId, ok ? null : 'VFS_REFRESH_FAILED', started)
  }

  async #queryVfsStats(session: RcSessionState): Promise<MountVfsStats | null> {
    const rcCall = this.options.rcPost ?? defaultRcPost
    const res = await rcCall(session.rcPort, { user: session.user, pass: session.pass }, 'vfs/stats', {})
    if (!res.ok || !res.body || typeof res.body !== 'object') return null
    const body = res.body as { diskCache?: { uploadsInProgress?: unknown; uploadsQueued?: unknown; bytesUsed?: unknown; files?: unknown } }
    const dc = body.diskCache
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
    return Object.freeze({
      uploadsInProgress: num(dc?.uploadsInProgress),
      uploadsQueued: num(dc?.uploadsQueued),
      bytesUsed: num(dc?.bytesUsed),
      diskCacheFiles: num(dc?.files),
    })
  }

  async #stopOwnedProcess(id: string, rt: MountRuntimeState, mountPoint?: string): Promise<boolean> {
    const pidFile = this.#runtimeFile(id, 'pid')
    const rcFile = this.#runtimeFile(id, 'rc')
    const session = rt.rcSession
    const pid = rt.pid ?? this.#readRuntimeInt(id, 'pid')
    const aliveFn = this.options.isPidAlive ?? defaultProcessAlive

    if (!pid || !aliveFn(pid)) {
      rt.rcSession = null
      try { fs.unlinkSync(pidFile) } catch {}
      try { fs.unlinkSync(rcFile) } catch {}
      return true
    }

    if (!session || session.pid !== pid) return false

    if (this.options.getExeNameForPid || !session.processHandle) {
      const exe = (this.options.getExeNameForPid ?? (p => defaultGetExeName(p, this.#platform)))(pid).toLowerCase()
      if (!exe || (!exe.includes('rclone') && !exe.endsWith('rclone.exe'))) {
        return false
      }
    }

    const rcCall = this.options.rcPost ?? defaultRcPost
    const auth = { user: session.user, pass: session.pass }
    const pidCheck = await rcCall(session.rcPort, auth, 'core/pid', {})
    const bodyPid = pidCheck.body && typeof pidCheck.body === 'object' ? (pidCheck.body as { pid?: unknown }).pid : undefined
    if (!pidCheck.ok || bodyPid !== pid) {
      return false
    }

    if (mountPoint) {
      await rcCall(session.rcPort, auth, 'mount/unmount', { mountPoint })
    }
    await rcCall(session.rcPort, auth, 'core/quit', {})

    const graceDeadline = Date.now() + (this.options.unmountGraceTimeoutMs ?? (this.#isDarwin ? 4000 : 2500))
    while (aliveFn(pid) && Date.now() < graceDeadline) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    if (aliveFn(pid)) {
      session.processHandle?.kill('SIGTERM')
      const killDeadline = Date.now() + (this.#isDarwin ? 1200 : 400)
      while (aliveFn(pid) && Date.now() < killDeadline) {
        await new Promise(resolve => setTimeout(resolve, 40))
      }
    }
    if (mountPoint && this.#platform !== 'win32' && !this.options.isPathAccessible) {
      const detachDeadline = Date.now() + 1500
      while (this.#isPosixMountAttached(mountPoint) && Date.now() < detachDeadline) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }

    rt.rcSession = null
    try { fs.unlinkSync(pidFile) } catch {}
    try { fs.unlinkSync(rcFile) } catch {}
    return true
  }

  #isPosixMountAttached(mountPoint: string): boolean {
    try {
      const resolved = path.resolve(mountPoint)
      const parent = path.dirname(resolved)
      if (resolved === parent) return false
      return fs.statSync(resolved).dev !== fs.statSync(parent).dev
    } catch {
      return false
    }
  }

  #defaultPathAccessible(mountPoint: string): boolean {
    try {
      const target = this.#platform === 'win32' && /^[A-Za-z]:$/.test(mountPoint) ? `${mountPoint}\\` : mountPoint
      if (this.#platform !== 'win32' && !this.#isPosixMountAttached(target)) {
        return false
      }
      fs.accessSync(target)
      fs.readdirSync(target)
      return true
    } catch {
      return false
    }
  }

  #emitTelemetry(operation: string, status: 'succeeded' | 'failed', connectionId: string | null, errorCode: string | null, startedAt?: number): void {
    try {
      this.options.onTelemetry?.({
        operation,
        status,
        connectionId,
        errorCode,
        durationMs: startedAt !== undefined ? Math.round(performance.now() - startedAt) : null,
      })
    } catch {}
  }
}
