import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

import type { LocalRootEntriesPage, LocalRootEntryView, LocalRootPreviewFileView, SessionGrantSelection, SessionLocalGrantView } from '../../common/storage-workbench/local-root-ipc'
import type { SessionLocalGrantSpec } from '../../common/storage-workbench/copy-spec'

export interface LocalRoot {
  readonly id: string
  readonly path: string
  readonly label: string
  readonly addedAt: number
  readonly verifiedAt: number
  readonly readable: boolean
  readonly writable: boolean
}

export interface LocalRootSnapshot {
  readonly generation: number
  readonly platform: string
  readonly takenAt: number
  readonly roots: readonly LocalRoot[]
  readonly defaultDownloadDir: string | null
}

export class LocalRootError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'LocalRootError'
  }
}

const fail = (code: string): never => { throw new LocalRootError(code) }

export interface LocalRootPersistence {
  read(): string | null
  write(content: string): void
}

export function createLocalRootPersistence(directory: string): LocalRootPersistence {
  const filename = path.join(directory, 'workbench-local-roots.json')
  return {
    read() {
      try {
        if (fs.statSync(filename).size > 256 * 1024) throw new Error()
        return fs.readFileSync(filename, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new LocalRootError('LOCAL_ROOT_STORE_UNAVAILABLE')
      }
    },
    write(content) {
      const temporary = filename + '.' + randomUUID() + '.tmp'
      try {
        fs.mkdirSync(directory, { recursive: true })
        const descriptor = fs.openSync(temporary, 'wx', 0o600)
        try { fs.writeFileSync(descriptor, content, 'utf8'); fs.fsyncSync(descriptor) }
        finally { fs.closeSync(descriptor) }
        fs.renameSync(temporary, filename)
      } catch { throw new LocalRootError('LOCAL_ROOT_STORE_WRITE_FAILED') }
      finally { try { fs.unlinkSync(temporary) } catch {} }
    },
  }
}

interface RootProbe {
  stat(target: string): { isDirectory(): boolean; size?: number; mtimeMs?: number; mtime?: Date }
  access(target: string, mode: number): void
  realpath(target: string): string
  readdir?(target: string): readonly fs.Dirent[]
}

const defaultProbe: RootProbe = {
  stat: target => fs.statSync(target),
  access: (target, mode) => fs.accessSync(target, mode),
  realpath: target => fs.realpathSync.native(target),
  readdir: target => fs.readdirSync(target, { withFileTypes: true }),
}

interface ListCursorState {
  readonly generation: number
  readonly rootId: string
  readonly relativePath: string
  readonly offset: number
}

interface SessionGrantInternal {
  readonly view: SessionLocalGrantView
  readonly spec: SessionLocalGrantSpec
}

export class LocalRootRegistry {
  readonly #roots = new Map<string, LocalRoot>()
  readonly #listCursors = new Map<string, ListCursorState>()
  readonly #sessionGrants = new Map<string, SessionGrantInternal>()
  #defaultDownloadDir: string | null = null
  #generation = 0
  #initialized = false

  constructor(private readonly persistence: LocalRootPersistence,
    private readonly probe: RootProbe = defaultProbe,
    private readonly makeId: () => string = randomUUID) {}

  initialize(): void {
    if (this.#initialized) return
    const content = this.persistence.read()
    if (content !== null) {
      let document: unknown
      try { document = JSON.parse(content) } catch { fail('LOCAL_ROOT_STORE_UNAVAILABLE') }
      const value = document as { schemaVersion?: unknown; roots?: unknown; defaultDownloadDir?: unknown }
      if (value?.schemaVersion !== 1 || !Array.isArray(value.roots) || value.roots.length > 64) {
        fail('LOCAL_ROOT_STORE_UNAVAILABLE')
      }
      if (value.defaultDownloadDir !== undefined && value.defaultDownloadDir !== null) {
        const storedDir = value.defaultDownloadDir
        if (
          typeof storedDir !== 'string' ||
          !storedDir ||
          storedDir.includes('\0') ||
          !this.#isAbsoluteCandidate(storedDir)
        ) {
          return fail('LOCAL_ROOT_STORE_UNAVAILABLE')
        }
        this.#defaultDownloadDir = storedDir
      }
      for (const input of value.roots as unknown[]) {
        const root = this.#validateStored(input)
        if (this.#roots.has(root.id)) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
        this.#roots.set(root.id, root)
      }
      this.#generation += 1
    }
    this.#initialized = true
  }

  #validateStored(input: unknown): LocalRoot {
    const value = input as Record<string, unknown>
    if (!value || typeof value !== 'object') fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    for (const key of ['id', 'path', 'label'] as const) {
      if (typeof value[key] !== 'string' || !value[key] || (value[key] as string).includes('\0')) {
        fail('LOCAL_ROOT_STORE_UNAVAILABLE')
      }
    }
    for (const key of ['addedAt', 'verifiedAt'] as const) {
      if (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key])) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    }
    if (typeof value.readable !== 'boolean' || typeof value.writable !== 'boolean') fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    if (!this.#isAbsoluteCandidate(value.path as string)) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    return Object.freeze({ id: value.id as string, path: value.path as string, label: value.label as string,
      addedAt: value.addedAt as number, verifiedAt: value.verifiedAt as number,
      readable: value.readable as boolean, writable: value.writable as boolean })
  }

  #isAbsoluteCandidate(candidate: string): boolean {
    if (candidate.startsWith('\\\\') || candidate.startsWith('//')) return false
    if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/.test(candidate)
    return candidate.startsWith('/')
  }

  add(input: unknown): LocalRoot {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    const value = input as { path?: unknown; label?: unknown }
    const raw = value?.path
    if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0') || raw.length > 4096) fail('INVALID_LOCAL_ROOT')
    const candidate = raw as string
    const label = typeof value.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 120) : ''
    if (!this.#isAbsoluteCandidate(candidate)) fail('INVALID_LOCAL_ROOT')
    if (this.#roots.size >= 64) fail('LOCAL_ROOT_LIMIT')
    const normalized = path.normalize(candidate)
    let resolved = ''
    try { resolved = this.probe.realpath(normalized) }
    catch { fail('LOCAL_ROOT_NOT_FOUND') }
    let isDirectory = false
    try { isDirectory = this.probe.stat(resolved).isDirectory() } catch { fail('LOCAL_ROOT_NOT_FOUND') }
    if (!isDirectory) fail('LOCAL_ROOT_NOT_DIRECTORY')
    let readable = false
    let writable = false
    try { this.probe.access(resolved, fs.constants.R_OK); readable = true } catch {}
    try { this.probe.access(resolved, fs.constants.W_OK); writable = true } catch {}
    if (!readable && !writable) fail('LOCAL_ROOT_ACCESS_DENIED')
    for (const existing of this.#roots.values()) {
      if (this.#sameOrNested(existing.path, resolved)) fail('LOCAL_ROOT_OVERLAP')
    }
    const now = Date.now()
    const root = Object.freeze({ id: this.makeId(), path: resolved,
      label: label || path.basename(resolved) || resolved, addedAt: now, verifiedAt: now, readable, writable })
    const next = new Map(this.#roots)
    next.set(root.id, root)
    this.#persist(next)
    this.#roots.clear()
    for (const [id, item] of next) this.#roots.set(id, item)
    this.#generation += 1
    return root
  }

  #sameOrNested(left: string, right: string): boolean {
    const a = path.resolve(left)
    const b = path.resolve(right)
    const relative = path.relative(a, b)
    const reverse = path.relative(b, a)
    const inside = (value: string) => value === '' || (!path.isAbsolute(value) && value !== '..' && !value.startsWith('..' + path.sep))
    return inside(relative) || inside(reverse)
  }

  #isInside(rootPath: string, candidatePath: string): boolean {
    const relative = path.relative(path.resolve(rootPath), path.resolve(candidatePath))
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
  }

  #normalizeRelativePath(raw: unknown): string {
    if (typeof raw !== 'string' || raw.includes('\0') || raw.length > 4096) fail('INVALID_LOCAL_ROOT')
    const value = raw as string
    if (value === '') return ''
    if (value.startsWith('/') || value.startsWith('\\') || value.startsWith('\\\\') || /^[A-Za-z]:/.test(value)) {
      fail('INVALID_LOCAL_ROOT')
    }
    const trimmed = value.endsWith('/') || value.endsWith('\\') ? value.slice(0, -1) : value
    if (!trimmed) fail('INVALID_LOCAL_ROOT')
    const segments = trimmed.split(/[\\/]/)
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) fail('INVALID_LOCAL_ROOT')
    return segments.join('/') + '/'
  }

  listEntries(input: unknown): LocalRootEntriesPage {
    if (!this.#initialized) return fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('INVALID_LOCAL_ROOT')
    const rawInput = input as Record<string, unknown>
    const allowedKeys = ['rootId', 'relativePath', 'cursor', 'pageSize']
    if (Object.keys(rawInput).some(key => !allowedKeys.includes(key))) return fail('INVALID_LOCAL_ROOT')
    const rootId = rawInput.rootId
    if (typeof rootId !== 'string' || !rootId || rootId.includes('\0')) return fail('INVALID_LOCAL_ROOT')
    const existing = this.#roots.get(rootId)
    if (!existing) return fail('LOCAL_ROOT_NOT_FOUND')
    const relativePath = this.#normalizeRelativePath(rawInput.relativePath)
    const pageSize = rawInput.pageSize
    if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
      return fail('INVALID_LOCAL_ROOT')
    }
    const cursor = rawInput.cursor
    if (cursor !== null && (typeof cursor !== 'string' || !cursor)) return fail('LOCAL_ROOT_INVALID_CURSOR')
    let offset = 0
    if (cursor !== null) {
      const state = this.#listCursors.get(cursor)
      if (!state || state.generation !== this.#generation || state.rootId !== existing.id || state.relativePath !== relativePath) {
        return fail('LOCAL_ROOT_INVALID_CURSOR')
      }
      offset = state.offset
    }
    let rootReal = ''
    try { rootReal = this.probe.realpath(existing.path) } catch { return fail('LOCAL_ROOT_NOT_FOUND') }
    const segments = relativePath ? relativePath.slice(0, -1).split('/') : []
    const candidate = segments.length ? path.join(rootReal, ...segments) : rootReal
    let targetReal = ''
    try { targetReal = this.probe.realpath(candidate) } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      return fail(code === 'EACCES' || code === 'EPERM' ? 'LOCAL_ROOT_ACCESS_DENIED' : 'LOCAL_ROOT_NOT_FOUND')
    }
    if (!this.#isInside(rootReal, targetReal)) return fail('LOCAL_ROOT_OUTSIDE_SCOPE')
    let targetStat: { isDirectory(): boolean }
    try { targetStat = this.probe.stat(targetReal) } catch { return fail('LOCAL_ROOT_NOT_FOUND') }
    if (!targetStat.isDirectory()) return fail('LOCAL_ROOT_NOT_DIRECTORY')
    try { this.probe.access(targetReal, fs.constants.R_OK) } catch { return fail('LOCAL_ROOT_ACCESS_DENIED') }
    let dirents: readonly fs.Dirent[]
    try {
      dirents = this.probe.readdir ? this.probe.readdir(targetReal) : fs.readdirSync(targetReal, { withFileTypes: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') return fail('LOCAL_ROOT_NOT_FOUND')
      if (code === 'ENOTDIR') return fail('LOCAL_ROOT_NOT_DIRECTORY')
      return fail('LOCAL_ROOT_ACCESS_DENIED')
    }
    interface CandidateEntry {
      readonly name: string
      readonly entryPath: string
      readonly isDir: boolean
      readonly statInfo: { isDirectory(): boolean; size?: number; mtimeMs?: number; mtime?: Date } | null
    }
    const candidates: CandidateEntry[] = []
    for (const dirent of dirents) {
      const name = dirent.name
      if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) continue
      const entryPath = path.join(targetReal, name)
      let isDir = dirent.isDirectory()
      let isFile = dirent.isFile()
      let statInfo: { isDirectory(): boolean; size?: number; mtimeMs?: number; mtime?: Date } | null = null
      if (dirent.isSymbolicLink()) {
        try {
          const resolvedEntry = this.probe.realpath(entryPath)
          if (!this.#isInside(rootReal, resolvedEntry)) continue
          statInfo = this.probe.stat(resolvedEntry)
          isDir = statInfo.isDirectory()
          isFile = !isDir
        } catch { continue }
      }
      if (!isDir && !isFile) continue
      candidates.push({ name, entryPath, isDir, statInfo })
    }
    candidates.sort((left, right) => {
      const leftDir = left.isDir ? 0 : 1
      const rightDir = right.isDir ? 0 : 1
      if (leftDir !== rightDir) return leftDir - rightDir
      return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
    })
    if (cursor !== null) this.#listCursors.delete(cursor)
    const slice: LocalRootEntryView[] = []
    let idx = offset
    while (idx < candidates.length && slice.length < pageSize) {
      const item = candidates[idx]
      idx += 1
      if (item.isDir) {
        slice.push(Object.freeze({ name: item.name, relativePath: relativePath + item.name + '/', type: 'directory' as const }))
        continue
      }
      let statInfo = item.statInfo
      if (!statInfo) {
        try { statInfo = this.probe.stat(item.entryPath) } catch { continue }
      }
      const size = typeof statInfo.size === 'number' && Number.isFinite(statInfo.size) && statInfo.size >= 0 ? statInfo.size : 0
      const mtimeMs = typeof statInfo.mtimeMs === 'number' && Number.isFinite(statInfo.mtimeMs)
        ? statInfo.mtimeMs
        : statInfo.mtime instanceof Date ? statInfo.mtime.getTime() : undefined
      slice.push(Object.freeze({
        name: item.name,
        relativePath: relativePath + item.name,
        size,
        ...(mtimeMs !== undefined ? { lastModified: new Date(mtimeMs).toISOString() } : {}),
      }))
    }
    let nextCursor: string | null = null
    if (idx < candidates.length) {
      nextCursor = this.makeId()
      this.#listCursors.set(nextCursor, { generation: this.#generation, rootId: existing.id, relativePath, offset: idx })
      if (this.#listCursors.size > 64) this.#listCursors.delete(this.#listCursors.keys().next().value!)
    }
    return Object.freeze({ generation: this.#generation, entries: Object.freeze(slice), nextCursor })
  }

  resolvePreviewFile(input: unknown): LocalRootPreviewFileView {
    if (!this.#initialized) return fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('INVALID_LOCAL_ROOT')
    const rawInput = input as Record<string, unknown>
    const allowedKeys = ['rootId', 'relativePath']
    if (Object.keys(rawInput).some(key => !allowedKeys.includes(key))) return fail('INVALID_LOCAL_ROOT')
    const rootId = rawInput.rootId
    if (typeof rootId !== 'string' || !rootId || rootId.includes('\0')) return fail('INVALID_LOCAL_ROOT')
    const existing = this.#roots.get(rootId)
    if (!existing) return fail('LOCAL_ROOT_NOT_FOUND')
    const rawRelative = rawInput.relativePath
    if (typeof rawRelative !== 'string' || !rawRelative || rawRelative.endsWith('/') || rawRelative.endsWith('\\')) {
      return fail('INVALID_LOCAL_ROOT')
    }
    const normalizedPrefix = this.#normalizeRelativePath(rawRelative)
    const relativeSegments = normalizedPrefix.slice(0, -1).split('/')
    let rootReal = ''
    try { rootReal = this.probe.realpath(existing.path) } catch { return fail('LOCAL_ROOT_NOT_FOUND') }
    const candidate = path.join(rootReal, ...relativeSegments)
    let fileReal = ''
    try { fileReal = this.probe.realpath(candidate) } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      return fail(code === 'EACCES' || code === 'EPERM' ? 'LOCAL_ROOT_ACCESS_DENIED' : 'LOCAL_ROOT_NOT_FOUND')
    }
    if (!this.#isInside(rootReal, fileReal)) return fail('LOCAL_ROOT_OUTSIDE_SCOPE')
    let fileStat: { isDirectory(): boolean; size?: number }
    try { fileStat = this.probe.stat(fileReal) } catch { return fail('LOCAL_ROOT_NOT_FOUND') }
    if (fileStat.isDirectory()) return fail('INVALID_LOCAL_ROOT')
    try { this.probe.access(fileReal, fs.constants.R_OK) } catch { return fail('LOCAL_ROOT_ACCESS_DENIED') }
    const size = typeof fileStat.size === 'number' && Number.isFinite(fileStat.size) && fileStat.size >= 0 ? fileStat.size : 0
    return Object.freeze({
      name: path.basename(fileReal),
      fileUrl: pathToFileURL(fileReal).href,
      size,
    })
  }

  remove(input: unknown): void {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    const value = input as { id?: unknown }
    const id = value?.id
    if (typeof id !== 'string' || !this.#roots.has(id)) fail('LOCAL_ROOT_NOT_FOUND')
    const next = new Map(this.#roots)
    next.delete(id as string)
    this.#persist(next)
    this.#roots.clear()
    for (const [id, item] of next) this.#roots.set(id, item)
    this.#generation += 1
  }

  verify(input: unknown): LocalRoot {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    const value = input as { id?: unknown }
    const id = value?.id
    if (typeof id !== 'string' || !this.#roots.has(id)) fail('LOCAL_ROOT_NOT_FOUND')
    const existing = this.#roots.get(id as string)!
    let readable = false
    let writable = false
    let available = true
    try {
      if (!this.probe.stat(existing.path).isDirectory()) available = false
    } catch { available = false }
    if (available) {
      try { this.probe.access(existing.path, fs.constants.R_OK); readable = true } catch {}
      try { this.probe.access(existing.path, fs.constants.W_OK); writable = true } catch {}
    }
    const updated = Object.freeze({ ...existing, verifiedAt: Date.now(), readable, writable })
    const next = new Map(this.#roots)
    next.set(updated.id, updated)
    this.#persist(next)
    this.#roots.clear()
    for (const [id, item] of next) this.#roots.set(id, item)
    this.#generation += 1
    return updated
  }

  snapshot(): LocalRootSnapshot {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    return Object.freeze({
      generation: this.#generation,
      platform: process.platform,
      takenAt: Date.now(),
      roots: Object.freeze([...this.#roots.values()]),
      defaultDownloadDir: this.#defaultDownloadDir,
    })
  }

  setDefaultDownloadDir(input: unknown): string | null {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_LOCAL_ROOT')
    const raw = (input as { path?: unknown }).path
    if (raw === null || (typeof raw === 'string' && !raw.trim())) {
      this.#persist(this.#roots, null)
      this.#defaultDownloadDir = null
      this.#generation += 1
      return null
    }
    if (typeof raw !== 'string' || raw.includes('\0') || raw.length > 4096) return fail('INVALID_LOCAL_ROOT')
    if (!this.#isAbsoluteCandidate(raw)) return fail('INVALID_LOCAL_ROOT')
    const normalized = path.normalize(raw)
    let resolved = ''
    try { resolved = this.probe.realpath(normalized) } catch { fail('LOCAL_ROOT_NOT_FOUND') }
    if (path.parse(path.normalize(resolved)).root.toLowerCase() === path.normalize(resolved).toLowerCase()) {
      fail('INVALID_LOCAL_ROOT')
    }
    let isDirectory = false
    try { isDirectory = this.probe.stat(resolved).isDirectory() } catch { fail('LOCAL_ROOT_NOT_FOUND') }
    if (!isDirectory) fail('LOCAL_ROOT_NOT_DIRECTORY')
    try {
      this.probe.access(resolved, fs.constants.R_OK | fs.constants.W_OK)
    } catch {
      fail('LOCAL_ROOT_ACCESS_DENIED')
    }
    this.#persist(this.#roots, resolved)
    this.#defaultDownloadDir = resolved
    this.#generation += 1
    return resolved
  }

  authorizeDefaultDownloadDir(): SessionLocalGrantView {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    if (!this.#defaultDownloadDir) return fail('DEFAULT_DOWNLOAD_DIR_UNSET')
    return this.authorizeSessionPaths({ paths: [this.#defaultDownloadDir], access: 'write' })
  }

  allowedPaths(): readonly string[] {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    return Object.freeze([...this.#roots.values()].filter(root => root.readable || root.writable).map(root => root.path))
  }

  /**
   * Issues an in-memory session-scoped local grant for user-selected upload/download targets
   * without altering the persisted local-roots whitelist.
   */
  authorizeSessionPaths(input: unknown): SessionLocalGrantView {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_LOCAL_ROOT')
    const raw = input as { paths?: unknown; access?: unknown }
    if (raw.access !== 'read' && raw.access !== 'write') return fail('INVALID_LOCAL_ROOT')
    const access: 'read' | 'write' = raw.access
    if (!Array.isArray(raw.paths) || raw.paths.length === 0 || raw.paths.length > 1000) return fail('INVALID_LOCAL_ROOT')

    const isDriveOrFsRoot = (target: string): boolean => {
      const normalized = path.normalize(target)
      return path.parse(normalized).root.toLowerCase() === normalized.toLowerCase()
    }

    const resolvedItems: { real: string; kind: 'file' | 'directory' }[] = []
    for (const entry of raw.paths) {
      if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0') || entry.length > 4096) fail('INVALID_LOCAL_ROOT')
      if (!this.#isAbsoluteCandidate(entry)) fail('INVALID_LOCAL_ROOT')
      const normalized = path.normalize(entry)
      let real = ''
      try { real = this.probe.realpath(normalized) } catch { fail('LOCAL_ROOT_NOT_FOUND') }
      if (isDriveOrFsRoot(real)) fail('INVALID_LOCAL_ROOT')
      let stat: { isDirectory(): boolean }
      try { stat = this.probe.stat(real) } catch { return fail('LOCAL_ROOT_NOT_FOUND') }
      const kind: 'file' | 'directory' = stat.isDirectory() ? 'directory' : 'file'
      try {
        this.probe.access(real, access === 'write' ? fs.constants.R_OK | fs.constants.W_OK : fs.constants.R_OK)
      } catch {
        fail('LOCAL_ROOT_ACCESS_DENIED')
      }
      resolvedItems.push({ real, kind })
    }

    let basePath = ''
    let label = ''
    let selection: SessionGrantSelection
    let allowedItems: { name: string; kind: 'file' | 'directory' }[] | undefined

    if (access === 'write') {
      if (resolvedItems.length !== 1) fail('INVALID_LOCAL_ROOT')
      if (resolvedItems[0].kind !== 'directory') fail('LOCAL_ROOT_NOT_DIRECTORY')
      basePath = resolvedItems[0].real
      label = path.basename(basePath) || basePath
      selection = { kind: 'directory' }
    } else {
      const parents = new Set(resolvedItems.map(item => path.dirname(item.real)))
      if (parents.size !== 1) fail('LOCAL_ROOT_OUTSIDE_SCOPE')
      const parentRaw = [...parents][0]
      if (!parentRaw) fail('INVALID_LOCAL_ROOT')
      let parentReal = ''
      try { parentReal = this.probe.realpath(parentRaw) } catch { fail('LOCAL_ROOT_NOT_FOUND') }
      basePath = parentReal
      const seenNames = new Set<string>()
      allowedItems = []
      for (const item of resolvedItems) {
        const name = path.basename(item.real)
        if (!name || seenNames.has(name)) fail('INVALID_LOCAL_ROOT')
        seenNames.add(name)
        allowedItems.push({ name, kind: item.kind })
      }
      if (allowedItems.length === 1 && allowedItems[0].kind === 'file') {
        const name = allowedItems[0].name
        label = name
        selection = { kind: 'file', sourceName: name, destinationName: name }
      } else if (allowedItems.length === 1 && allowedItems[0].kind === 'directory') {
        label = allowedItems[0].name
        selection = { kind: 'items', items: Object.freeze(allowedItems.map(item => Object.freeze({ ...item }))) }
      } else {
        label = `${path.basename(basePath) || basePath} (${allowedItems.length} 项)`
        selection = { kind: 'items', items: Object.freeze(allowedItems.map(item => Object.freeze({ ...item }))) }
      }
    }

    const grantId = this.makeId()
    const view: SessionLocalGrantView = Object.freeze({
      grantId,
      access,
      basePath,
      label,
      selection,
      grantedAt: Date.now(),
    })
    const spec: SessionLocalGrantSpec = Object.freeze({
      root: basePath,
      access,
      ...(allowedItems ? { allowedItems: Object.freeze(allowedItems.map(item => Object.freeze({ ...item }))) } : {}),
    })
    this.#sessionGrants.set(grantId, { view, spec })
    if (this.#sessionGrants.size > 128) {
      const oldest = this.#sessionGrants.keys().next().value
      if (oldest) this.#sessionGrants.delete(oldest)
    }
    return view
  }

  sessionGrantSpecs(): readonly SessionLocalGrantSpec[] {
    if (!this.#initialized) fail('LOCAL_ROOT_STORE_UNAVAILABLE')
    return Object.freeze([...this.#sessionGrants.values()].map(item => item.spec))
  }

  #persist(roots: ReadonlyMap<string, LocalRoot>, nextDefaultDownloadDir: string | null = this.#defaultDownloadDir): void {
    const content = JSON.stringify({
      schemaVersion: 1,
      roots: [...roots.values()],
      ...(nextDefaultDownloadDir ? { defaultDownloadDir: nextDefaultDownloadDir } : {}),
    })
    if (Buffer.byteLength(content, 'utf8') > 256 * 1024) fail('LOCAL_ROOT_LIMIT')
    this.persistence.write(content)
  }
}
