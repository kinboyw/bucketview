import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const argumentsList = process.argv.slice(2)
assert(argumentsList.length === 0 || (argumentsList.length === 2 && argumentsList[0] === '--report' && argumentsList[1]), 'Use --report FILE to save successful contract evidence')
const startedAt = new Date().toISOString()
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const filename = fileURLToPath(new URL('../electron/common/storage-workbench/copy-spec.ts', import.meta.url))
const program = ts.createProgram([filename], {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Node10,
  strict: true, esModuleInterop: true, skipLibCheck: true, noEmit: true, types: ['node'], typeRoots: [nodeTypes]
})
const diagnostics = ts.getPreEmitDiagnostics(program)
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => process.cwd(), getCanonicalFileName: (name) => name, getNewLine: () => '\n'
  }))
  process.exitCode = 1
} else {
  const compiled = ts.transpileModule(await readFile(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, esModuleInterop: true }
  })
  const { createCopyExecutionSpec, CopySpecError } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`)
  const context = {
    node: {
      id: 'desktop', mode: 'local', platform: 'win32', ready: true, engineVersion: '1.74.1',
      capabilityRevision: 'cap-1', supportedBackends: ['s3', 'local'], localRoots: ['C:\\fixture']
    },
    connections: [
      { id: 'source', revision: 'rev-1', credentialRevision: 'cred-1', storageIdentity: 'endpoint-a', grants: [{ bucket: 'bucket-a', prefix: 'allowed/', read: true, write: false }] },
      { id: 'destination', revision: 'rev-2', credentialRevision: 'cred-2', storageIdentity: 'endpoint-b', grants: [{ bucket: 'bucket-b', prefix: 'target/', read: false, write: true }] }
    ]
  }
  const source = { type: 's3', connectionId: 'source', connectionRevision: 'rev-1', bucket: 'bucket-a', prefix: 'allowed/' }
  const destination = { type: 's3', connectionId: 'destination', connectionRevision: 'rev-2', bucket: 'bucket-b', prefix: 'target/' }
  const request = { operation: 'copy', nodeId: 'desktop', source, destination, selection: { kind: 'directory' } }
  let passed = 0
  const checks = []
  const run = (name, action) => { action(); passed += 1; checks.push({ name, status: 'passed' }); console.log(`PASS ${name}`) }
  const reject = (input, code, trusted = context) => assert.throws(() => createCopyExecutionSpec(input, trusted), (error) => error instanceof CopySpecError && error.code === code && error.message === code)

  run('strict TypeScript validation', () => assert.equal(diagnostics.length, 0))
  run('S3 copy and stable SHA-256', () => assert.match(createCopyExecutionSpec(request, context).digest, /^[a-f0-9]{64}$/))
  run('property order does not change digest', () => {
    assert.equal(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec({ selection: { kind: 'directory' }, destination: { prefix: 'target/', bucket: 'bucket-b', connectionRevision: 'rev-2', connectionId: 'destination', type: 's3' }, source, nodeId: 'desktop', operation: 'copy' }, context).digest)
  })
  run('defaults are explicit in digest', () => assert.equal(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec({ ...request, verification: 'default', routePolicy: 'autoOnSelectedNode' }, context).digest))
  run('verification changes digest', () => assert.notEqual(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec({ ...request, verification: 'readback' }, context).digest))
  run('capability changes digest', () => assert.notEqual(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec(request, { ...context, node: { ...context.node, capabilityRevision: 'cap-2' } }).digest))
  run('engine version changes digest', () => assert.notEqual(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec(request, { ...context, node: { ...context.node, engineVersion: 'candidate-version' } }).digest))
  run('location changes digest', () => assert.notEqual(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec({ ...request, destination: { ...destination, prefix: 'target/subdir/' } }, context).digest))
  run('credential revision changes digest', () => {
    const changed = structuredClone(context)
    changed.connections[0].credentialRevision = 'cred-rotated'
    assert.notEqual(createCopyExecutionSpec(request, context).digest, createCopyExecutionSpec(request, changed).digest)
  })
  run('connection revision mismatch', () => reject({ ...request, source: { ...source, connectionRevision: 'stale' } }, 'CONNECTION_CHANGED'))
  run('missing connection', () => reject({ ...request, source: { ...source, connectionId: 'missing' } }, 'CONNECTION_UNAVAILABLE'))
  run('bucket scope denied', () => reject({ ...request, source: { ...source, bucket: 'bucket-b' } }, 'SCOPE_DENIED'))
  run('prefix scope denied', () => reject({ ...request, source: { ...source, prefix: 'allowed-other/' } }, 'SCOPE_DENIED'))
  run('read-only destination denied', () => reject({ ...request, destination: source }, 'SCOPE_DENIED'))
  run('wrong execution node denied', () => reject({ ...request, nodeId: 'server' }, 'NODE_MISMATCH'))
  run('offline node denied', () => reject(request, 'CAPABILITY_UNAVAILABLE', { ...context, node: { ...context.node, ready: false } }))
  run('unsupported backend capability denied', () => reject(request, 'CAPABILITY_UNAVAILABLE', { ...context, node: { ...context.node, supportedBackends: ['local'] } }))
  run('secret and arbitrary top-level options denied without echo', () => reject({ ...request, secret_access_key: 'do-not-echo-secret' }, 'UNEXPECTED_FIELD'))
  run('nested credentials denied', () => reject({ ...request, source: { ...source, pass: 'do-not-echo-secret' } }, 'UNEXPECTED_FIELD'))
  run('unknown policies denied', () => reject({ ...request, routePolicy: 'serverSideOnly' }, 'UNSUPPORTED_POLICY'))
  run('dangerous operation not implemented by copy contract', () => reject({ ...request, operation: 'purge' }, 'UNSUPPORTED_OPERATION'))
  run('null input denied', () => reject(null, 'INVALID_REQUEST'))
  run('array input denied', () => reject([], 'INVALID_REQUEST'))
  run('unsupported protocol denied', () => reject({ ...request, source: { type: 'sftp' } }, 'CAPABILITY_UNAVAILABLE'))
  run('S3 raw slash and literal wildcard preserved', () => {
    const raw = createCopyExecutionSpec({ ...request, source: { ...source, prefix: 'allowed//目录/' }, selection: { kind: 'file', sourceName: '*?[中文.txt', destinationName: 'copy.txt' } }, context)
    assert.equal(raw.spec.source.prefix, 'allowed//目录/')
    assert.equal(raw.spec.selection.sourceName, '*?[中文.txt')
  })
  run('ambiguous dot segments rejected, not normalized', () => reject({ ...request, source: { ...source, prefix: 'allowed/../outside/' } }, 'INVALID_PATH'))
  run('object key length enforced', () => reject({ ...request, selection: { kind: 'file', sourceName: 'a'.repeat(1020), destinationName: 'copy.txt' } }, 'INVALID_PATH'))
  run('S3 prefix must have directory boundary', () => reject({ ...request, source: { ...source, prefix: 'allowed' } }, 'INVALID_PATH'))
  run('embedded NUL denied', () => reject({ ...request, source: { ...source, bucket: 'bad\0bucket' } }, 'INVALID_REQUEST'))
  const local = { type: 'local', nodeId: 'desktop', path: 'C:\\fixture\\downloads' }
  run('S3 download uses explicit local node', () => assert.equal(createCopyExecutionSpec({ ...request, destination: local }, context).spec.destination.nodeId, 'desktop'))
  run('upload uses local source', () => assert.equal(createCopyExecutionSpec({ ...request, source: local }, context).spec.source.type, 'local'))
  run('desktop path cannot be submitted to remote node', () => reject({ ...request, destination: { ...local, nodeId: 'server' } }, 'NODE_MISMATCH'))
  run('local path outside approved root denied', () => reject({ ...request, destination: { ...local, path: 'C:\\fixture-other' } }, 'SCOPE_DENIED'))
  run('local traversal denied', () => reject({ ...request, destination: { ...local, path: 'C:\\fixture\\..\\outside' } }, 'INVALID_PATH'))
  run('relative local root denied', () => reject({ ...request, destination: { ...local, path: 'C:downloads' } }, 'INVALID_PATH'))
  run('current-drive rooted path denied', () => reject({ ...request, destination: { ...local, path: '\\fixture\\downloads' } }, 'INVALID_PATH'))
  run('local root alternate data stream denied', () => reject({ ...request, destination: { ...local, path: 'C:\\fixture\\file:stream' } }, 'INVALID_PATH'))
  run('local root reserved name denied', () => reject({ ...request, destination: { ...local, path: 'C:\\fixture\\NUL' } }, 'INVALID_PATH'))
  run('UNC extension not accidentally enabled', () => reject({ ...request, destination: { ...local, path: '\\\\server\\share' } }, 'INVALID_PATH'))
  for (const name of ['../escape.txt', 'C:\\escape.txt', 'NUL.txt', 'nested/COM1', 'bad:stream', 'trailing.']) {
    run(`unsafe local filename denied: ${name}`, () => reject({ ...request, destination: local, selection: { kind: 'file', sourceName: 'source.txt', destinationName: name } }, 'INVALID_PATH'))
  }
  run('input mutation cannot change frozen spec', () => {
    const mutable = structuredClone(request)
    const output = createCopyExecutionSpec(mutable, context)
    mutable.source.prefix = 'changed/'
    assert.equal(output.spec.source.prefix, 'allowed/')
    assert(Object.isFrozen(output) && Object.isFrozen(output.spec) && Object.isFrozen(output.spec.source) && Object.isFrozen(output.spec.selection))
  })
  run('same-storage recursive directory copy denied across connection IDs', () => {
    const trusted = structuredClone(context)
    trusted.connections[1].storageIdentity = 'endpoint-a'
    trusted.connections[1].grants = [{ bucket: 'bucket-a', prefix: 'allowed/', read: false, write: true }]
    reject({ ...request, destination: { ...destination, bucket: 'bucket-a', prefix: 'allowed/child/' } }, 'OVERLAPPING_LOCATIONS', trusted)
  })
  run('same-storage exact file self-copy denied', () => {
    const trusted = structuredClone(context)
    trusted.connections[1].storageIdentity = 'endpoint-a'
    trusted.connections[1].grants = [{ bucket: 'bucket-a', prefix: 'allowed/', read: false, write: true }]
    reject({ ...request, destination: { ...destination, bucket: 'bucket-a', prefix: 'allowed/' }, selection: { kind: 'file', sourceName: 'same.txt', destinationName: 'same.txt' } }, 'OVERLAPPING_LOCATIONS', trusted)
  })
  run('remote S3 execution remains remote', () => {
    const trusted = { ...context, node: { ...context.node, id: 'server', mode: 'bareRc', platform: 'posix', localRoots: ['/fixture'] } }
    const output = createCopyExecutionSpec({ ...request, nodeId: 'server' }, trusted)
    assert.equal(output.spec.nodeId, 'server')
    assert.equal(output.spec.nodeMode, 'bareRc')
    assert.notEqual(output.digest, createCopyExecutionSpec(request, context).digest)
  })
  run('POSIX local endpoint uses its execution node root', () => {
    const trusted = { ...context, node: { ...context.node, id: 'server', mode: 'bareRc', platform: 'posix', localRoots: ['/fixture'] } }
    const output = createCopyExecutionSpec({ ...request, nodeId: 'server', destination: { type: 'local', nodeId: 'server', path: '/fixture/downloads' } }, trusted)
    assert.equal(output.spec.destination.path, '/fixture/downloads')
    reject({ ...request, nodeId: 'server', destination: { type: 'local', nodeId: 'server', path: '/fixture-other' } }, 'SCOPE_DENIED', trusted)
  })
  run('local to local copy is not silently added', () => reject({ ...request, source: local, destination: local }, 'UNSUPPORTED_OPERATION'))
  run('request secrets absent from normalized storage', () => {
    const serialized = JSON.stringify(createCopyExecutionSpec(request, context))
    assert(!serialized.includes('secret_access_key'))
    assert(!serialized.includes('do-not-echo-secret'))
  })
  run('multi-item selection freezes entries in one directory', () => {
    const multi = createCopyExecutionSpec({
      ...request,
      selection: { kind: 'items', items: [{ name: 'a.txt', kind: 'file' }, { name: 'sub dir', kind: 'directory' }] },
    }, context)
    assert.equal(multi.spec.selection.kind, 'items')
    assert.equal(multi.spec.selection.items.length, 2)
    assert(Object.isFrozen(multi.spec.selection.items))
  })
  run('multi-item rejects empty, >1000, duplicates, nested paths, and local-to-local', () => {
    reject({ ...request, selection: { kind: 'items', items: [] } }, 'INVALID_REQUEST')
    const overLimit = Array.from({ length: 1001 }, (_, i) => ({ name: `f-${i}.txt`, kind: 'file' }))
    reject({ ...request, selection: { kind: 'items', items: overLimit } }, 'INVALID_REQUEST')
    reject({ ...request, selection: { kind: 'items', items: [{ name: 'a.txt', kind: 'file' }, { name: 'a.txt', kind: 'directory' }] } }, 'INVALID_REQUEST')
    reject({ ...request, selection: { kind: 'items', items: [{ name: 'nested/a.txt', kind: 'file' }] } }, 'INVALID_PATH')
    reject({ ...request, selection: { kind: 'items', items: [{ name: '..', kind: 'directory' }] } }, 'INVALID_PATH')
    reject({ ...request, source: local, destination: local, selection: { kind: 'items', items: [{ name: 'a.txt', kind: 'file' }] } }, 'UNSUPPORTED_OPERATION')
  })
  run('multi-item rejects overlapping same-storage S3 directory', () => {
    const trusted = structuredClone(context)
    trusted.connections[1].storageIdentity = 'endpoint-a'
    trusted.connections[1].grants = [{ bucket: 'bucket-a', prefix: 'allowed/', read: false, write: true }]
    reject({
      ...request,
      destination: { ...destination, bucket: 'bucket-a', prefix: 'allowed/folder/' },
      selection: { kind: 'items', items: [{ name: 'folder', kind: 'directory' }] },
    }, 'OVERLAPPING_LOCATIONS', trusted)
  })
  run('all-authorized-buckets grant allows any valid bucket while enforcing write permission', () => {
    const trusted = structuredClone(context)
    trusted.connections[0].grants = [{ bucket: '', prefix: '', read: true, write: false }]
    trusted.connections[1].grants = [{ bucket: '', prefix: '', read: true, write: true }]
    const out = createCopyExecutionSpec({
      ...request,
      source: { ...request.source, bucket: 'any-bucket-1' },
      destination: { ...request.destination, bucket: 'any-bucket-2' },
    }, trusted)
    assert.equal(out.spec.source.type, 's3')
    assert.equal(out.spec.source.bucket, 'any-bucket-1')
    assert.equal(out.spec.destination.type, 's3')
    assert.equal(out.spec.destination.bucket, 'any-bucket-2')
    reject({
      ...request,
      source: local,
      destination: { ...request.source, bucket: 'any-bucket-1' },
    }, 'SCOPE_DENIED', trusted)
  })
  run('session local grants isolate read/write access and exact allowed items', () => {
    const trusted = structuredClone(context)
    trusted.node.localRoots = []
    trusted.node.sessionGrants = [
      { root: 'C:\\Temp\\Drop', access: 'read', allowedItems: [{ name: 'only.txt', kind: 'file' }] },
      { root: 'C:\\Temp\\Downloads', access: 'write' },
    ]
    const validUpload = createCopyExecutionSpec({
      ...request,
      source: { type: 'local', nodeId: 'desktop', path: 'C:\\Temp\\Drop' },
      destination,
      selection: { kind: 'file', sourceName: 'only.txt', destinationName: 'only.txt' },
    }, trusted)
    assert.equal(validUpload.spec.source.type, 'local')
    // Cannot widen single-file grant to sibling file or directory, nor write to read-only grant
    reject({
      ...request,
      source: { type: 'local', nodeId: 'desktop', path: 'C:\\Temp\\Drop' },
      destination,
      selection: { kind: 'file', sourceName: 'secret.txt', destinationName: 'secret.txt' },
    }, 'SCOPE_DENIED', trusted)
    reject({
      ...request,
      source: { type: 'local', nodeId: 'desktop', path: 'C:\\Temp\\Drop' },
      destination,
      selection: { kind: 'directory' },
    }, 'SCOPE_DENIED', trusted)
    reject({
      ...request,
      destination: { type: 'local', nodeId: 'desktop', path: 'C:\\Temp\\Drop' },
    }, 'SCOPE_DENIED', trusted)
    const validDownload = createCopyExecutionSpec({
      ...request,
      destination: { type: 'local', nodeId: 'desktop', path: 'C:\\Temp\\Downloads' },
    }, trusted)
    assert.equal(validDownload.spec.destination.type, 'local')
  })
  run('move and sync validate permissions, scopes, and transfer options', () => {
    const rwContext = structuredClone(context)
    rwContext.connections[0].grants = [{ bucket: 'bucket-a', prefix: 'allowed/', read: true, write: true }]
    const moved = createCopyExecutionSpec({
      ...request,
      operation: 'move',
      options: { transfers: 8, bwlimitKbps: 2048, conflictPolicy: 'updateNewer' },
    }, rwContext)
    assert.equal(moved.spec.schemaVersion, 2)
    assert.equal(moved.spec.operation, 'move')
    assert.equal(moved.spec.options.transfers, 8)
    assert.equal(moved.spec.options.bwlimitKbps, 2048)
    assert.equal(moved.spec.options.conflictPolicy, 'updateNewer')
    // Move requires source write permission
    reject({ ...request, operation: 'move' }, 'SCOPE_DENIED', context)
    // Sync supports directory only
    const synced = createCopyExecutionSpec({
      ...request,
      operation: 'sync',
      options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'skipExisting' },
    }, context)
    assert.equal(synced.spec.operation, 'sync')
    assert.equal(synced.spec.options.conflictPolicy, 'skipExisting')
    reject({
      ...request,
      operation: 'sync',
      selection: { kind: 'file', sourceName: 'a.txt', destinationName: 'a.txt' },
    }, 'UNSUPPORTED_OPERATION', context)
    reject({ ...request, options: { transfers: 0 } }, 'INVALID_REQUEST', context)
    reject({ ...request, options: { transfers: 17 } }, 'INVALID_REQUEST', context)
    reject({ ...request, options: { bwlimitKbps: 32 } }, 'INVALID_REQUEST', context)
    reject({ ...request, options: { bwlimitKbps: 2000000 } }, 'INVALID_REQUEST', context)
    reject({ ...request, options: { conflictPolicy: 'rename' } }, 'UNSUPPORTED_POLICY', context)
  })
  run('dataReadOnly source permits copy out but rejects move because move deletes source', () => {
    const movedRo = { ...request, operation: 'move' }
    reject(movedRo, 'SCOPE_DENIED', context)
    const copiedRo = createCopyExecutionSpec(request, context)
    assert.equal(copiedRo.spec.operation, 'copy')
    const rwSource = structuredClone(context)
    rwSource.connections[0].grants = [{ bucket: 'bucket-a', prefix: 'allowed/', read: true, write: true }]
    assert.equal(createCopyExecutionSpec(movedRo, rwSource).spec.operation, 'move')
  })
  run('includePatterns and excludePatterns validate bounds and preserve empty-filter spec digest', () => {
    const baseline = createCopyExecutionSpec(request, context)
    const emptyFilters = createCopyExecutionSpec({
      ...request,
      options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'overwrite', includePatterns: [], excludePatterns: [] },
    }, context)
    assert.equal(emptyFilters.digest, baseline.digest)
    const filtered = createCopyExecutionSpec({
      ...request,
      options: {
        transfers: 4,
        bwlimitKbps: null,
        conflictPolicy: 'overwrite',
        excludePatterns: [' .DS_Store ', '*.tmp', '.DS_Store'],
        includePatterns: ['*.csv'],
      },
    }, context)
    assert.deepEqual(filtered.spec.options.excludePatterns, ['.DS_Store', '*.tmp'])
    assert.deepEqual(filtered.spec.options.includePatterns, ['*.csv'])
    assert.notEqual(filtered.digest, baseline.digest)
    reject({
      ...request,
      options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'overwrite', excludePatterns: ['bad\nline'] },
    }, 'INVALID_REQUEST', context)
    reject({
      ...request,
      options: {
        transfers: 4,
        bwlimitKbps: null,
        conflictPolicy: 'overwrite',
        excludePatterns: Array.from({ length: 33 }, (_, idx) => `*.e${idx}`),
      },
    }, 'INVALID_REQUEST', context)
  })
  console.log(`Copy spec contracts: ${passed} passed. No RC submission, database or filesystem authorization is claimed.`)
  if (argumentsList[1]) {
    const report = {
      specVersion: '0.4', startedAt, completedAt: new Date().toISOString(), acceptance: 'AT-065',
      evidence: ['M', 'L'], status: 'passed', passed, checks,
      nodeVersion: process.version, platform: process.platform, typescriptVersion: ts.version,
      sourceSha256: createHash('sha256').update(await readFile(filename)).digest('hex'),
      verifierSha256: createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex'),
      scope: 'Pure specification validation only; no IPC, RC submission, database, live authorization or filesystem identity validation.',
      releaseGatesPassed: false
    }
    await writeFile(argumentsList[1], JSON.stringify(report, null, 2) + '\n')
    console.log('Successful contract report saved.')
  }
}
