import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const argumentsList = process.argv.slice(2)
const parse = (name, fallback) => { const i = argumentsList.indexOf(name); return i < 0 ? fallback : argumentsList[i + 1] }
const endpoint = parse('--endpoint')
const region = parse('--region')
const bucket = parse('--bucket')
const prefix = parse('--prefix')
const profile = parse('--mc-profile', 'testmos')
assert.ok(endpoint && region && bucket && prefix, 'Usage: --endpoint URL --region REGION --bucket BUCKET --prefix PREFIX')

const root = fileURLToPath(new URL('../', import.meta.url))
const binary = path.join(root, 'bin', process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`)
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const credential = JSON.parse(spawnSync('wsl.exe', ['-d', 'Ubuntu-20.04', '--', 'python3', '-c',
  `import json;print(json.dumps(json.load(open('/home/kinboy/.mc/config.json'))['aliases']['${profile}']))`],
  { encoding: 'utf8', windowsHide: true }).stdout)

const temporary = path.join(root, '.tmp', 'preview')
await mkdir(temporary, { recursive: true })
const workspace = await mkdtemp(path.join(temporary, 'run-'))
const compiled = path.join(workspace, 'compiled')
await mkdir(compiled, { recursive: true })
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }

try {
  const program = ts.createProgram(['electron/common/storage-workbench/copy-spec.ts',
    'electron/common/storage-workbench/durable-copy.ts', 'electron/main/storage-workbench/spec-compiler.ts',
    'electron/main/storage-workbench/rcd-service.ts', 'electron/main/storage-workbench/copy-preview.ts',
    'electron/main/storage-workbench/copy-runner.ts', 'electron/main/storage-workbench/copy-service.ts']
    .map(name => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true, esModuleInterop: true, skipLibCheck: true, outDir: compiled, rootDir: path.join(root, 'electron'),
    noEmitOnError: true, types: ['node'], typeRoots: [nodeTypes],
  })
  assert.equal(program.emit().emitSkipped, false)
  await writeFile(path.join(compiled, 'package.json'), '{"type":"commonjs"}\n')
  const requireCompiled = createRequire(path.join(compiled, 'index.cjs'))
  const { RcdService } = requireCompiled('./main/storage-workbench/rcd-service.js')
  const { buildPreview } = requireCompiled('./main/storage-workbench/copy-preview.js')
  record('preview modules compile')

  const rcd = new RcdService({ binary })
  const ready = await rcd.start()
  const remotePrefix = `${prefix}/preview-${Date.now().toString(36)}`
  const env = { ...process.env, RCLONE_CONFIG: '', RCLONE_S3_PROVIDER: 'Other', RCLONE_S3_ENDPOINT: endpoint,
    RCLONE_S3_REGION: region, RCLONE_S3_ACCESS_KEY_ID: credential.accessKey,
    RCLONE_S3_SECRET_ACCESS_KEY: credential.secretKey, RCLONE_S3_FORCE_PATH_STYLE: 'true' }
  const fixture = path.join(workspace, 'fixture')
  await mkdir(fixture, { recursive: true })
  for (const name of ['one.txt', 'two.txt', 'three.txt']) await writeFile(path.join(fixture, name), name + '\n')
  const upload = spawnSync(binary, ['copy', fixture, `:s3:${bucket}/${remotePrefix}`],
    { encoding: 'utf8', env, windowsHide: true })
  assert.equal(upload.status, 0, upload.stderr)

  const spec = {
    schemaVersion: 1, operation: 'copy', nodeId: 'local-desktop', nodeMode: 'bareRc', platform: 'win32',
    engineVersion: ready.engineVersion, capabilityRevision: 'local-rclone-1',
    source: { type: 's3', connectionId: 'minio-test', connectionRevision: 'rev-1', credentialRevision: 'cred-1',
      storageIdentity: 'minio-testmos', bucket, prefix: remotePrefix + '/' },
    destination: { type: 'local', nodeId: 'local-desktop', path: path.join(workspace, 'downloaded') },
    selection: { kind: 'directory' }, verification: 'default', routePolicy: 'autoOnSelectedNode',
  }
  const plan = await buildPreview({ spec, digest: 'a'.repeat(64), rcd, makeId: () => 'preview-1', itemLimit: 500,
    endpoints: new Map([['minio-test', { endpoint, region, pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: credential.accessKey, accessKeySecret: credential.secretKey }]]) })
  assert.equal(plan.action, 'copy')
  assert.equal(plan.completeness, 'complete')
  assert.equal(plan.itemCount, 3)
  assert.deepEqual(plan.items.map(item => item.path).sort(), ['one.txt', 'three.txt', 'two.txt'])
  assert.ok(plan.totalBytes > 0)
  assert.ok(plan.dryRunVerified)
  assert.ok(plan.expiresAt - plan.createdAt === 15 * 60 * 1000)
  record('preview lists exact source objects with sizes from a real dry-run and S3 enumeration')

  const truncated = await buildPreview({ spec, digest: 'a'.repeat(64), rcd, makeId: () => 'preview-2', itemLimit: 2,
    endpoints: new Map([['minio-test', { endpoint, region, pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: credential.accessKey, accessKeySecret: credential.secretKey }]]) })
  assert.equal(truncated.completeness, 'incomplete')
  assert.equal(truncated.truncated, true)
  assert.equal(truncated.items.length, 2)
  assert.equal(truncated.itemCount, 3)
  record('preview marks truncation instead of silently shortening the plan')

  await assert.rejects(() => buildPreview({ spec: { ...spec, source: { ...spec.source, bucket: bucket + '-missing-bucket' } },
    digest: 'a'.repeat(64), rcd, makeId: () => 'preview-3',
    endpoints: new Map([['minio-test', { endpoint, region, pathStyle: true }]]),
    secrets: new Map([['cred-1', { accessKeyId: credential.accessKey, accessKeySecret: credential.secretKey }]]) }),
    /PREVIEW/)
  record('preview fails closed when the backend rejects the request')

  const { CopyRunner } = requireCompiled('./main/storage-workbench/copy-runner.js')
  const transitions = []
  let runState = 'queued'
  let polls = 0
  const store = { call: async command => {
    transitions.push(command.action)
    if (command.action === 'claimQueued') runState = 'submitting'
    if (command.action === 'markSubmitted') runState = 'submitting'
    if (command.action === 'markRunning') runState = 'running'
    if (command.action === 'getRun') return { runId: 'run-cancel', status: polls++ >= 1 ? 'cancelling' : runState }
    if (command.action === 'markCancelled') runState = 'cancelled'
    if (command.action === 'markFinished') runState = command.input.status
    return { runId: 'run-cancel', status: runState, spec }
  } }
  const runner = new CopyRunner({ actorId: 'operator', store, rcd, pollIntervalMs: 100,
    resolveEndpoints: async () => new Map([['minio-test', { endpoint, region, pathStyle: true }]]),
    resolveSecrets: async () => new Map([['cred-1', { accessKeyId: credential.accessKey,
      accessKeySecret: credential.secretKey }]]),
    report: () => {} })
  await runner.run({ runId: 'run-cancel', status: 'queued', spec, stats: null })
  assert.equal(runState, 'cancelled')
  assert.ok(transitions.includes('markCancelled'))
  assert.equal(transitions.includes('markFinished'), false)
  record('runner honours a cancel request and ends as cancelled without claiming rollback')

  const { CopyService } = requireCompiled('./main/storage-workbench/copy-service.js')
  let cancelCalls = 0
  const service = new CopyService({ actorId: 'operator', rcd, makeId: () => 'preview-4',
    store: { call: async command => {
      if (command.action === 'requestCancel') { cancelCalls += 1; return { runId: command.input.runId, status: 'cancelling' } }
      return { runId: 'run-svc', status: 'queued', spec }
    } },
    resolveEndpoints: async () => new Map([['minio-test', { endpoint, region, pathStyle: true }]]),
    resolveSecrets: async () => new Map([['cred-1', { accessKeyId: credential.accessKey,
      accessKeySecret: credential.secretKey }]]) })
  const servicePlan = await service.preview(spec, 'b'.repeat(64))
  assert.equal(servicePlan.itemCount, 3)

  const filePlan = await service.preview({
    ...spec,
    selection: { kind: 'file', sourceName: 'two.txt', destinationName: 'two-renamed.txt' },
  }, 'c'.repeat(64))
  assert.equal(filePlan.itemCount, 1)
  assert.equal(filePlan.items[0].path, 'two.txt')
  assert.equal(filePlan.items[0].destinationPath, 'two-renamed.txt')

  const multiPlan = await service.preview({
    ...spec,
    selection: { kind: 'items', items: [{ name: 'one.txt', kind: 'file' }, { name: 'three.txt', kind: 'file' }] },
  }, 'd'.repeat(64))
  assert.equal(multiPlan.itemCount, 2)
  assert.deepEqual(multiPlan.items.map(item => item.path).sort(), ['one.txt', 'three.txt'])

  const cancelled = await service.cancel('run-svc')
  assert.equal(cancelled.status, 'cancelling')
  assert.equal(cancelCalls, 1)
  record('copy service delegates preview and cancel to the same trusted boundaries')

  const cleanup = spawnSync(binary, ['purge', `:s3:${bucket}/${remotePrefix}`], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(cleanup.status, 0, cleanup.stderr)
  rcd.dispose()
  console.log(`Preview and cancel: ${checks} checks passed against ${endpoint} (${region}).`)
  console.log('Preview uses real dry-run and enumeration. Cancel stops further transfers; it does not undo written objects.')
} finally {
  await rm(workspace, { recursive: true, force: true })
}
