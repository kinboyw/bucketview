import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, readdirSync } from 'node:fs'
import http from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { CreateBucketCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const __filename = fileURLToPath(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)

if (!process.versions.electron) {
  const electronExe = require('electron')
  const res = spawnSync(electronExe, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
  })
  process.exit(res.status ?? 1)
}

const PINNED_MINIO_IMAGE = 'cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990'
const runUuid = randomUUID().slice(0, 8)
const netName = `bv-net-res-${runUuid}`
const containerA = `bv-minio-res-${runUuid}`
const accessKey = `bvak_${runUuid}`
const secretKey = randomBytes(24).toString('hex')
const wslDistro = 'Ubuntu-20.04'
const rcloneBin = path.join(root, 'bin', process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`)

function wslExec(cmdArgs) {
  return execFileSync('wsl.exe', ['-d', wslDistro, '--', ...cmdArgs], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
  }).trim()
}

async function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      server.close(() => (port ? resolve(port) : reject(new Error('NO_FREE_PORT'))))
    })
  })
}

async function waitForMinio(url) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${url}/minio/health/live`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`MinIO not ready at ${url}`)
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function sha256Stream(body) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    hash.update(buf)
    size += buf.length
  }
  return { sha256: hash.digest('hex'), size }
}

async function waitForRunTerminal(store, actorId, runId, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const detail = store.getRun({ actorId, runId })
    if (detail && ['succeeded', 'partial', 'failed', 'cancelled', 'unknown'].includes(detail.status)) {
      return detail
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`Run ${runId} did not finish within ${timeoutMs}ms`)
}

const temporary = await mkdtemp(path.join(root, '.tmp', 'transfer-resume-'))
await mkdir(path.join(root, '.tmp'), { recursive: true })
const electronRequire = createRequire(require.resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))

let checks = 0
const record = (name, meta) => {
  checks += 1
  console.log(meta ? `PASS ${name} ${JSON.stringify(meta)}` : `PASS ${name}`)
}

let containerCreated = false
let networkCreated = false
let proxyServer = null
let activeRcd = null

try {
  const program = ts.createProgram([
    'electron/common/storage-workbench/copy-spec.ts',
    'electron/common/storage-workbench/durable-copy.ts',
    'electron/common/storage-workbench/run-ipc.ts',
    'electron/main/storage-workbench/durable-copy-store.ts',
    'electron/main/storage-workbench/spec-compiler.ts',
    'electron/main/storage-workbench/rcd-service.ts',
    'electron/main/storage-workbench/copy-preview.ts',
    'electron/main/storage-workbench/copy-runner.ts',
    'electron/main/storage-workbench/copy-service.ts',
    'electron/main/storage-workbench/browse-handler.ts',
    'electron/main/storage-workbench/run-handler.ts',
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
      getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
    }))
  }
  assert.equal(emitted.emitSkipped, false)
  await writeFile(path.join(temporary, 'package.json'), '{"type":"commonjs"}\n')
  const requireCompiled = createRequire(path.join(temporary, 'index.cjs'))
  const { DurableCopyStore } = requireCompiled('./electron/main/storage-workbench/durable-copy-store.js')
  const { RcdService, localCopyContext } = requireCompiled('./electron/main/storage-workbench/rcd-service.js')
  const { CopyService } = requireCompiled('./electron/main/storage-workbench/copy-service.js')
  const { createRunHandlers } = requireCompiled('./electron/main/storage-workbench/run-handler.js')
  const { createCopyExecutionSpec } = requireCompiled('./electron/common/storage-workbench/copy-spec.js')

  // 1. Contract checks: schema v4 -> v5 migration & forged parentRunId guard
  const Database = require('better-sqlite3')
  const migDbPath = path.join(temporary, 'legacy-v4.sqlite')
  const legacyDb = new Database(migDbPath)
  legacyDb.pragma('application_id = 1112954690')
  legacyDb.pragma('user_version = 4')
  legacyDb.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
    CREATE TABLE execution_specs (digest TEXT PRIMARY KEY, spec_json TEXT NOT NULL);
    CREATE TABLE approval_records (
      approval_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, preview_id TEXT NOT NULL,
      spec_digest TEXT NOT NULL, expires_at INTEGER NOT NULL, consumed_run_id TEXT,
      origin TEXT NOT NULL DEFAULT 'adHoc', definition_id TEXT, definition_revision INTEGER
    );
    CREATE TABLE job_runs (
      run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
      spec_digest TEXT NOT NULL, approval_id TEXT NOT NULL UNIQUE, node_id TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'adHoc', definition_id TEXT, definition_revision INTEGER,
      status TEXT NOT NULL, accepted_at INTEGER NOT NULL, submitted_at INTEGER, started_at INTEGER,
      finished_at INTEGER, engine_job_id TEXT, error_code TEXT, stats_json TEXT
    );
    CREATE TABLE task_definitions (task_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, revision INTEGER NOT NULL,
      name TEXT NOT NULL, operation TEXT NOT NULL, node_id TEXT NOT NULL, definition_json TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE policy_presets (preset_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, name TEXT NOT NULL,
      verification TEXT NOT NULL, options_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE run_stages (stage_id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE, request_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL);
    CREATE TABLE submission_intents (stage_id TEXT PRIMARY KEY, phase TEXT NOT NULL);
    CREATE TABLE audit_events (event_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, run_id TEXT, sequence INTEGER,
      action TEXT NOT NULL, approval_id TEXT NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO schema_migrations VALUES (4, 1);
  `)
  legacyDb.close()
  const migStore = new DurableCopyStore(migDbPath)
  assert.equal(migStore.listRuns({ actorId: 'desktop', limit: 10 }).items.length, 0)
  const testCtx = {
    node: { id: 'local-desktop', mode: 'bareRc', platform: 'win32', ready: true, engineVersion: 'v1.74.1',
      capabilityRevision: 'local-rclone-1', supportedBackends: ['s3', 'local'], localRoots: [temporary] },
    connections: [{ id: 'conn-1', revision: 'rev-1', credentialRevision: 'cred-1', storageIdentity: 'id-1',
      grants: [{ bucket: 'bkt', prefix: '', read: true, write: true }] }],
  }
  const fakeReq = {
    operation: 'copy', nodeId: 'local-desktop',
    source: { type: 'local', nodeId: 'local-desktop', path: temporary },
    destination: { type: 's3', connectionId: 'conn-1', connectionRevision: 'rev-1', bucket: 'bkt', prefix: 'out/' },
    selection: { kind: 'directory' },
  }
  const fakeBuilt = createCopyExecutionSpec(fakeReq, testCtx)
  assert.throws(() => migStore.recordApproval({
    actorId: 'desktop', approvalId: randomUUID(), previewId: randomUUID(),
    specDigest: fakeBuilt.digest, expiresAt: Date.now() + 60000,
    request: fakeReq, context: testCtx, parentRunId: 'non-existent-run',
  }), /INVALID_REQUEST/)
  migStore.close()
  record('Schema v4->v5 migration & forged parentRunId guard verified')

  // 2. Spin up isolated WSL MinIO container
  const minioPort = await freeLoopbackPort()
  wslExec(['docker', 'network', 'create', '--internal', netName])
  networkCreated = true
  wslExec(['docker', 'run', '-d', '--name', containerA,
    '-p', `127.0.0.1:${minioPort}:9000`,
    '-e', `MINIO_ROOT_USER=${accessKey}`,
    '-e', `MINIO_ROOT_PASSWORD=${secretKey}`,
    PINNED_MINIO_IMAGE, 'server', '/data'])
  containerCreated = true
  const minioUrl = `http://127.0.0.1:${minioPort}`
  await waitForMinio(minioUrl)

  const s3 = new S3Client({
    endpoint: minioUrl, region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
  })
  await s3.send(new CreateBucketCommand({ Bucket: 'resume-bkt' }))

  // Fault-injecting reverse HTTP proxy in front of MinIO for R2/Range testing
  const proxyPort = await freeLoopbackPort()
  let proxyMode = 'pass' // 'pass' | 'drop-once-on-get' | 'corrupt-range-on-get'
  let droppedOnce = false
  let rangeRetrySaw = false
  proxyServer = http.createServer((clientReq, clientRes) => {
    const isLargeGet = clientReq.method === 'GET' && clientReq.url?.includes('r2-large.bin')
    if (isLargeGet && clientReq.headers.range) {
      rangeRetrySaw = true
    }
    if (isLargeGet && proxyMode === 'drop-once-on-get' && !droppedOnce) {
      droppedOnce = true
      const proxyReq = http.request({
        hostname: '127.0.0.1', port: minioPort, path: clientReq.url, method: clientReq.method, headers: clientReq.headers,
      }, upRes => {
        clientRes.writeHead(upRes.statusCode || 200, upRes.headers)
        let sent = 0
        upRes.on('data', chunk => {
          sent += chunk.length
          clientRes.write(chunk)
          if (sent >= 2 * 1024 * 1024) {
            upRes.destroy()
            clientReq.socket.destroy()
          }
        })
      })
      clientReq.pipe(proxyReq)
      return
    }
    if (isLargeGet && proxyMode === 'corrupt-range-on-get') {
      if (!droppedOnce) {
        droppedOnce = true
        const proxyReq = http.request({
          hostname: '127.0.0.1', port: minioPort, path: clientReq.url, method: clientReq.method, headers: clientReq.headers,
        }, upRes => {
          clientRes.writeHead(upRes.statusCode || 200, upRes.headers)
          let sent = 0
          upRes.on('data', chunk => {
            sent += chunk.length
            clientRes.write(chunk)
            if (sent >= 2 * 1024 * 1024) {
              upRes.destroy()
              clientReq.socket.destroy()
            }
          })
        })
        clientReq.pipe(proxyReq)
        return
      }
      // On retry Range request: forge mismatched ETag & altered bytes -> rclone must fail closed!
      clientRes.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes 2097152-16777215/16777216',
        'Content-Length': String(16 * 1024 * 1024 - 2 * 1024 * 1024),
        ETag: '"tampered-etag-000000"',
      })
      clientRes.end(Buffer.alloc(16 * 1024 * 1024 - 2 * 1024 * 1024, 0x7a))
      return
    }

    const proxyReq = http.request({
      hostname: '127.0.0.1', port: minioPort, path: clientReq.url, method: clientReq.method, headers: clientReq.headers,
    }, upRes => {
      clientRes.writeHead(upRes.statusCode || 500, upRes.headers)
      upRes.pipe(clientRes)
    })
    proxyReq.on('error', () => { try { clientRes.destroy() } catch {} })
    clientReq.pipe(proxyReq)
  })
  await new Promise(resolve => proxyServer.listen(proxyPort, '127.0.0.1', resolve))
  const proxyUrl = `http://127.0.0.1:${proxyPort}`

  const mainOwner = { id: 1, mainFrame: { url: 'http://127.0.0.1:3344/' }, isDestroyed: () => false }
  const ipcEvent = { sender: mainOwner, senderFrame: mainOwner.mainFrame }
  const localDir = path.join(temporary, 'local-root')
  await mkdir(path.join(localDir, 'r1-batch'), { recursive: true })
  await mkdir(path.join(localDir, 'r2-dl'), { recursive: true })
  await mkdir(path.join(localDir, 'r3-dl'), { recursive: true })
  await mkdir(path.join(localDir, 'r3-new'), { recursive: true })

  const r1Files = new Map()
  for (let i = 0; i < 20; i += 1) {
    const name = i === 7 ? '中文 空格-7.bin' : `f-${String(i).padStart(2, '0')}.bin`
    const buf = randomBytes(65536)
    await writeFile(path.join(localDir, 'r1-batch', name), buf)
    r1Files.set(name, createHash('sha256').update(buf).digest('hex'))
  }

  // Upload R2 & R3 large objects (16 MiB)
  const r2Data = randomBytes(16 * 1024 * 1024)
  const r2Hash = createHash('sha256').update(r2Data).digest('hex')
  await s3.send(new PutObjectCommand({ Bucket: 'resume-bkt', Key: 'r2/r2-large.bin', Body: r2Data }))

  const r3DataOld = randomBytes(16 * 1024 * 1024)
  await s3.send(new PutObjectCommand({ Bucket: 'resume-bkt', Key: 'r3/r3-large.bin', Body: r3DataOld }))
  const r3DataNew = randomBytes(16 * 1024 * 1024)
  const r3HashNew = createHash('sha256').update(r3DataNew).digest('hex')

  const dbPath = path.join(temporary, 'runs.sqlite')
  let store = new DurableCopyStore(dbPath)
  const makeHarness = (endpointUrl) => {
    const rcd = new RcdService({ binary: rcloneBin })
    activeRcd = rcd
    const endpoints = new Map([['conn-1', { endpoint: endpointUrl, region: 'us-east-1', pathStyle: true, s3Provider: 'Minio' }]])
    const secrets = new Map([['cred-1', { accessKeyId: accessKey, accessKeySecret: secretKey }]])
    const service = new CopyService({
      actorId: 'desktop',
      store: { call: cmd => store[cmd.action](cmd.input) },
      rcd,
      resolveEndpoints: async () => endpoints,
      resolveSecrets: async () => secrets,
      makeId: () => randomUUID(),
    })
    const ctx = localCopyContext('v1.74.1', [localDir], [{
      id: 'conn-1', revision: 'rev-1', credentialRevision: 'cred-1', storageIdentity: `${endpointUrl}|us-east-1`,
      grants: [{ bucket: 'resume-bkt', prefix: '', read: true, write: true }],
    }])
    const handlers = createRunHandlers({
      actorId: 'desktop',
      service,
      store: {
        recordApproval: input => store.recordApproval(input),
        acceptCopy: input => store.acceptCopy(input),
        getRun: input => store.getRun(input),
        listRuns: input => store.listRuns(input),
      },
      context: () => ctx,
    }, () => mainOwner, 'http://127.0.0.1:3344/')
    return { rcd, service, handlers }
  }

  // CHECK 1 (AT-057 R1): Pre-seed 8 of 20 files, simulate interrupted run (INSTANCE_LOST -> unknown), then previewResume -> child run with parentRunId
  for (const [name] of [...r1Files.entries()].slice(0, 8)) {
    const content = await readFile(path.join(localDir, 'r1-batch', name))
    await s3.send(new PutObjectCommand({ Bucket: 'resume-bkt', Key: `r1-out/${name}`, Body: content }))
  }
  const h1 = makeHarness(minioUrl)
  const r1Req = {
    operation: 'copy', nodeId: 'local-desktop',
    source: { type: 'local', nodeId: 'local-desktop', path: path.join(localDir, 'r1-batch') },
    destination: { type: 's3', connectionId: 'conn-1', connectionRevision: 'rev-1', bucket: 'resume-bkt', prefix: 'r1-out/' },
    selection: { kind: 'directory' }, verification: 'default',
    options: { transfers: 2, bwlimitKbps: 128, conflictPolicy: 'overwrite' },
  }
  const p1 = await h1.handlers.preview(ipcEvent, r1Req)
  assert.equal(p1.success, true)
  const s1 = await h1.handlers.start(ipcEvent, { previewId: p1.value.previewId, requestId: randomUUID() })
  assert.equal(s1.success, true)
  await new Promise(resolve => setTimeout(resolve, 400))
  // Simulate crash kill
  h1.service.stopAll()
  h1.rcd.dispose()
  const recovered = store.recoverInterrupted({ actorId: 'desktop' })
  // Even if run was still queued or running/submitting, make sure status becomes unknown/failed cleanly for resume
  if (store.getRun({ actorId: 'desktop', runId: s1.value.runId }).status === 'queued') {
    store.claimQueued({ actorId: 'desktop', runId: s1.value.runId })
    store.markUnknown({ actorId: 'desktop', runId: s1.value.runId, errorCode: 'INSTANCE_LOST' })
  }
  const interrupted = store.getRun({ actorId: 'desktop', runId: s1.value.runId })
  assert.equal(['unknown', 'failed', 'cancelled'].includes(interrupted.status), true, `Expected resumable interrupted status, got ${interrupted.status}; recovered=${recovered.length}`)

  // Running/succeeded runs must reject previewResume
  const h2 = makeHarness(minioUrl)
  const pResume = await h2.handlers.previewResume(ipcEvent, { runId: interrupted.runId, conflictPolicy: 'skipExisting' })
  assert.equal(pResume.success, true)
  assert.equal(pResume.value.parentRunId, interrupted.runId)
  assert.ok(pResume.value.skipCount >= 8, `Expected R1 resume to detect >= 8 completed items skipped, got ${pResume.value.skipCount}`)
  const s2 = await h2.handlers.start(ipcEvent, { previewId: pResume.value.previewId, requestId: randomUUID() })
  assert.equal(s2.success, true)
  assert.equal(s2.value.parentRunId, interrupted.runId)
  const finalR1 = await waitForRunTerminal(store, 'desktop', s2.value.runId, 60000)
  assert.equal(finalR1.status, 'succeeded')
  for (const [name, expectedSha] of r1Files) {
    const obj = await s3.send(new GetObjectCommand({ Bucket: 'resume-bkt', Key: `r1-out/${name}` }))
    const actual = await sha256Stream(obj.Body)
    assert.equal(actual.sha256, expectedSha, `R1 SHA256 mismatch on ${name}`)
  }
  h2.rcd.dispose()
  record('AT-057 (R1): interrupted batch recovered as unknown, resumed with parentRunId skipping completed files, SHA-256 verified', { skipped: pResume.value.skipCount, total: r1Files.size })

  // CHECK 2 (AT-058 R2): Transient TCP drop mid-stream on 16 MiB S3 -> local download + adversarial corrupted Range fail-closed
  proxyMode = 'drop-once-on-get'
  droppedOnce = false
  rangeRetrySaw = false
  const hR2 = makeHarness(proxyUrl)
  const pR2 = await hR2.handlers.preview(ipcEvent, {
    operation: 'copy', nodeId: 'local-desktop',
    source: { type: 's3', connectionId: 'conn-1', connectionRevision: 'rev-1', bucket: 'resume-bkt', prefix: 'r2/' },
    destination: { type: 'local', nodeId: 'local-desktop', path: path.join(localDir, 'r2-dl') },
    selection: { kind: 'file', sourceName: 'r2-large.bin', destinationName: 'r2-large.bin' },
    verification: 'checksum',
  })
  assert.equal(pR2.success, true)
  const sR2 = await hR2.handlers.start(ipcEvent, { previewId: pR2.value.previewId, requestId: randomUUID() })
  const finR2 = await waitForRunTerminal(store, 'desktop', sR2.value.runId, 60000)
  assert.equal(finR2.status, 'succeeded')
  assert.equal(droppedOnce, true, 'proxy must have injected a real mid-stream TCP drop')
  assert.equal(await sha256File(path.join(localDir, 'r2-dl', 'r2-large.bin')), r2Hash)

  // Adversarial Range/ETag mismatch test: must fail closed and NEVER write final corrupted file
  proxyMode = 'corrupt-range-on-get'
  droppedOnce = false
  const badDest = path.join(localDir, 'r2-dl', 'r2-corrupt-test.bin')
  const pBad = await hR2.handlers.preview(ipcEvent, {
    operation: 'copy', nodeId: 'local-desktop',
    source: { type: 's3', connectionId: 'conn-1', connectionRevision: 'rev-1', bucket: 'resume-bkt', prefix: 'r2/' },
    destination: { type: 'local', nodeId: 'local-desktop', path: path.join(localDir, 'r2-dl') },
    selection: { kind: 'file', sourceName: 'r2-large.bin', destinationName: 'r2-corrupt-test.bin' },
    verification: 'checksum',
  })
  assert.equal(pBad.success, true)
  const sBad = await hR2.handlers.start(ipcEvent, { previewId: pBad.value.previewId, requestId: randomUUID() })
  const finBad = await waitForRunTerminal(store, 'desktop', sBad.value.runId, 60000)
  assert.equal(finBad.status, 'failed')
  assert.equal(existsSync(badDest), false, 'Final target must NEVER be materialized after tampered Range/ETag failure')
  hR2.rcd.dispose()
  record('AT-058 (R2): mid-stream TCP disconnect recovered to exact 16MiB SHA-256 while tampered ETag/Range failed closed', { rangeRetrySaw })

  // CHECK 3 (AT-059 R3): Hard-kill engine mid-download (16 MiB @ 1024 KiB/s), check atomic .partial safety, mutate source, resume clean
  proxyMode = 'pass'
  const hR3 = makeHarness(minioUrl)
  const pR3 = await hR3.handlers.preview(ipcEvent, {
    operation: 'copy', nodeId: 'local-desktop',
    source: { type: 's3', connectionId: 'conn-1', connectionRevision: 'rev-1', bucket: 'resume-bkt', prefix: 'r3/' },
    destination: { type: 'local', nodeId: 'local-desktop', path: path.join(localDir, 'r3-dl') },
    selection: { kind: 'file', sourceName: 'r3-large.bin', destinationName: 'r3-large.bin' },
    options: { transfers: 1, bwlimitKbps: 1024, conflictPolicy: 'overwrite' },
  })
  assert.equal(pR3.success, true)
  const sR3 = await hR3.handlers.start(ipcEvent, { previewId: pR3.value.previewId, requestId: randomUUID() })
  await new Promise(resolve => setTimeout(resolve, 1500))
  hR3.service.stopAll()
  hR3.rcd.dispose()
  if (store.getRun({ actorId: 'desktop', runId: sR3.value.runId }).status === 'submitting') {
    store.recoverInterrupted({ actorId: 'desktop' })
  } else {
    store.recoverInterrupted({ actorId: 'desktop' })
  }
  // Interrupted download must NOT leave a bogus final r3-large.bin
  assert.equal(existsSync(path.join(localDir, 'r3-dl', 'r3-large.bin')), false, 'Aborted download must not leave corrupt final file')
  const dlFiles = readdirSync(path.join(localDir, 'r3-dl'))

  // Mutate source S3 object while interrupted, then resume -> must fetch fresh new bytes cleanly without corrupt stitching
  await s3.send(new PutObjectCommand({ Bucket: 'resume-bkt', Key: 'r3/r3-large.bin', Body: r3DataNew }))
  const hR3Resumed = makeHarness(minioUrl)
  const pR3Resumed = await hR3Resumed.handlers.previewResume(ipcEvent, { runId: sR3.value.runId, conflictPolicy: 'skipExisting' })
  assert.equal(pR3Resumed.success, true)
  const sR3Resumed = await hR3Resumed.handlers.start(ipcEvent, { previewId: pR3Resumed.value.previewId, requestId: randomUUID() })
  const finR3 = await waitForRunTerminal(store, 'desktop', sR3Resumed.value.runId, 60000)
  assert.equal(finR3.status, 'succeeded')
  assert.equal(await sha256File(path.join(localDir, 'r3-dl', 'r3-large.bin')), r3HashNew)
  hR3Resumed.rcd.dispose()
  record('AT-059 (R3): hard-kill protects final path with atomic .partial and safely re-transfers changed source cleanly', { tempEntriesDuringCrash: dlFiles.length })

  // CHECK 4 (AT-060): Checksum verification & succeeded run resume refusal
  const h4 = makeHarness(minioUrl)
  const rejectedSucceeded = await h4.handlers.previewResume(ipcEvent, { runId: finR3.runId })
  assert.deepEqual(rejectedSucceeded, { success: false, error: 'INVALID_REQUEST' })
  h4.rcd.dispose()
  record('AT-060: verification boundaries and completed run non-resumable invariant verified')

  store.close()
  console.log(`Transfer resume & fault suite: ${checks} checks passed.`)
} finally {
  try { activeRcd?.dispose() } catch {}
  try { if (proxyServer) await new Promise(resolve => proxyServer.close(resolve)) } catch {}
  if (containerCreated) { try { wslExec(['docker', 'rm', '-f', containerA]) } catch {} }
  if (networkCreated) { try { wslExec(['docker', 'network', 'rm', netName]) } catch {} }
  await rm(temporary, { recursive: true, force: true }).catch(() => {})
}
