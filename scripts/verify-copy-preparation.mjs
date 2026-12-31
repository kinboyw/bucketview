import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const argumentsList = process.argv.slice(2)
assert(argumentsList.length === 0 || (argumentsList.length === 2 && argumentsList[0] === '--report' && argumentsList[1]), 'Use --report FILE to save successful contract evidence')
const startedAt = new Date().toISOString()
const root = fileURLToPath(new URL('../', import.meta.url))
const sources = [
  'electron/main/storage-workbench/copy-preparation.ts',
  'electron/common/storage-workbench/copy-spec.ts',
  'electron/common/storage-workbench/ipc.ts'
]
const temporary = await mkdtemp(path.join(os.tmpdir(), 'bucketview-copy-preparation-'))
try {
  const program = ts.createProgram(sources.map((name) => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true, esModuleInterop: true, skipLibCheck: true, noEmitOnError: true, types: ['node'],
    rootDir: path.join(root, 'electron'), outDir: temporary
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root, getCanonicalFileName: (name) => name, getNewLine: () => '\n'
  }))
  assert.equal(program.emit().emitSkipped, false)
  await writeFile(path.join(temporary, 'package.json'), '{"type":"commonjs"}\n')
  const require = createRequire(import.meta.url)
  const { CopyPreparationService, createCopyPreparationHandler } = require(path.join(temporary, 'main/storage-workbench/copy-preparation.js'))
  const { STORAGE_WORKBENCH_IPC } = require(path.join(temporary, 'common/storage-workbench/ipc.js'))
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
  const request = {
    operation: 'copy', nodeId: 'desktop', selection: { kind: 'directory' },
    source: { type: 's3', connectionId: 'source', connectionRevision: 'rev-1', bucket: 'bucket-a', prefix: 'allowed/' },
    destination: { type: 's3', connectionId: 'destination', connectionRevision: 'rev-2', bucket: 'bucket-b', prefix: 'target/' }
  }
  const service = new CopyPreparationService()
  const documentUrl = 'file:///C:/BucketView/dist/index.html'
  const frame = { url: `${documentUrl}#/workspace` }
  let destroyed = false
  let owner = { mainFrame: frame, isDestroyed: () => destroyed }
  const event = { sender: owner, senderFrame: frame }
  const handler = createCopyPreparationHandler(service, () => owner, documentUrl)
  const checks = []
  const run = (name, action) => { action(); checks.push({ name, status: 'passed' }); console.log(`PASS ${name}`) }
  const denied = (result, error) => assert.deepEqual(result, { success: false, error })
  const prepare = () => handler(event, request)

  run('strict TypeScript validation', () => assert.equal(diagnostics.length, 0))
  run('only specification preparation IPC is declared', () => assert.deepEqual(Object.keys(STORAGE_WORKBENCH_IPC), ['prepareCopy']))
  run('empty main-owned registry fails closed', () => denied(prepare(), 'CONTEXT_UNAVAILABLE'))
  service.publishContext(context)
  const original = prepare()
  run('authorized main frame prepares specification only', () => {
    assert.equal(original.success, true)
    assert.equal(original.stage, 'specificationOnly')
    assert.equal(original.spec.nodeId, 'desktop')
    assert.match(original.digest, /^[a-f0-9]{64}$/)
    assert.equal('runId' in original, false)
    assert.equal('jobId' in original, false)
  })
  run('same request does not create a new run or change digest', () => assert.deepEqual(prepare(), original))
  run('main snapshot is detached from publisher arrays and grants', () => {
    const mutable = structuredClone(context)
    service.publishContext(mutable)
    mutable.node.localRoots.length = 0
    mutable.node.supportedBackends.length = 0
    mutable.connections[0].grants[0].read = false
    mutable.connections[0].credentialRevision = 'changed'
    assert.deepEqual(prepare(), original)
  })
  run('normalized output is immutable inside main process', () => {
    assert(Object.isFrozen(original) && Object.isFrozen(original.spec) && Object.isFrozen(original.spec.source))
  })
  for (const [name, caller] of [
    ['other window', { sender: { ...owner }, senderFrame: frame }],
    ['subframe with identical URL', { sender: owner, senderFrame: { url: frame.url } }],
    ['missing sender frame', { sender: owner, senderFrame: null }]
  ]) run(`${name} denied`, () => denied(handler(caller, request), 'FORBIDDEN'))
  for (const [name, url] of [
    ['external navigation', 'https://example.invalid/index.html'],
    ['sibling file', 'file:///C:/BucketView/dist/preview.html'],
    ['different file directory', 'file:///C:/Other/dist/index.html'],
    ['extra query', `${documentUrl}?other=1`],
    ['invalid URL', 'invalid'],
    ['blank document', 'about:blank']
  ]) run(`${name} denied on registered frame`, () => {
    frame.url = url
    denied(prepare(), 'FORBIDDEN')
    frame.url = `${documentUrl}#/workspace`
  })
  run('hash routing retains document authorization', () => {
    frame.url = `${documentUrl}#/jobs?filter=failed`
    assert.deepEqual(prepare(), original)
    frame.url = `${documentUrl}#/workspace`
  })
  run('destroyed window denied', () => {
    destroyed = true
    denied(prepare(), 'FORBIDDEN')
    destroyed = false
  })
  run('closed owner denied', () => {
    const current = owner
    owner = null
    denied(prepare(), 'FORBIDDEN')
    owner = current
  })
  run('recreated window does not authorize stale webContents', () => {
    const current = owner
    owner = { mainFrame: frame, isDestroyed: () => false }
    denied(prepare(), 'FORBIDDEN')
    owner = current
  })
  run('dev document uses exact URL not just origin', () => {
    const development = createCopyPreparationHandler(service, () => owner, 'http://127.0.0.1:3344/')
    frame.url = 'http://127.0.0.1:3344/#/workspace'
    assert.deepEqual(development(event, request), original)
    for (const url of ['http://127.0.0.1:3344/preview.html', 'http://127.0.0.1:3345/', 'http://localhost:3344/']) {
      frame.url = url
      denied(development(event, request), 'FORBIDDEN')
    }
    frame.url = `${documentUrl}#/workspace`
  })
  for (const [name, input] of [
    ['null', null], ['array', []], ['missing node', {}], ['empty node', { nodeId: '' }], ['oversized node', { nodeId: 'a'.repeat(257) }]
  ]) {
    run(`malformed request denied: ${name}`, () => denied(handler(event, input), 'INVALID_REQUEST'))
  }
  run('renderer context and scope injection denied', () => denied(handler(event, { ...request, context }), 'UNEXPECTED_FIELD'))
  run('renderer credentials denied without echo', () => {
    const result = handler(event, { ...request, secret_access_key: 'sentinel-do-not-echo' })
    denied(result, 'UNEXPECTED_FIELD')
    assert(!JSON.stringify(result).includes('sentinel'))
  })
  run('unknown remote node never falls back to desktop', () => denied(handler(event, { ...request, nodeId: 'server' }), 'CONTEXT_UNAVAILABLE'))
  run('connection revision rotation invalidates old request', () => {
    const rotated = structuredClone(context)
    rotated.connections[0].revision = 'rev-new'
    service.publishContext(rotated)
    denied(prepare(), 'CONNECTION_CHANGED')
    service.publishContext(context)
  })
  run('credential rotation changes specification digest', () => {
    const rotated = structuredClone(context)
    rotated.connections[0].credentialRevision = 'cred-new'
    service.publishContext(rotated)
    assert.notEqual(prepare().digest, original.digest)
    service.publishContext(context)
  })
  run('capability rotation changes specification digest', () => {
    service.publishContext({ ...context, node: { ...context.node, capabilityRevision: 'cap-new' } })
    assert.notEqual(prepare().digest, original.digest)
    service.publishContext(context)
  })
  run('unready node denied', () => {
    service.publishContext({ ...context, node: { ...context.node, ready: false } })
    denied(prepare(), 'CAPABILITY_UNAVAILABLE')
    service.publishContext(context)
  })
  run('revoked scope is enforced immediately', () => {
    const revoked = structuredClone(context)
    revoked.connections[1].grants = []
    service.publishContext(revoked)
    denied(prepare(), 'SCOPE_DENIED')
    service.publishContext(context)
  })
  run('revoked node context fails closed', () => {
    service.revokeContext('desktop')
    denied(prepare(), 'CONTEXT_UNAVAILABLE')
    service.publishContext(context)
  })
  run('unexpected internal exception is not exposed', () => {
    const input = { get nodeId() { throw new Error('sentinel-do-not-echo') } }
    denied(service.prepareCopy(input), 'PREPARATION_UNAVAILABLE')
  })
  run('owner lookup failure is not exposed', () => {
    const unavailable = createCopyPreparationHandler(service, () => { throw new Error('sentinel') }, documentUrl)
    denied(unavailable(event, request), 'FORBIDDEN')
  })
  console.log(`Copy preparation contracts: ${checks.length} passed. Mock sender objects only; no Electron GUI, database, RC or live authorization evidence.`)
  if (argumentsList[1]) {
    const hashes = {}
    for (const name of [...sources, 'electron/main/index.ts', 'electron/preload/index.ts', 'scripts/verify-copy-preparation.mjs']) {
      hashes[name] = createHash('sha256').update(await readFile(path.join(root, name))).digest('hex')
    }
    await writeFile(argumentsList[1], JSON.stringify({
      specVersion: '0.4', startedAt, completedAt: new Date().toISOString(), acceptance: 'AT-069',
      evidence: ['M', 'L'], status: 'passed', passed: checks.length, checks, hashes,
      nodeVersion: process.version, platform: process.platform, typescriptVersion: ts.version,
      scope: 'Main-process preparation service and mocked IPC sender contract. No live Electron security, persistent runs, approvals, audit, RC or trusted connection repository.',
      releaseGatesPassed: false
    }, null, 2) + '\n')
    console.log('Successful contract report saved.')
  }
} finally {
  const resolved = await realpath(temporary)
  const workspace = await realpath(os.tmpdir())
  const relative = path.relative(workspace, resolved)
  assert(relative && !path.isAbsolute(relative) && !relative.startsWith('..') && path.basename(resolved).startsWith('bucketview-copy-preparation-'))
  await rm(resolved, { recursive: true, force: true })
}
