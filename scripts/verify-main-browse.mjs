import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const load = async (file, dependencies = {}) => {
  const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(compiled, { module, exports: module.exports, URL, Buffer, Error, AbortController, AbortSignal, performance, console, require: (name) =>
    Object.hasOwn(dependencies, name) ? dependencies[name] : require(name) }, { filename: file })
  return module.exports
}

const model = await load('src/common/storage-connection.ts')
const { ReadOnlyBrowseService } = await load('electron/main/storage-workbench/read-only-browse.ts', {
  '../../../src/common/storage-connection': model,
})
const { createBrowseHandlers } = await load('electron/main/storage-workbench/browse-handler.ts')
const sdkClients = []
class S3Client {
  constructor(options) { this.options = options; this.response = null; this.closed = false; sdkClients.push(this) }
  async send(command) { if (this.response instanceof Error) throw this.response; return this.response(command) }
  destroy() { this.closed = true }
}
class ListBucketsCommand { constructor(input) { this.input = input } }
class ListObjectsV2Command { constructor(input) { this.input = input } }
const { createS3ReadOnlyClient } = await load('electron/main/storage-workbench/s3-read-only-client.ts', {
  '@aws-sdk/client-s3': { S3Client, ListBucketsCommand, ListObjectsV2Command },
})
let sequence = 0
let destroyed = 0
const clients = []
const service = new ReadOnlyBrowseService((config, accessKeyId, accessKeySecret) => {
  const client = {
    config, accessKeyId, accessKeySecret,
    list: async (location, cursor) => ({ entries: [{ name: 'file', objectName: `${location.rawPath}/file` }], nextCursor: cursor ? null : 'upstream-secret' }),
    destroy: () => { destroyed += 1 },
  }
  clients.push(client)
  return client
}, () => `id-${++sequence}`)
const config = model.createS3StorageConnection({
  schemaVersion: 1, provider: 's3', id: 'test', displayName: 'Test', group: '', enabled: true,
  configLocked: false, revision: 'rev-1', source: { kind: 'managed' },
  publicConfig: { endpoint: 's3.example.invalid', region: 'region-1', useSSL: true, pathStyle: true },
  credentialRef: { id: 'secret-id', revision: 'cred-1', lifetime: 'session' },
  scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: 'allowed' }, scopeRevision: 'scope-1',
  defaultLocation: { connectionId: 'test', container: 'bucket-a', rawPath: 'allowed', scopeRevision: 'scope-1' },
})
const owner = { id: 7, mainFrame: { url: 'file:///C:/app/index.html#/workspace' }, isDestroyed: () => false }
const event = { sender: owner, senderFrame: owner.mainFrame }
const diagnostics = []
const handlers = createBrowseHandlers(service, () => owner, 'file:///C:/app/index.html', entry => diagnostics.push(entry))
const run = async (name, action) => { await action(); console.log('PASS ' + name) }
const location = { bucket: 'bucket-a', rawPath: 'allowed' }

await run('no trusted connections returns no credentials or sessions', () => {
  assert.deepEqual(Array.from(handlers.connections(event)), [])
  assert.throws(() => handlers.open(event, 'test', 'rev-1'), /BROWSE_CONNECTION_UNAVAILABLE/)
})
service.publishConnection(config, { accessKeyId: 'access-secret', accessKeySecret: 'private-key' })
await run('trusted publication only exposes a secret-free summary', () => {
  const summary = handlers.connections(event)
  assert.equal(summary.length, 1)
  assert.equal(JSON.stringify(summary).includes('private-key'), false)
  assert.equal(JSON.stringify(summary).includes('access-secret'), false)
  assert.equal(summary[0].scopePolicy.kind, 'prefix')
})
const first = handlers.open(event, 'test', 'rev-1')
const second = handlers.open(event, 'test', 'rev-1')
await run('same connection uses separate main-owned clients', () => {
  assert.notEqual(first, second)
  assert.notEqual(clients[0], clients[1])
  assert.equal(clients[0].accessKeySecret, 'private-key')
})
await run('foreign owner cannot open, list or close main frame sessions', async () => {
  const foreign = { ...owner, id: 8 }
  assert.throws(() => handlers.open({ sender: foreign, senderFrame: foreign.mainFrame }, 'test', 'rev-1'), /FORBIDDEN/)
  await assert.rejects(handlers.list({ sender: foreign, senderFrame: foreign.mainFrame }, first, location, null, 200), /FORBIDDEN/)
  await assert.rejects(service.list(8, first, location, null, 200), /BROWSE_SESSION_CLOSED/)
  service.close(8, first)
  assert.equal(destroyed, 0)
})
await run('scope root is allowed but parent, other bucket and virtual root are denied', async () => {
  const result = await handlers.list(event, first, location, null, 200)
  assert.equal(result.entries[0].name, 'file')
  for (const invalid of [{ bucket: 'bucket-a', rawPath: '' }, { bucket: 'bucket-b', rawPath: 'allowed' }, { bucket: '', rawPath: '' }]) {
    await assert.rejects(handlers.list(event, first, invalid, null, 200), /BROWSE_OUTSIDE_SCOPE/)
  }
})
await run('opaque cursors cannot cross location, owner, session or repeat', async () => {
  const page = await handlers.list(event, first, location, null, 200)
  assert.notEqual(page.nextCursor, 'upstream-secret')
  await assert.rejects(handlers.list(event, first, { bucket: 'bucket-a', rawPath: 'allowed/child' }, page.nextCursor, 200), /BROWSE_INVALID_CURSOR/)
  await assert.rejects(handlers.list(event, second, location, page.nextCursor, 200), /BROWSE_INVALID_CURSOR/)
  assert.equal((await handlers.list(event, first, location, page.nextCursor, 200)).nextCursor, null)
  await assert.rejects(handlers.list(event, first, location, page.nextCursor, 200), /BROWSE_INVALID_CURSOR/)
})
await run('page size and revision are checked by the main process', async () => {
  assert.throws(() => handlers.open(event, 'test', 'rev-old'), /BROWSE_CONNECTION_UNAVAILABLE/)
  await assert.rejects(handlers.list(event, first, location, null, 501), /INVALID_BROWSE_REQUEST/)
})
await run('a malformed client response cannot return out-of-scope objects', async () => {
  clients[1].list = async () => ({ entries: [{ name: 'file', objectName: 'outside/file' }], nextCursor: null })
  await assert.rejects(handlers.list(event, second, location, null, 200), /BROWSE_INVALID_PAGE/)
})
await run('main-process diagnostics correlate reads without raw paths or credentials', () => {
  const started = diagnostics.find(entry => entry.phase === 'started')
  const completed = diagnostics.find(entry => entry.phase === 'completed')
  const failed = diagnostics.find(entry => entry.phase === 'failed' && entry.code === 'BROWSE_INVALID_PAGE')
  assert.ok(started?.requestId)
  assert.equal(completed.requestId, started.requestId)
  assert.equal(failed.code, 'BROWSE_INVALID_PAGE')
  assert.equal(JSON.stringify(diagnostics).includes('bucket-a'), false)
  assert.equal(JSON.stringify(diagnostics).includes('private-key'), false)
  assert.equal(JSON.stringify(diagnostics).includes('allowed'), false)
})
await run('SDK errors do not disclose backend messages over IPC', async () => {
  clients[0].list = async () => { throw new Error('secret access key private-key') }
  await assert.rejects(handlers.list(event, first, location, null, 200), (error) => error.message === 'BROWSE_READ_FAILED')
})
await run('close discards late reads and revocation closes all associated sessions', async () => {
  let resolve
  clients[0].list = () => new Promise(done => { resolve = done })
  const pending = handlers.list(event, first, location, null, 200)
  handlers.close(event, first)
  resolve({ entries: [], nextCursor: null })
  await assert.rejects(pending, /BROWSE_SESSION_CLOSED/)
  service.revokeConnection('test')
  assert.equal(destroyed, 2)
  assert.deepEqual(Array.from(handlers.connections(event)), [])
})
await run('SDK adapter lists the exact scoped prefix with bounded page size', async () => {
  const adapter = createS3ReadOnlyClient(config, 'access-id', 'private-key')
  const sdk = sdkClients.at(-1)
  sdk.response = command => {
    assert.ok(command instanceof ListObjectsV2Command)
    assert.equal(command.input.Bucket, 'bucket-a')
    assert.equal(command.input.Prefix, 'allowed/')
    assert.equal(command.input.MaxKeys, 200)
    return { Contents: [{ Key: 'allowed/file', Size: 12 }, { Key: 'allowed/__XLDIR__', Size: 0 }], CommonPrefixes: [{ Prefix: 'allowed/child/' }],
      IsTruncated: true, NextContinuationToken: 'sdk-cursor' }
  }
  const page = await adapter.list(location, null, 200)
  assert.equal(page.entries.length, 2)
  assert.equal(page.entries[0].objectName, 'allowed/file')
  assert.equal(page.entries[1].name, 'child')
  assert.equal(page.nextCursor, 'sdk-cursor')
  adapter.destroy()
  assert.equal(sdk.closed, true)
})
await run('SDK adapter rejects out-of-prefix and incomplete pages', async () => {
  const adapter = createS3ReadOnlyClient(config, 'access-id', 'private-key')
  const sdk = sdkClients.at(-1)
  for (const response of [{ Contents: [{ Key: 'other/file' }] }, { IsTruncated: true },
    { Contents: [{ Key: 'allowed/child/grandchild' }] }]) {
    sdk.response = () => response
    await assert.rejects(adapter.list(location, null, 200), /BROWSE_INVALID_PAGE/)
  }
  adapter.destroy()
})

await run('bounded remote search enforces 5000 scan cap, substring matching, opaque continuation and abort', async () => {
  const searchService = new ReadOnlyBrowseService((cfg, ak, sk) => createS3ReadOnlyClient(cfg, ak, sk), () => `srch-${++sequence}`)
  searchService.publishConnection(config, { accessKeyId: 'access-secret', accessKeySecret: 'private-key' })
  const searchHandlers = createBrowseHandlers(searchService, () => owner, 'file:///C:/app/index.html')
  const sid = searchHandlers.open(event, 'test', 'rev-1')
  const sdk = sdkClients.at(-1)
  let sdkCall = 0
  sdk.response = command => {
    sdkCall += 1
    assert.ok(command instanceof ListObjectsV2Command)
    assert.equal(command.input.Delimiter, undefined)
    assert.equal(command.input.Prefix, 'allowed/')
    if (!command.input.ContinuationToken) {
      const items = Array.from({ length: 1000 }, (_, i) => ({
        Key: i === 42 ? 'allowed/deep/2026/Target-Report.CSV' : `allowed/noise/f-${i}.bin`,
        Size: 128,
      }))
      return { Contents: items, IsTruncated: true, NextContinuationToken: 'tok-p2' }
    }
    return {
      Contents: [{ Key: 'allowed/deep/2027/target-report-v2.csv', Size: 256 }],
      IsTruncated: false,
    }
  }
  await assert.rejects(
    searchHandlers.search(event, { sessionId: sid, searchId: 's1', location: { bucket: 'bucket-a', rawPath: '' }, query: 'report', cursor: null }),
    /BROWSE_OUTSIDE_SCOPE/,
  )
  await assert.rejects(
    searchHandlers.search(event, { sessionId: sid, searchId: 's1', location, query: 'report', cursor: null, maxScanned: 5001 }),
    /INVALID_BROWSE_REQUEST/,
  )
  // Pass 1 capped at 1000 objects -> stops after 1st SDK page with opaque cursor
  const pass1 = await searchHandlers.search(event, {
    sessionId: sid,
    searchId: 's1',
    location,
    query: 'target-report',
    cursor: null,
    maxScanned: 1000,
  })
  assert.equal(pass1.scannedCount, 1000)
  assert.equal(pass1.entries.length, 1)
  assert.equal(pass1.entries[0].name, 'deep/2026/Target-Report.CSV')
  assert.equal(pass1.entries[0].objectName, 'allowed/deep/2026/Target-Report.CSV')
  assert.ok(pass1.nextCursor && pass1.nextCursor !== 'tok-p2')
  // Pass 2 resumes from opaque cursor
  const pass2 = await searchHandlers.search(event, {
    sessionId: sid,
    searchId: 's1',
    location,
    query: 'target-report',
    cursor: pass1.nextCursor,
    maxScanned: 1000,
  })
  assert.equal(pass2.entries.length, 1)
  assert.equal(pass2.entries[0].name, 'deep/2027/target-report-v2.csv')
  assert.equal(pass2.nextCursor, null)
  assert.equal(sdkCall, 2)
  // Mid-flight cancelSearch aborts cleanly
  sdk.response = (_command) => new Promise((_resolve, reject) => {
    setTimeout(() => reject(new Error('AbortError')), 80)
  })
  const pendingSearch = searchHandlers.search(event, {
    sessionId: sid,
    searchId: 'cancel-me',
    location,
    query: 'report',
    cursor: null,
  })
  setTimeout(() => searchHandlers.cancelSearch(event, sid, 'cancel-me'), 15)
  const cancelledRes = await pendingSearch
  assert.equal(cancelledRes.aborted, true)
  searchHandlers.close(event, sid)
})

const browseHandlerMod = await load('electron/main/storage-workbench/browse-handler.ts')
const { BookmarkStore } = await load('electron/main/storage-workbench/bookmark-store.ts', {
  './browse-handler': browseHandlerMod,
})
await run('BookmarkStore persists toggle, deduplicates paths and purges orphans on endpoint deletion', () => {
  let raw = null
  const store = new BookmarkStore({ read: () => raw, write: c => { raw = c } })
  store.initialize()
  const addedConn = store.toggle({ targetKind: 'connection', targetId: 'conn-1', bucket: 'media', prefix: '2026/raw', label: '2026 Raw' })
  assert.equal(addedConn.added, true)
  assert.equal(addedConn.bookmark.prefix, '2026/raw/')
  const addedRoot = store.toggle({ targetKind: 'localRoot', targetId: 'root-1', bucket: '', prefix: 'exports' })
  assert.equal(addedRoot.added, true)
  const reloaded = new BookmarkStore({ read: () => raw, write: c => { raw = c } })
  reloaded.initialize()
  assert.equal(reloaded.list().length, 2)
  assert.equal(reloaded.purgeForTarget('connection', 'conn-1'), 1)
  assert.equal(reloaded.list().length, 1)
  assert.equal(reloaded.list()[0].targetId, 'root-1')
  const toggledOff = reloaded.toggle({ targetKind: 'localRoot', targetId: 'root-1', bucket: '', prefix: 'exports/' })
  assert.equal(toggledOff.added, false)
  assert.equal(reloaded.list().length, 0)
})
console.log('Main browse: 15 checks passed with fake clients. No real credentials or network were used.')
