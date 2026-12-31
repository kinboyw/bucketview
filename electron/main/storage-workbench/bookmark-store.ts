import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  BookmarkTargetKind,
  PathBookmarkView,
  ToggleBookmarkResponse,
} from '../../common/storage-workbench/bookmark-ipc'
import { createMainFrameGuard, type BrowseEvent, type BrowseOwner } from './browse-handler'

export interface BookmarkPersistence {
  read(): string | null
  write(content: string): void
}

export function createBookmarkPersistence(directory: string): BookmarkPersistence {
  const filename = path.join(directory, 'workbench-bookmarks.json')
  return {
    read() {
      try {
        if (fs.statSync(filename).size > 256 * 1024) throw new Error('BOOKMARK_STORE_UNAVAILABLE')
        return fs.readFileSync(filename, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new Error('BOOKMARK_STORE_UNAVAILABLE')
      }
    },
    write(content) {
      const temporary = filename + '.' + randomUUID() + '.tmp'
      try {
        fs.mkdirSync(directory, { recursive: true })
        const descriptor = fs.openSync(temporary, 'wx', 0o600)
        try {
          fs.writeFileSync(descriptor, content, 'utf8')
          fs.fsyncSync(descriptor)
        } finally {
          fs.closeSync(descriptor)
        }
        fs.renameSync(temporary, filename)
      } catch {
        throw new Error('BOOKMARK_STORE_WRITE_FAILED')
      } finally {
        try {
          fs.unlinkSync(temporary)
        } catch {}
      }
    },
  }
}

const BOOKMARK_CAP = 200

function normalizeBookmarkPrefix(raw: unknown): string {
  if (typeof raw !== 'string' || raw.includes('\0') || raw.length > 1024) {
    throw new Error('INVALID_BOOKMARK')
  }
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/')
  if (!cleaned) return ''
  const parts = cleaned.replace(/\/+$/, '').split('/')
  if (parts.some(seg => !seg || seg === '.' || seg === '..')) {
    throw new Error('INVALID_BOOKMARK')
  }
  return parts.join('/') + '/'
}

export class BookmarkStore {
  readonly #items = new Map<string, PathBookmarkView>()
  #initialized = false

  constructor(
    private readonly persistence: BookmarkPersistence,
    private readonly makeId: () => string = randomUUID,
  ) {}

  initialize(): void {
    if (this.#initialized) return
    const raw = this.persistence.read()
    if (raw !== null) {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error('BOOKMARK_STORE_UNAVAILABLE')
      }
      const doc = parsed as { schemaVersion?: unknown; bookmarks?: unknown }
      if (doc?.schemaVersion !== 1 || !Array.isArray(doc.bookmarks) || doc.bookmarks.length > BOOKMARK_CAP) {
        throw new Error('BOOKMARK_STORE_UNAVAILABLE')
      }
      for (const entry of doc.bookmarks) {
        const item = this.#validateStored(entry)
        this.#items.set(item.id, item)
      }
    }
    this.#initialized = true
  }

  #validateStored(input: unknown): PathBookmarkView {
    const rec = input as Record<string, unknown>
    if (!rec || typeof rec !== 'object') throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    const targetKind = rec.targetKind
    if (targetKind !== 'connection' && targetKind !== 'localRoot') throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    if (typeof rec.id !== 'string' || !rec.id || rec.id.includes('\0')) throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    if (typeof rec.targetId !== 'string' || !rec.targetId || rec.targetId.includes('\0')) {
      throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    }
    if (typeof rec.bucket !== 'string' || rec.bucket.includes('\0') || rec.bucket.length > 255) {
      throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    }
    const prefix = normalizeBookmarkPrefix(rec.prefix)
    if (typeof rec.label !== 'string' || !rec.label.trim() || rec.label.length > 160) {
      throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    }
    if (typeof rec.createdAt !== 'number' || !Number.isSafeInteger(rec.createdAt)) {
      throw new Error('BOOKMARK_STORE_UNAVAILABLE')
    }
    return Object.freeze({
      id: rec.id,
      targetKind,
      targetId: rec.targetId,
      bucket: targetKind === 'connection' ? rec.bucket.trim() : '',
      prefix,
      label: rec.label.trim(),
      createdAt: rec.createdAt,
    })
  }

  list(): readonly PathBookmarkView[] {
    if (!this.#initialized) this.initialize()
    return Object.freeze([...this.#items.values()].sort((a, b) => a.createdAt - b.createdAt))
  }

  toggle(input: unknown): ToggleBookmarkResponse {
    if (!this.#initialized) this.initialize()
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_BOOKMARK')
    const rec = input as Record<string, unknown>
    const targetKind = rec.targetKind
    if (targetKind !== 'connection' && targetKind !== 'localRoot') throw new Error('INVALID_BOOKMARK')
    const targetId = typeof rec.targetId === 'string' ? rec.targetId.trim() : ''
    if (!targetId || targetId.includes('\0')) throw new Error('INVALID_BOOKMARK')
    const bucket = targetKind === 'connection' ? (typeof rec.bucket === 'string' ? rec.bucket.trim() : '') : ''
    if (targetKind === 'connection' && (!bucket || bucket.includes('\0') || bucket.includes('/'))) {
      throw new Error('INVALID_BOOKMARK')
    }
    const prefix = normalizeBookmarkPrefix(rec.prefix ?? '')
    const existing = [...this.#items.values()].find(
      item =>
        item.targetKind === targetKind &&
        item.targetId === targetId &&
        item.bucket === bucket &&
        item.prefix === prefix,
    )
    const next = new Map(this.#items)
    if (existing) {
      next.delete(existing.id)
      this.#persist(next)
      this.#items.clear()
      for (const [k, v] of next) this.#items.set(k, v)
      return Object.freeze({ added: false, bookmark: null, items: this.list() })
    }
    if (next.size >= BOOKMARK_CAP) throw new Error('BOOKMARK_LIMIT')
    const rawLabel = typeof rec.label === 'string' ? rec.label.trim() : ''
    const defaultLabel = targetKind === 'connection'
      ? `${bucket}${prefix ? ' / ' + prefix.replace(/\/$/, '') : ''}`
      : prefix ? prefix.replace(/\/$/, '') : '根目录'
    const bookmark: PathBookmarkView = Object.freeze({
      id: this.makeId(),
      targetKind,
      targetId,
      bucket,
      prefix,
      label: (rawLabel || defaultLabel).slice(0, 160),
      createdAt: Date.now(),
    })
    next.set(bookmark.id, bookmark)
    this.#persist(next)
    this.#items.clear()
    for (const [k, v] of next) this.#items.set(k, v)
    return Object.freeze({ added: true, bookmark, items: this.list() })
  }

  remove(input: unknown): readonly PathBookmarkView[] {
    if (!this.#initialized) this.initialize()
    const id = typeof (input as { id?: unknown })?.id === 'string' ? (input as { id: string }).id : ''
    if (!id || !this.#items.has(id)) throw new Error('BOOKMARK_NOT_FOUND')
    const next = new Map(this.#items)
    next.delete(id)
    this.#persist(next)
    this.#items.clear()
    for (const [k, v] of next) this.#items.set(k, v)
    return this.list()
  }

  purgeForTarget(targetKind: BookmarkTargetKind, targetId: string): number {
    if (!this.#initialized) this.initialize()
    const next = new Map(this.#items)
    let removed = 0
    for (const [id, item] of next) {
      if (item.targetKind === targetKind && item.targetId === targetId) {
        next.delete(id)
        removed += 1
      }
    }
    if (removed > 0) {
      this.#persist(next)
      this.#items.clear()
      for (const [k, v] of next) this.#items.set(k, v)
    }
    return removed
  }

  #persist(items: ReadonlyMap<string, PathBookmarkView>): void {
    const content = JSON.stringify({ schemaVersion: 1, bookmarks: [...items.values()] })
    if (Buffer.byteLength(content, 'utf8') > 256 * 1024) throw new Error('BOOKMARK_LIMIT')
    this.persistence.write(content)
  }
}

const ALLOWED = new Set([
  'FORBIDDEN',
  'INVALID_BOOKMARK',
  'BOOKMARK_NOT_FOUND',
  'BOOKMARK_LIMIT',
  'BOOKMARK_STORE_UNAVAILABLE',
  'BOOKMARK_STORE_WRITE_FAILED',
])

export function createBookmarkHandlers(
  store: BookmarkStore,
  getOwner: () => BrowseOwner | null,
  documentUrl: string,
) {
  const owner = createMainFrameGuard(getOwner, documentUrl)
  const run = async <Value>(event: BrowseEvent, action: () => Promise<Value> | Value) => {
    try {
      owner(event)
      return { success: true as const, value: await action() }
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      return { success: false as const, error: ALLOWED.has(code) ? code : 'BOOKMARK_STORE_UNAVAILABLE' }
    }
  }
  return {
    list: (event: BrowseEvent) => run(event, () => store.list()),
    toggle: (event: BrowseEvent, request: unknown) => run(event, () => store.toggle(request)),
    remove: (event: BrowseEvent, request: unknown) => run(event, () => store.remove(request)),
  }
}
