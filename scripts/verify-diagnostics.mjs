import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const temporary = await mkdtemp(path.join(root, '.tmp', 'diagnostics-'))
await mkdir(path.join(root, '.tmp'), { recursive: true })
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }

try {
  const program = ts.createProgram([
    'electron/common/storage-workbench/diagnostics-ipc.ts',
    'electron/main/storage-workbench/diagnostics-service.ts',
    'electron/main/storage-workbench/diagnostics-handler.ts',
    'electron/main/storage-workbench/browse-handler.ts',
    'src/common/storage-connection.ts',
  ].map(name => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true,
    esModuleInterop: true,
    skipLibCheck: true,
    outDir: temporary,
    rootDir: root,
    noEmitOnError: true,
    types: ['node'],
    typeRoots: [nodeTypes],
  })
  const emitted = program.emit()
  if (emitted.emitSkipped) {
    console.error(ts.formatDiagnosticsWithColorAndContext(ts.getPreEmitDiagnostics(program), {
      getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n' }))
  }
  assert.equal(emitted.emitSkipped, false)
  await writeFile(path.join(temporary, 'package.json'), '{"type":"commonjs"}\n')
  const requireCompiled = createRequire(path.join(temporary, 'index.cjs'))
  const { DiagnosticsService, sanitizeDiagnosticText, DIAGNOSTICS_MAX_EVENTS } = requireCompiled('./electron/main/storage-workbench/diagnostics-service.js')
  const { createDiagnosticsHandlers } = requireCompiled('./electron/main/storage-workbench/diagnostics-handler.js')
  const { createS3StorageConnection } = requireCompiled('./src/common/storage-connection.js')
  record('diagnostics contracts compile cleanly under strict TypeScript')

  // AT-105 / AT-106: secret & URL query & local path redaction + bounded ring buffer + gap
  let utcNow = 1700000000000
  let monoNow = 1000
  const svc = new DiagnosticsService({
    isPackaged: true,
    nowMs: () => utcNow,
    monoMs: () => monoNow,
  })
  // Packaged default suppresses non-failed request capture until timed debug enabled
  assert.equal(svc.recordRequest({
    operation: 'browse.list',
    sourceKind: 'ipc',
    status: 'succeeded',
  }), null)
  // Timed debug opens capture for 15 minutes and auto-expires
  const dbg = svc.setTimedDebug(true, 15)
  assert.equal(dbg.timedDebugEnabled, true)
  assert.equal(dbg.detailedRequestCapture, true)
  const capEv = svc.recordRequest({
    operation: 's3.ListBuckets',
    sourceKind: 'sdk',
    status: 'succeeded',
    httpStatus: 200,
    serviceRequestId: 'req-01',
    locationAlias: svc.aliasLocation('bucket-a', 'secret/path'),
    durationMs: 12,
  })
  assert.ok(capEv && capEv.operation === 's3.ListBuckets')
  utcNow += 16 * 60 * 1000
  assert.equal(svc.isDetailedCaptureActive(), false)
  assert.equal(svc.recordRequest({ operation: 'browse.list', sourceKind: 'ipc', status: 'succeeded' }), null)
  // Failures are still captured even when timed debug is off
  const failEv = svc.recordRequest({ operation: 'browse.list', sourceKind: 'ipc', status: 'failed', errorCode: 'BROWSE_OUTSIDE_SCOPE' })
  assert.ok(failEv && failEv.status === 'failed')
  record('AT-106: packaged timed debug enables detailed capture for 15 min, expires cleanly, while preserving failures')

  const scrubbed = sanitizeDiagnosticText(
    'Error opening https://s3.example.com/b/key?X-Amz-Signature=deadbeef&secret=topsecret using C:\\Users\\Alice\\secret.txt AKIAIOSFODNN7EXAMPLE',
  )
  assert.equal(scrubbed.includes('deadbeef'), false)
  assert.equal(scrubbed.includes('topsecret'), false)
  assert.equal(scrubbed.includes('Users\\Alice'), false)
  assert.equal(scrubbed.includes('AKIAIOSFODNN7EXAMPLE'), false)

  // Dedup errorId + subscriber batching + bounded eviction + gap
  const err1 = svc.recordError({
    errorId: 'err-dedup-1',
    origin: 'renderer',
    code: 'RENDERER_CRASH',
    message: 'Failed C:\\Users\\Bob\\private.json?X-Amz-Signature=xyz999',
  })
  assert.ok(err1 && !err1.safeMessage.includes('Bob') && !err1.safeMessage.includes('xyz999'))
  assert.equal(svc.recordError({ errorId: 'err-dedup-1', origin: 'renderer', code: 'RENDERER_CRASH', message: 'dup' }), null)

  svc.setTimedDebug(true, 15)
  for (let i = 0; i < DIAGNOSTICS_MAX_EVENTS + 30; i += 1) {
    svc.recordRequest({ operation: `op.${i}`, sourceKind: 'ipc', status: 'succeeded' })
  }
  const q = svc.query({ limit: 500, sinceSequence: 1 })
  assert.equal(q.events.length, 200) // clamped <= 200
  assert.equal(q.gap, true)
  assert.equal(q.bufferedCount, DIAGNOSTICS_MAX_EVENTS)
  assert.ok(q.droppedEvents >= 30)
  record('AT-105: ring buffer bounded eviction, gap signaling, secret/path sanitization, and errorId dedup verified')

  // AT-107: 5Hz push batching & unsubscribe teardown
  const batches = []
  svc.subscribe(42, batch => batches.push(batch))
  svc.recordRequest({ operation: 'live.test', sourceKind: 'ipc', status: 'succeeded' })
  await new Promise(resolve => setTimeout(resolve, 260))
  assert.equal(batches.length, 1)
  assert.equal(batches[0].events.length, 1)
  svc.unsubscribe(42)
  svc.recordRequest({ operation: 'after.unsub', sourceKind: 'ipc', status: 'succeeded' })
  await new Promise(resolve => setTimeout(resolve, 240))
  assert.equal(batches.length, 1)
  record('AT-107: 5Hz subscription batching and clean unsubscribe verified')

  // AT-108 / AT-109: monotonic clock rates, negative counter reset baseline, stale > 15s, no global disconnect fallback
  svc.recordRunSample({ runId: 'run-m1', status: 'running', stats: { bytes: 1000, transfers: 1, checks: 0, errors: 0, speed: 500, eta: null, elapsed: 1 } })
  monoNow += 1000
  utcNow += 1000
  svc.recordRunSample({ runId: 'run-m1', status: 'running', stats: { bytes: 5000, transfers: 1, checks: 0, errors: 0, speed: 4000, eta: null, elapsed: 2 } })
  const mLive = svc.getMetricsSummary()
  assert.equal(mLive.nodeFreshness, 'live')
  assert.equal(mLive.nodeRateBps, 4000)
  assert.equal(mLive.runs[0].payloadRateBps, 4000)

  // Counter regression resets baseline -> rate null (never negative)
  monoNow += 1000
  utcNow += 1000
  svc.recordRunSample({ runId: 'run-m1', status: 'running', stats: { bytes: 200, transfers: 0, checks: 0, errors: 1, speed: 0, eta: null, elapsed: 0 }, isRetry: true })
  const mReset = svc.getMetricsSummary()
  assert.equal(mReset.runs[0].payloadRateBps, null)
  assert.equal(mReset.runs[0].retries, 1)

  // Stale threshold > 15s
  monoNow += 16000
  utcNow += 16000
  const mStale = svc.getMetricsSummary()
  assert.equal(mStale.runs[0].freshness, 'stale')
  assert.equal(mStale.runs[0].payloadRateBps, null)
  assert.equal(mStale.nodeFreshness, 'stale')
  assert.equal(mStale.nodeRateBps, null)
  record('AT-108/AT-109: monotonic rate calculation, counter reset guard, and stale suppression verified')

  // AT-110 / AT-111: QuotaService 60s cache by (connectionId:revision:scope), 403 denied vs unsupported distinction
  let probeCalls = 0
  let nextProbeMode = 'supported'
  const connRev1 = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-q1', revision: 'rev-1', displayName: 'Q1', group: '默认',
    enabled: true, configLocked: true, dataReadOnly: false, lockStateSource: 'default',
    source: { kind: 'managed' },
    publicConfig: { endpoint: 'https://s3.example.com', region: 'us-east-1', pathStyle: true, s3Provider: 'Other' },
    scopePolicy: { kind: 'bucket', bucket: 'bucket-q' },
    scopeRevision: 'srev-1',
    defaultLocation: { connectionId: 'conn-q1', container: 'bucket-q', rawPath: '', scopeRevision: 'srev-1' },
    credentialRef: { id: 'cred-1', revision: 'crev-1', lifetime: 'persistent' },
  })
  const connRev2 = createS3StorageConnection({ ...connRev1, revision: 'rev-2' })
  const quotaSvc = new DiagnosticsService({
    nowMs: () => utcNow,
    quotaProbe: async () => {
      probeCalls += 1
      if (nextProbeMode === 'denied') throw new Error('AccessDenied (403)')
      return { capability: 'supported', readStatus: 'ready', limitStatus: 'finite', usedBytes: '1024', limitBytes: '10240', availableBytes: '9216', limitNature: 'hard' }
    },
  })
  const q1 = await quotaSvc.getQuota(connRev1, { connectionId: 'conn-q1', scopeKey: 'default' })
  const q1Cached = await quotaSvc.getQuota(connRev1, { connectionId: 'conn-q1', scopeKey: 'default' })
  assert.equal(probeCalls, 1)
  assert.equal(q1.usedBytes, '1024')
  assert.equal(q1Cached.usedBytes, '1024')

  const qRev2 = await quotaSvc.getQuota(connRev2, { connectionId: 'conn-q1', scopeKey: 'default' })
  assert.equal(probeCalls, 2)
  assert.equal(qRev2.connectionRevision, 'rev-2')

  nextProbeMode = 'denied'
  const qDenied = await quotaSvc.getQuota(connRev2, { connectionId: 'conn-q1', scopeKey: 'default', refresh: true })
  assert.equal(qDenied.readStatus, 'denied')
  assert.notEqual(qDenied.capability, 'unsupported') // denied cached sample must not morph into unsupported

  // Default service without quotaProbe reports unsupported explicitly without full-bucket scan
  const unsupportedQuota = await svc.getQuota(connRev1, { connectionId: 'conn-q1' })
  assert.equal(unsupportedQuota.capability, 'unsupported')
  assert.equal(unsupportedQuota.apiSource, 's3-standard-unsupported')

  // IPC main-frame guard rejects foreign frames
  const mainOwner = { id: 1, mainFrame: { url: 'http://127.0.0.1:3344/' }, isDestroyed: () => false }
  const handlers = createDiagnosticsHandlers(
    { service: quotaSvc, resolveConnection: id => (id === 'conn-q1' ? connRev1 : null) },
    () => mainOwner,
    'http://127.0.0.1:3344/',
  )
  assert.throws(() => handlers.query({ sender: mainOwner, senderFrame: { url: 'http://evil.example/' } }, {}), /FORBIDDEN/)
  const exported = handlers.exportBundle({ sender: mainOwner, senderFrame: mainOwner.mainFrame }, { limit: 10 })
  assert.equal(exported.schemaVersion, 1)
  svc.dispose()
  quotaSvc.dispose()
  record('AT-110/AT-111: Quota 60s cache, revision isolation, 403/unsupported boundary, and main-frame guard verified')

  console.log(`Diagnostics contract: ${checks} checks passed.`)
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {})
}
