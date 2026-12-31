import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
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
const require = createRequire(import.meta.url)
const electronRequire = createRequire(require.resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const binary = path.join(root, 'bin', process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`)
const credential = JSON.parse(spawnSync('wsl.exe', ['-d', 'Ubuntu-20.04', '--', 'python3', '-c',
  `import json;print(json.dumps(json.load(open('/home/kinboy/.mc/config.json'))['aliases']['${profile}']))`],
  { encoding: 'utf8', windowsHide: true }).stdout)

const temporary = await mkdtemp(path.join(root, '.tmp', 'run-ipc-electron-'))
try {
  const compiled = path.join(temporary, 'compiled')
  await mkdir(compiled, { recursive: true })
  const program = ts.createProgram([
    'electron/common/storage-workbench/copy-spec.ts', 'electron/common/storage-workbench/durable-copy.ts',
    'electron/main/storage-workbench/spec-compiler.ts', 'electron/main/storage-workbench/rcd-service.ts',
    'electron/main/storage-workbench/copy-preview.ts', 'electron/main/storage-workbench/copy-runner.ts',
    'electron/main/storage-workbench/copy-service.ts', 'electron/main/storage-workbench/browse-handler.ts',
    'electron/main/storage-workbench/run-handler.ts', 'electron/main/storage-workbench/copy-store-client.ts',
    'electron/main/storage-workbench/durable-copy-worker.ts',
    'electron/main/storage-workbench/durable-copy-store.ts',
    'electron/main/storage-workbench/local-roots.ts',
    'electron/main/storage-workbench/read-only-browse.ts', 'electron/main/storage-workbench/connection-repository.ts',
    'electron/main/storage-workbench/connection-persistence.ts', 'src/common/storage-connection.ts',
    'src/common/directory-navigation.ts', 'src/common/file-list-window.ts',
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

  const { copyFileSync } = await import('node:fs')
  copyFileSync(path.join(compiled, 'electron/main/storage-workbench/durable-copy-worker.js'),
    path.join(compiled, 'electron/main/storage-workbench/copy-store-worker.cjs'))
  const { symlinkSync } = await import('node:fs')
  symlinkSync(path.join(root, 'node_modules'), path.join(compiled, 'node_modules'), 'junction')

  const fixtureDirectory = path.join(temporary, 'fixture')
  await mkdir(path.join(fixtureDirectory, 'profile'), { recursive: true })
  const env = { ...process.env, BUCKETVIEW_TEST_ENDPOINT: endpoint, BUCKETVIEW_TEST_REGION: region,
    BUCKETVIEW_TEST_BUCKET: bucket, BUCKETVIEW_TEST_PREFIX: prefix,
    BUCKETVIEW_TEST_KEY: credential.accessKey, BUCKETVIEW_TEST_SECRET: credential.secretKey }
  delete env.ELECTRON_RUN_AS_NODE
  const result = spawnSync(require('electron'),
    [path.join(root, 'scripts/fixtures/run-ipc-electron.cjs'), compiled, fixtureDirectory, binary],
    { cwd: root, env, windowsHide: true, timeout: 120000, encoding: 'utf8' })
  if (result.stdout) process.stdout.write(result.stdout.split(/\r?\n/).filter(line => line && !line.startsWith('RUN_IPC_REPORT=')).join('\n') + '\n')
  assert.equal(result.error, undefined, 'Electron run IPC fixture did not complete')
  assert.equal(result.status, 0, `Electron run IPC failed: ${result.stderr}`)
  const marker = result.stdout.split(/\r?\n/).find(line => line.startsWith('RUN_IPC_REPORT='))
  assert.ok(marker, 'Electron did not report run evidence')
  const evidence = JSON.parse(marker.slice('RUN_IPC_REPORT='.length))
  console.log('PASS ' + JSON.stringify(evidence))

  const cleanupEnv = { ...process.env, RCLONE_CONFIG: '', RCLONE_S3_PROVIDER: 'Other',
    RCLONE_S3_ENDPOINT: endpoint, RCLONE_S3_REGION: region, RCLONE_S3_ACCESS_KEY_ID: credential.accessKey,
    RCLONE_S3_SECRET_ACCESS_KEY: credential.secretKey, RCLONE_S3_FORCE_PATH_STYLE: 'true' }
  const purge = spawnSync(binary, ['purge', `:s3:${bucket}/${evidence.remotePrefix}`],
    { encoding: 'utf8', env: cleanupEnv, windowsHide: true })
  assert.equal(purge.status, 0, purge.stderr)
  console.log('Electron run IPC: preview, approval, execution, persistence and cleanup passed against a real MinIO bucket.')
  console.log('This exercises the assembled main-process services. Renderer UI wiring is not claimed.')
} finally {
  await rm(temporary, { recursive: true, force: true })
}
