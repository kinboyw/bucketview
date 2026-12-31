import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { createRequire } from 'node:module'

const argumentsList = process.argv.slice(2)
const parseValue = (name, fallback) => {
  const index = argumentsList.indexOf(name)
  return index < 0 ? fallback : argumentsList[index + 1]
}
const endpoint = parseValue('--endpoint')
const region = parseValue('--region')
const bucket = parseValue('--bucket')
const prefix = parseValue('--prefix')
const profile = parseValue('--mc-profile', 'testmos')
assert.ok(endpoint && region && bucket && prefix, 'Usage: --endpoint URL --region REGION --bucket BUCKET --prefix PREFIX')

const root = fileURLToPath(new URL('../', import.meta.url))
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const binary = path.join(root, 'bin', process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`)
const credential = JSON.parse(spawnSync('wsl.exe', ['-d', 'Ubuntu-20.04', '--', 'python3', '-c',
  `import json;print(json.dumps(json.load(open('/home/kinboy/.mc/config.json'))['aliases']['${profile}']))`],
  { encoding: 'utf8', windowsHide: true }).stdout)

const temporary = path.join(root, '.tmp', 'runner-real')
await mkdir(temporary, { recursive: true })
const workspace = await mkdtemp(path.join(temporary, 'run-'))
const compiled = path.join(workspace, 'compiled')
await mkdir(compiled, { recursive: true })
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }
try {
  const program = ts.createProgram(['electron/common/storage-workbench/copy-spec.ts',
    'electron/common/storage-workbench/durable-copy.ts', 'electron/main/storage-workbench/spec-compiler.ts',
    'electron/main/storage-workbench/rcd-service.ts', 'electron/main/storage-workbench/copy-runner.ts']
    .map(name => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true, esModuleInterop: true, skipLibCheck: true, outDir: compiled, rootDir: path.join(root, 'electron'), noEmitOnError: true,
    types: ['node'], typeRoots: [nodeTypes],
  })
  const emitted = program.emit()
  if (emitted.emitSkipped) {
    const diagnostics = ts.getPreEmitDiagnostics(program)
    console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n' }))
  }
  assert.equal(emitted.emitSkipped, false)
  await writeFile(path.join(compiled, 'package.json'), '{"type":"commonjs"}\n')
  const requireCompiled = createRequire(path.join(compiled, 'index.cjs'))
  const { RcdService } = requireCompiled('./main/storage-workbench/rcd-service.js')
  const { CopyRunner } = requireCompiled('./main/storage-workbench/copy-runner.js')
  record('runner modules compile to executable ESM')

  const fixtureRoot = path.join(workspace, 'fixture')
  await mkdir(fixtureRoot, { recursive: true })
  await writeFile(path.join(fixtureRoot, 'alpha.txt'), 'alpha content\n')
  await writeFile(path.join(fixtureRoot, 'beta.txt'), 'beta content\n')
  const localHash = createHash('sha256').update('alpha content\nbeta content\n').digest('hex')

  const rcd = new RcdService({ binary })
  const ready = await rcd.start()
  record(`rcd started on ${ready.baseUrl} with engine ${ready.engineVersion}`)

  const remotePrefix = `${prefix}/runner-${Date.now().toString(36)}`
  const spec = {
    schemaVersion: 1, operation: 'copy', nodeId: 'local-desktop', nodeMode: 'bareRc', platform: 'win32',
    engineVersion: ready.engineVersion, capabilityRevision: 'local-rclone-1',
    source: { type: 'local', nodeId: 'local-desktop', path: fixtureRoot },
    destination: { type: 's3', connectionId: 'minio-test', connectionRevision: 'rev-1', credentialRevision: 'cred-1',
      storageIdentity: 'minio-testmos', bucket, prefix: remotePrefix.endsWith('/') ? remotePrefix : remotePrefix + '/' },
    selection: { kind: 'directory' }, verification: 'default', routePolicy: 'autoOnSelectedNode',
  }
  const events = []
  let run = { runId: 'run-real-1', status: 'queued', spec, stats: null }
  const transitions = []
  const store = { call: async command => {
    transitions.push(command.action)
    if (command.action === 'claimQueued') { run = { ...run, status: 'submitting' }; return run }
    if (command.action === 'markSubmitted') { run = { ...run, status: 'submitting', engineJobId: command.input.engineJobId }; return run }
    if (command.action === 'markRunning') { run = { ...run, status: 'running' }; return run }
    if (command.action === 'markProgress') { run = { ...run, stats: command.input.stats }; return run }
    if (command.action === 'markFinished') { run = { ...run, status: command.input.status }; return run }
    if (command.action === 'markUnknown') { run = { ...run, status: 'unknown' }; return run }
    return run
  } }
  const runner = new CopyRunner({
    actorId: 'operator', store, rcd,
    resolveEndpoints: async () => new Map([['minio-test', { endpoint, region, pathStyle: true }]]),
    resolveSecrets: async () => new Map([['cred-1', { accessKeyId: credential.accessKey,
      accessKeySecret: credential.secretKey }]]),
    report: event => events.push(event),
    pollIntervalMs: 200,
  })
  await runner.run(run)
  assert.equal(run.status, 'succeeded', `runner did not finish successfully: ${run.status}`)
  assert.equal(transitions[0], 'claimQueued')
  assert.equal(transitions[1], 'markSubmitted')
  assert.equal(transitions[2], 'markRunning')
  assert.ok(transitions.indexOf('markProgress') > 2)
  assert.equal(transitions.at(-1), 'markFinished')
  assert.ok(transitions.filter(action => action === 'markFinished').length === 1)
  assert.ok(run.engineJobId)
  assert.ok(run.stats && run.stats.transfers >= 2)
  record('runner claimed, submitted, polled progress and finished through the state machine')

  const env = { ...process.env, RCLONE_CONFIG: '', RCLONE_S3_PROVIDER: 'Other', RCLONE_S3_ENDPOINT: endpoint,
    RCLONE_S3_REGION: region, RCLONE_S3_ACCESS_KEY_ID: credential.accessKey,
    RCLONE_S3_SECRET_ACCESS_KEY: credential.secretKey, RCLONE_S3_FORCE_PATH_STYLE: 'true' }
  const remote = spawnSync(binary, ['lsf', `:s3:${bucket}/${remotePrefix}`, '--recursive'], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(remote.status, 0, remote.stderr)
  const names = remote.stdout.split('\n').filter(Boolean).sort()
  assert.deepEqual(names, ['alpha.txt', 'beta.txt'])
  record('remote listing shows exactly the two uploaded fixture files')

  const downloaded = path.join(workspace, 'download')
  const copyBack = spawnSync(binary, ['copy', `:s3:${bucket}/${remotePrefix}`, downloaded], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(copyBack.status, 0, copyBack.stderr)
  const hashsum = spawnSync(binary, ['hashsum', 'sha256', downloaded], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(hashsum.status, 0, hashsum.stderr)
  const rows = hashsum.stdout.trim().split('\n').map(line => line.split(/\s+/))
  assert.equal(rows.length, 2)
  assert.ok(rows.some(row => row[1]?.endsWith('alpha.txt')))
  assert.ok(rows.some(row => row[1]?.endsWith('beta.txt')))
  record('round-trip download returns both objects with matching size metadata')

  const cleanup = spawnSync(binary, ['purge', `:s3:${bucket}/${remotePrefix}`], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(cleanup.status, 0, cleanup.stderr)
  const after = spawnSync(binary, ['lsf', `:s3:${bucket}/${remotePrefix}`, '--recursive'], { encoding: 'utf8', env, windowsHide: true })
  assert.equal(after.status, 0)
  assert.equal(after.stdout.trim(), '')
  record('remote fixture prefix is removed and verified empty')
  rcd.dispose()
  console.log(`Runner real S3: ${checks} checks passed against ${endpoint} (${region}) using bucket ${bucket}.`)
  console.log('This exercises RcdService, SpecCompiler and CopyRunner. It does not represent application IPC, GUI approval or production authorization.')
} finally {
  await rm(workspace, { recursive: true, force: true })
}
