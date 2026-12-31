import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
await mkdir(path.join(root, '.tmp'), { recursive: true })
const temporary = await mkdtemp(path.join(root, '.tmp', 'local-roots-'))
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }
const { createRequire } = await import('node:module')
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const compiled = path.join(temporary, 'compiled')
const program = ts.createProgram([
  'electron/main/storage-workbench/local-roots.ts',
  'electron/main/storage-workbench/local-root-handler.ts',
  'electron/main/storage-workbench/browse-handler.ts',
].map(name => path.join(root, name)), {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
  strict: true, esModuleInterop: true, skipLibCheck: true, outDir: compiled, rootDir: root,
  noEmitOnError: true, types: ['node'], typeRoots: [nodeTypes],
})
const emitted = program.emit()
if (emitted.emitSkipped) {
  console.error(ts.formatDiagnosticsWithColorAndContext(ts.getPreEmitDiagnostics(program), {
    getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n' }))
}
assert.equal(emitted.emitSkipped, false)
await writeFile(path.join(compiled, 'package.json'), '{"type":"commonjs"}\n')
const requireCompiled = createRequire(path.join(compiled, 'index.cjs'))
const load = async file => requireCompiled('./' + file.replace(/\.ts$/, '.js'))

try {
  const { LocalRootRegistry } = await load('electron/main/storage-workbench/local-roots.ts')
  const { createLocalRootHandlers } = await load('electron/main/storage-workbench/local-root-handler.ts')
  const base = path.join(temporary, 'roots')
  const alpha = path.join(base, 'alpha')
  const beta = path.join(base, 'beta')
  const nested = path.join(alpha, 'nested')
  const file = path.join(base, 'plain.txt')
  for (const directory of [alpha, beta, nested]) await mkdir(directory, { recursive: true })
  await writeFile(file, 'content')

  let stored = null
  let failWrite = false
  const persistence = { read: () => stored, write: content => { if (failWrite) throw new Error('LOCAL_ROOT_STORE_WRITE_FAILED'); stored = content } }
  const registry = new LocalRootRegistry(persistence)
  registry.initialize()
  assert.equal(registry.snapshot().roots.length, 0)
  assert.deepEqual([...registry.allowedPaths()], [])
  record('an empty registry reports no roots instead of scanning drives')

  const added = registry.add({ path: alpha, label: 'Alpha' })
  assert.equal(added.label, 'Alpha')
  assert.equal(added.readable, true)
  assert.equal(added.writable, true)
  assert.ok(added.verifiedAt > 0)
  assert.deepEqual([...registry.allowedPaths()], [added.path])
  record('an explicitly added directory is verified and becomes the only allowed root')

  assert.throws(() => registry.add({ path: nested }), /LOCAL_ROOT_OVERLAP/)
  assert.throws(() => registry.add({ path: base }), /LOCAL_ROOT_OVERLAP/)
  record('nested and parent roots are rejected instead of silently widening scope')

  assert.throws(() => registry.add({ path: 'relative/path' }), /INVALID_LOCAL_ROOT/)
  assert.throws(() => registry.add({ path: '\\\\server\\share' }), /INVALID_LOCAL_ROOT/)
  assert.throws(() => registry.add({ path: file }), /LOCAL_ROOT_NOT_DIRECTORY/)
  assert.throws(() => registry.add({ path: path.join(base, 'missing') }), /LOCAL_ROOT_NOT_FOUND/)
  record('relative, UNC, file and missing targets fail closed')

  const before = stored
  failWrite = true
  assert.throws(() => registry.add({ path: beta }), /LOCAL_ROOT_STORE_WRITE_FAILED/)
  failWrite = false
  assert.equal(stored, before)
  assert.equal(registry.snapshot().roots.length, 1)
  record('a failed write does not publish a new root')

  const second = registry.add({ path: beta })
  const generationBefore = registry.snapshot().generation
  registry.remove({ id: second.id })
  assert.ok(registry.snapshot().generation > generationBefore)
  assert.equal(registry.snapshot().roots.length, 1)
  assert.throws(() => registry.remove({ id: second.id }), /LOCAL_ROOT_NOT_FOUND/)
  record('removal bumps the snapshot generation and rejects unknown identifiers')

  const restored = new LocalRootRegistry({ read: () => stored, write: () => {} })
  restored.initialize()
  assert.deepEqual([...restored.allowedPaths()], [added.path])
  record('roots survive a restart from the persisted registry')

  const deniedProbe = {
    stat: () => ({ isDirectory: () => true }),
    access: () => { throw new Error('EACCES') },
    realpath: target => target,
  }
  const denied = new LocalRootRegistry({ read: () => null, write: () => {} }, deniedProbe)
  denied.initialize()
  assert.throws(() => denied.add({ path: alpha }), /LOCAL_ROOT_ACCESS_DENIED/)
  record('an inaccessible directory is rejected rather than reported as free space')

  const readOnlyProbe = {
    stat: () => ({ isDirectory: () => true }),
    access: (_target, mode) => { if (mode === 2) throw new Error('EACCES') },
    realpath: target => target,
  }
  let readOnlyStore = null
  const readOnly = new LocalRootRegistry({ read: () => readOnlyStore, write: content => { readOnlyStore = content } }, readOnlyProbe)
  readOnly.initialize()
  const readOnlyRoot = readOnly.add({ path: alpha })
  assert.equal(readOnlyRoot.readable, true)
  assert.equal(readOnlyRoot.writable, false)
  const goneProbe = { stat: () => { throw new Error('ENOENT') }, access: () => {}, realpath: target => target }
  const gone = new LocalRootRegistry({ read: () => readOnlyStore, write: content => { readOnlyStore = content } }, goneProbe)
  gone.initialize()
  const verified = gone.verify({ id: readOnlyRoot.id })
  assert.equal(verified.readable, false)
  assert.equal(verified.writable, false)
  assert.deepEqual([...gone.allowedPaths()], [])
  record('verification distinguishes read-only roots from disappeared roots')

  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const handlers = createLocalRootHandlers(registry, { pick: async () => beta }, () => owner, 'file:///app/index.html')
  assert.deepEqual(await handlers.list({ ...event, senderFrame: { url: owner.mainFrame.url } }),
    { success: false, error: 'FORBIDDEN' })
  const picked = await handlers.pick(event)
  assert.equal(picked.success, true)
  assert.equal(picked.value.path, path.resolve(beta))
  const listed = await handlers.list(event)
  assert.equal(listed.value.roots.length, 2)
  const cancelled = createLocalRootHandlers(registry, { pick: async () => null }, () => owner, 'file:///app/index.html')
  assert.deepEqual(await cancelled.pick(event), { success: true, value: null })
  record('IPC guards the owner, adds a picked directory and treats cancel as no change')

  await writeFile(path.join(alpha, 'a.txt'), 'alpha-file')
  await writeFile(path.join(alpha, 'b.txt'), 'beta-file')
  const page1 = registry.listEntries({ rootId: added.id, relativePath: '', cursor: null, pageSize: 2 })
  assert.equal(page1.entries.length, 2)
  assert.equal(page1.entries[0].type, 'directory')
  assert.equal(page1.entries[0].name, 'nested')
  assert.equal(page1.entries[0].relativePath, 'nested/')
  assert.equal(page1.entries[1].name, 'a.txt')
  assert.ok(page1.nextCursor)
  const page2 = registry.listEntries({ rootId: added.id, relativePath: '', cursor: page1.nextCursor, pageSize: 2 })
  assert.equal(page2.entries.length, 1)
  assert.equal(page2.entries[0].name, 'b.txt')
  assert.equal(page2.nextCursor, null)
  assert.throws(() => registry.listEntries({ rootId: added.id, relativePath: '../beta', cursor: null, pageSize: 20 }), /INVALID_LOCAL_ROOT/)
  assert.throws(() => registry.listEntries({ rootId: added.id, relativePath: 'C:\\Windows', cursor: null, pageSize: 20 }), /INVALID_LOCAL_ROOT/)
  assert.throws(() => registry.listEntries({ rootId: added.id, relativePath: 'nested', cursor: page1.nextCursor, pageSize: 20 }), /LOCAL_ROOT_INVALID_CURSOR/)
  const escapeProbe = {
    stat: () => ({ isDirectory: () => true }),
    access: () => {},
    realpath: target => target === path.resolve(alpha) ? path.resolve(alpha) : path.resolve(beta),
  }
  const escapeRegistry = new LocalRootRegistry({ read: () => stored, write: () => {} }, escapeProbe)
  escapeRegistry.initialize()
  assert.throws(() => escapeRegistry.listEntries({ rootId: added.id, relativePath: 'nested', cursor: null, pageSize: 20 }), /LOCAL_ROOT_OUTSIDE_SCOPE/)
  const ipcEntries = await handlers.listEntries(event, { rootId: added.id, relativePath: 'nested', cursor: null, pageSize: 50 })
  assert.equal(ipcEntries.success, true)
  assert.deepEqual(ipcEntries.value.entries, [])
  assert.deepEqual(await handlers.listEntries({ ...event, senderFrame: { url: owner.mainFrame.url } },
    { rootId: added.id, relativePath: '', cursor: null, pageSize: 50 }), { success: false, error: 'FORBIDDEN' })
  record('local root directory listing enforces root scope, cursor binding and main-frame guard')

  const previewResolved = await handlers.resolvePreviewFile(event, { rootId: added.id, relativePath: 'a.txt' })
  assert.equal(previewResolved.success, true)
  assert.equal(previewResolved.value.name, 'a.txt')
  assert.equal(previewResolved.value.fileUrl.startsWith('file://'), true)
  assert.deepEqual(await handlers.resolvePreviewFile(event, { rootId: added.id, relativePath: 'nested/' }), { success: false, error: 'INVALID_LOCAL_ROOT' })
  assert.deepEqual(await handlers.resolvePreviewFile(event, { rootId: added.id, relativePath: '../beta/x.txt' }), { success: false, error: 'INVALID_LOCAL_ROOT' })
  assert.throws(() => escapeRegistry.resolvePreviewFile({ rootId: added.id, relativePath: 'escape.txt' }), /LOCAL_ROOT_OUTSIDE_SCOPE/)
  record('local root preview file resolution enforces realpath scope and rejects directories and traversal')

  // WP-26-A: session-only upload/download grants stay in memory without persisting to workbench-local-roots.json
  const quickDir = path.join(temporary, 'quick-stage')
  const quickFile = path.join(quickDir, 'drop-a.txt')
  const quickFileB = path.join(quickDir, 'drop-b.txt')
  await mkdir(quickDir, { recursive: true })
  await writeFile(quickFile, 'quick-upload-a')
  await writeFile(quickFileB, 'quick-upload-b')
  const rootsBeforeGrant = registry.snapshot().roots.length
  const upGrant = await handlers.authorizePaths(event, { paths: [quickFile, quickFileB], access: 'read' })
  assert.equal(upGrant.success, true)
  assert.equal(upGrant.value.access, 'read')
  assert.equal(upGrant.value.selection.kind, 'items')
  assert.equal(upGrant.value.selection.items.length, 2)
  const dlHandlers = createLocalRootHandlers(
    registry,
    { pick: async () => null, pickUpload: async () => [quickFile], pickDownloadDir: async () => quickDir },
    () => owner,
    'file:///app/index.html'
  )
  const pickUp = await dlHandlers.pickUpload(event, { mode: 'files' })
  assert.equal(pickUp.success, true)
  assert.equal(pickUp.value.selection.kind, 'file')
  assert.equal(pickUp.value.selection.sourceName, 'drop-a.txt')
  const folderGrant = await handlers.authorizePaths(event, { paths: [quickDir], access: 'read' })
  assert.equal(folderGrant.success, true)
  assert.equal(folderGrant.value.basePath, path.resolve(temporary))
  assert.equal(folderGrant.value.selection.kind, 'items')
  assert.deepEqual(folderGrant.value.selection.items, [{ name: 'quick-stage', kind: 'directory' }])
  const driveProbe = {
    stat: () => ({ isDirectory: () => true }),
    access: () => {},
    realpath: target => target,
  }
  const driveRegistry = new LocalRootRegistry({ read: () => null, write: () => {} }, driveProbe)
  driveRegistry.initialize()
  const driveRootChild = process.platform === 'win32' ? 'D:\\DropTopFolder' : '/DropTopFolder'
  const driveChildGrant = driveRegistry.authorizeSessionPaths({ paths: [driveRootChild], access: 'read' })
  assert.equal(driveChildGrant.basePath, process.platform === 'win32' ? 'D:\\' : '/')
  assert.deepEqual(driveChildGrant.selection, { kind: 'items', items: [{ name: 'DropTopFolder', kind: 'directory' }] })
  assert.throws(() => driveRegistry.authorizeSessionPaths({ paths: [process.platform === 'win32' ? 'D:\\' : '/'], access: 'read' }), /INVALID_LOCAL_ROOT/)
  const pickDl = await dlHandlers.pickDownloadDir(event)
  assert.equal(pickDl.success, true)
  assert.equal(pickDl.value.access, 'write')
  assert.equal(registry.snapshot().roots.length, rootsBeforeGrant)
  assert.equal(registry.sessionGrantSpecs().length >= 3, true)
  assert.deepEqual(await handlers.authorizePaths(event, { paths: [quickFile, file], access: 'read' }), {
    success: false, error: 'LOCAL_ROOT_OUTSIDE_SCOPE',
  })
  const restartedRegistry = new LocalRootRegistry({ read: () => stored, write: () => {} })
  restartedRegistry.initialize()
  assert.equal(restartedRegistry.sessionGrantSpecs().length, 0)
  record('session local grants authorize upload/download without persisting to local roots across restarts')

  // WP-32-B: persisted default download directory with runtime write re-validation and zero whitelist root pollution
  assert.deepEqual(await dlHandlers.authorizeDefaultDownload(event), { success: false, error: 'DEFAULT_DOWNLOAD_DIR_UNSET' })
  const pickedDefault = await dlHandlers.pickDefaultDownloadDir(event)
  assert.equal(pickedDefault.success, true)
  assert.equal(pickedDefault.value.defaultDownloadDir, path.resolve(quickDir))
  assert.equal(pickedDefault.value.roots.length, rootsBeforeGrant)
  const defaultGrant = await dlHandlers.authorizeDefaultDownload(event)
  assert.equal(defaultGrant.success, true)
  assert.equal(defaultGrant.value.access, 'write')
  assert.equal(defaultGrant.value.basePath, path.resolve(quickDir))
  const reloadedDefault = new LocalRootRegistry({ read: () => stored, write: content => { stored = content } })
  reloadedDefault.initialize()
  assert.equal(reloadedDefault.snapshot().defaultDownloadDir, path.resolve(quickDir))
  assert.equal(reloadedDefault.snapshot().roots.length, rootsBeforeGrant)
  reloadedDefault.setDefaultDownloadDir({ path: null })
  assert.equal(reloadedDefault.snapshot().defaultDownloadDir, null)
  record('default download directory persists separately from browse roots and re-validates write access on demand')

  console.log(`Local roots: ${checks} checks passed. No drive enumeration or mount ownership is claimed.`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
