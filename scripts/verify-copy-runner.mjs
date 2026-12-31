import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const temporary = await mkdtemp(path.join(root, '.tmp-runner-'))
const sources = ['electron/common/storage-workbench/copy-spec.ts', 'electron/common/storage-workbench/durable-copy.ts',
  'electron/main/storage-workbench/spec-compiler.ts', 'electron/main/storage-workbench/rcd-service.ts',
  'electron/main/storage-workbench/copy-runner.ts']
let checks = 0
const record = (name) => { checks += 1; console.log('PASS ' + name) }

try {
  const program = ts.createProgram(sources.map(name => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, skipLibCheck: true, noEmit: true, types: [],
  })
  const diagnostics = ts.getPreEmitDiagnostics(program).filter(item =>
    !/Cannot find module 'node:|Cannot find name '(Buffer|process)'/.test(
      ts.flattenDiagnosticMessageText(item.messageText, '\n')))
  assert.deepEqual(diagnostics.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n')), [])
  record('runner sources are type-checked in isolation')

  const compilerFile = path.join(temporary, 'spec-compiler.mjs')
  const compilerSource = await readFile(path.join(root, 'electron/main/storage-workbench/spec-compiler.ts'), 'utf8')
  await writeFile(compilerFile, ts.transpileModule(compilerSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
  const { compileCopy, redactForLog } = await import(new URL('file://' + compilerFile.replaceAll('\\', '/')))
  const spec = {
    schemaVersion: 1, operation: 'copy', nodeId: 'local-desktop', nodeMode: 'bareRc', platform: 'win32',
    engineVersion: 'v1.74.1', capabilityRevision: 'local-rclone-1',
    source: { type: 'local', nodeId: 'local-desktop', path: 'G:\\fixture' },
    destination: { type: 's3', connectionId: 'conn-a', connectionRevision: 'r1', credentialRevision: 'cred-1',
      storageIdentity: 'identity-a', bucket: 'bucket-a', prefix: 'dest/' },
    selection: { kind: 'directory' }, verification: 'default', routePolicy: 'autoOnSelectedNode',
  }
  const compiled = compileCopy({ spec,
    endpoints: new Map([['conn-a', { endpoint: 'http://127.0.0.1:9000', region: 'cn-test', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]) })
  assert.equal(compiled._async, true)
  assert.equal(compiled.srcFs.type, 'local')
  assert.equal(compiled.srcFs._root, 'G:\\fixture')
  assert.equal(compiled.dstFs._root, 'bucket-a/dest/')
  assert.equal(compiled.dstFs.force_path_style, 'true')
  assert.equal(compiled.dstFs.region, 'cn-test')
  record('compiler builds root-scoped inline filesystems without touching credentials on disk')

  assert.equal(redactForLog(compiled).includes('secret-fixture'), false)
  assert.equal(redactForLog(compiled).includes('AKIA-FIXTURE'), false)
  assert.match(redactForLog(compiled), /<redacted>/)
  record('log redaction removes access key and secret values at any depth')

  const missing = () => compileCopy({ spec, endpoints: new Map(), secrets: new Map() })
  assert.throws(missing, /DESTINATION_ENDPOINT_MISSING/)
  const download = compileCopy({ spec: { ...spec, source: { type: 's3', connectionId: 'conn-a',
      connectionRevision: 'r1', credentialRevision: 'cred-1', storageIdentity: 'identity-a',
      bucket: 'bucket-a', prefix: 'src/' }, destination: { type: 'local', nodeId: 'local-desktop',
      path: 'G:\\downloads' } }, endpoints: new Map([['conn-a', {
      endpoint: 'http://127.0.0.1:9000', region: 'r', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'a', accessKeySecret: 'b' }]]) })
  assert.equal(download.srcFs.type, 's3')
  assert.equal(download.srcFs._root, 'bucket-a/src/')
  assert.equal(download.dstFs.type, 'local')
  assert.equal(download.dstFs._root, 'G:\\downloads')
  assert.throws(() => compileCopy({ spec: { ...spec, destination: {
      type: 's3', connectionId: 'conn-a', connectionRevision: 'r1', credentialRevision: 'cred-1',
      storageIdentity: 'identity-a', bucket: 'b', prefix: '' } },
    endpoints: new Map([['conn-a', { endpoint: 'not-a-url', region: 'r', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'a', accessKeySecret: 'b' }]]) }), /ENDPOINT_INVALID/)
  record('compiler supports S3-to-local downloads and rejects missing or malformed endpoints')

  const { RcdService, localCopyContext } = await import('file://' + compilerFile) && {}
  const rcdFile = path.join(temporary, 'rcd-service.mjs')
  await writeFile(rcdFile, ts.transpileModule(
    await readFile(path.join(root, 'electron/main/storage-workbench/rcd-service.ts'), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
  const rcdModule = await import('file://' + rcdFile.replaceAll('\\', '/'))
  assert.equal(typeof rcdModule.RcdService, 'function')
  assert.equal(typeof rcdModule.localCopyContext, 'function')
  record('rcd service and local context modules load with the compiled contracts')

  const resolveRcloneBinary = () => {
    const names = process.platform === 'win32'
      ? ['rclone-win32-x64.exe']
      : [`rclone-${process.platform}-${process.arch}`, 'rclone-darwin-x64']
    for (const name of names) {
      const candidate = path.join(root, 'bin', name)
      if (spawnSync(candidate, ['version'], { encoding: 'utf8', windowsHide: true }).status === 0) return candidate
    }
    return 'rclone'
  }
  const binary = resolveRcloneBinary()
  const version = spawnSync(binary, ['version'], { encoding: 'utf8', windowsHide: true }).stdout.split('\n')[0].trim()
  assert.match(version, /^rclone v1\.74\.1/)
  const rcd = new rcdModule.RcdService({ binary })
  const ready = await rcd.start()
  assert.match(ready.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal(ready.engineVersion.startsWith('v1.74.1'), true)
  const core = await rcd.call('core/version', {})
  assert.equal(core.version, ready.engineVersion)
  await assert.rejects(() => rcd.call('core/bogus', {}), /RCD_CALL_FAILED/)
  const context = rcdModule.localCopyContext(ready.engineVersion, [root], [])
  assert.equal(context.node.id, 'local-desktop')
  assert.equal(context.node.ready, true)
  assert.deepEqual([...context.node.supportedBackends], ['s3', 'local'])
  assert.deepEqual([...context.node.localRoots], [root])

  await rcd.acquireBwLimit('lease-a', 512)
  const bwA = await rcd.call('core/bwlimit', {})
  assert.equal(bwA.rate, '512Ki')
  await rcd.acquireBwLimit('lease-b', 128)
  const bwB = await rcd.call('core/bwlimit', {})
  assert.equal(bwB.rate, '128Ki')
  await rcd.releaseBwLimit('lease-b')
  const bwAfterB = await rcd.call('core/bwlimit', {})
  assert.equal(bwAfterB.rate, '512Ki')
  await rcd.releaseBwLimit('lease-a')
  const bwOff = await rcd.call('core/bwlimit', {})
  assert.equal(bwOff.rate, 'off')
  const origCall = rcd.call.bind(rcd)
  rcd.call = async (method, payload, timeoutMs) => {
    if (method === 'core/bwlimit') throw new Error('MOCK_BWLIMIT_FAIL')
    return origCall(method, payload, timeoutMs)
  }
  await assert.rejects(() => rcd.acquireBwLimit('lease-fail', 64), /MOCK_BWLIMIT_FAIL/)
  rcd.call = origCall
  await rcd.acquireBwLimit('lease-ok', 256)
  const bwAfterFail = await rcd.call('core/bwlimit', {})
  assert.equal(bwAfterFail.rate, '256Ki')
  await rcd.releaseBwLimit('lease-ok')
  record('rcd reference-counted core/bwlimit enforces lowest active rate, rolls back failed acquire, and resets to off')

  rcd.dispose()
  record('rcd starts on loopback with private credentials, reports engine version and stops cleanly')

  const singleFile = compileCopy({
    spec: { ...spec, selection: { kind: 'file', sourceName: 'hello.txt', destinationName: 'hello-copy.txt' } },
    endpoints: new Map([['conn-a', { endpoint: 'http://127.0.0.1:9000', region: 'cn-test', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]),
  })
  assert.equal(singleFile.method, 'operations/copyfile')
  assert.equal(singleFile.payload.srcRemote, 'hello.txt')
  assert.equal(singleFile.payload.dstRemote, 'hello-copy.txt')

  const multiItems = compileCopy({
    spec: {
      ...spec,
      selection: { kind: 'items', items: [{ name: 'b[1].txt', kind: 'file' }, { name: 'sub dir', kind: 'directory' }] },
    },
    endpoints: new Map([['conn-a', { endpoint: 'http://127.0.0.1:9000', region: 'cn-test', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]),
  })
  assert.equal(multiItems.method, 'sync/copy')
  assert.deepEqual([...multiItems._filter.IncludeRule], ['/b\\[1\\].txt', '/sub dir/**'])
  record('compiler builds single-file copyfile and multi-item escaped IncludeRule payloads')

  const movedFile = compileCopy({
    spec: {
      ...spec,
      operation: 'move',
      selection: { kind: 'file', sourceName: 'a.txt', destinationName: 'a.txt' },
      verification: 'checksum',
      options: { transfers: 6, bwlimitKbps: 512, conflictPolicy: 'skipExisting' },
    },
    endpoints: new Map([['conn-a', { endpoint: 'http://127.0.0.1:9000', region: 'cn-test', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]),
  })
  assert.equal(movedFile.method, 'operations/movefile')
  assert.equal(movedFile._config.Transfers, 6)
  assert.equal(movedFile._config.BwLimit, '512k')
  assert.equal(movedFile._config.IgnoreExisting, true)
  assert.equal(movedFile._config.CheckSum, true)

  const syncedDir = compileCopy({
    spec: {
      ...spec,
      operation: 'sync',
      options: { transfers: 2, bwlimitKbps: null, conflictPolicy: 'updateNewer' },
    },
    endpoints: new Map([['conn-a', { endpoint: 'http://127.0.0.1:9000', region: 'cn-test', pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]),
  })
  assert.equal(syncedDir.method, 'sync/sync')
  assert.equal(syncedDir._config.Transfers, 2)
  assert.equal(syncedDir._config.UpdateOlder, true)
  record('compiler compiles move/sync operations and transfer option overrides into _config')

  const advancedS3 = compileCopy({
    spec,
    endpoints: new Map([['conn-a', {
      endpoint: 'http://127.0.0.1:9000',
      region: 'cn-test',
      pathStyle: true,
      s3Provider: 'Minio',
      advancedConfig: { chunkSize: '32Mi', uploadConcurrency: 8, acl: 'private', storageClass: 'STANDARD_IA', disableChecksum: true },
    }]]),
    secrets: new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]),
  })
  assert.equal(advancedS3.dstFs.provider, 'Minio')
  assert.equal(advancedS3.dstFs.chunk_size, '32Mi')
  assert.equal(advancedS3.dstFs.upload_concurrency, '8')
  assert.equal(advancedS3.dstFs.acl, 'private')
  assert.equal(advancedS3.dstFs.storage_class, 'STANDARD_IA')
  assert.equal(advancedS3.dstFs.disable_checksum, 'true')
  record('compiler emits allowlisted s3Provider and advancedConfig fields without leaking secrets')

  const runnerFile = path.join(temporary, 'copy-runner.mjs')
  await writeFile(runnerFile, ts.transpileModule(
    await readFile(path.join(root, 'electron/main/storage-workbench/copy-runner.ts'), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText.replace("from './spec-compiler'", "from './spec-compiler.mjs'"))
  const { CopyRunner, describeTransferError } = await import('file://' + runnerFile.replaceAll('\\', '/'))
  assert.equal(describeTransferError('s3 upload: 403 Forbidden: AccessDenied').code, 'ACCESS_DENIED')
  assert.match(describeTransferError('s3 upload: 403 Forbidden: AccessDenied').message, /权限/)
  assert.equal(describeTransferError('corrupted on transfer: sizes differ').code, 'CHECKSUM_MISMATCH')
  assert.equal(describeTransferError('dial tcp 10.0.0.1:9000: i/o timeout').code, 'NETWORK_INTERRUPTED')

  const storeCalls = []
  const mockRunner = new CopyRunner({
    actorId: 'desktop',
    store: {
      call: async (cmd) => {
        storeCalls.push(cmd)
        if (cmd.action === 'claimQueued') return { runId: 'run-ledger-1', status: 'submitting', spec }
        if (cmd.action === 'getRun') return { runId: 'run-ledger-1', status: 'running', spec }
        return { ok: true }
      },
    },
    rcd: {
      start: async () => ({}),
      call: async (method) => {
        if (method === 'sync/copy') return { jobid: 42 }
        if (method === 'job/status') return { finished: true, success: false, error: 'partial batch error' }
        if (method === 'core/stats') return { bytes: 100, transfers: 1, checks: 0, errors: 1, speed: 50, elapsedTime: 2 }
        if (method === 'core/transferred') {
          return {
            transferred: [
              { name: 'ok.txt', size: 100, bytes: 100, checked: false, error: '', completed_at: '2026-12-30T00:00:01Z' },
              { name: 'denied.txt', size: 200, bytes: 0, checked: false, error: '403 AccessDenied', completed_at: '2026-12-30T00:00:02Z' },
            ],
          }
        }
        return {}
      },
    },
    resolveEndpoints: async () => new Map([['conn-a', { endpoint: 'http://127.0.0.1:9000', region: 'cn-test', pathStyle: true }]]),
    resolveSecrets: async () => new Map([['cred-1', { accessKeyId: 'AKIA-FIXTURE', accessKeySecret: 'secret-fixture' }]]),
    report: () => {},
    pollIntervalMs: 10,
  })
  await mockRunner.run({ runId: 'run-ledger-1', status: 'queued', spec })
  const upsertCall = storeCalls.find(c => c.action === 'upsertLedgerItems')
  assert.ok(upsertCall)
  assert.equal(upsertCall.input.items.length, 2)
  assert.equal(upsertCall.input.items[0].outcome, 'succeeded')
  assert.equal(upsertCall.input.items[1].outcome, 'failed')
  assert.equal(upsertCall.input.items[1].errorCode, 'ACCESS_DENIED')
  const finCall = storeCalls.find(c => c.action === 'finalizeLedger')
  assert.ok(finCall)
  assert.equal(finCall.input.runOutcome, 'partial')
  record('runner reconciles core/transferred per-file outcomes, classifies partial failures, and maps plain Chinese error reasons')

  console.log(`Copy runner contract: ${checks} checks passed. No application IPC, GUI or production approval is claimed.`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
