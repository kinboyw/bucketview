import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const electronRequire = createRequire(require.resolve('electron/package.json'))
const temporary = await mkdtemp(path.join(os.tmpdir(), 'bucketview-native-credentials-'))
try {
  const compiled = path.join(temporary, 'compiled')
  const program = ts.createProgram(['electron/main/storage-workbench/connection-repository.ts',
    'electron/main/storage-workbench/connection-persistence.ts'].map(file => path.join(root, file)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true, esModuleInterop: true, skipLibCheck: true, noEmitOnError: true, types: ['node'],
    typeRoots: [path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))], rootDir: root, outDir: compiled,
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
  }))
  assert.equal(program.emit().emitSkipped, false)
  const fixtureDirectory = path.join(temporary, 'fixture')
  await mkdir(path.join(fixtureDirectory, 'profile'), { recursive: true })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  for (const phase of ['write', 'read', 'migrate', 'read-migrated']) {
    const result = spawnSync(require('electron'), [path.join(root, 'scripts/fixtures/connection-repository-electron.cjs'),
      compiled, fixtureDirectory, phase], { cwd: root, env, windowsHide: true, timeout: 30000, encoding: 'utf8' })
    assert.equal(result.error, undefined, 'Electron credential fixture did not complete')
    assert.equal(result.status, 0, `Electron ${phase} failed: ${result.stderr}`)
    const marker = result.stdout.split(/\r?\n/).find(line => line.startsWith('CONNECTION_REPOSITORY_REPORT='))
    assert.ok(marker, 'Electron did not provide repository evidence')
    console.log('PASS ' + marker.slice('CONNECTION_REPOSITORY_REPORT='.length))
  }
  console.log('Native credentials: isolated Electron encryption, v1 backup and migration, and cross-process reload passed. No real storage access or production profile was used.')
} finally {
  const resolved = path.resolve(temporary)
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()))
  assert.ok(path.basename(resolved).startsWith('bucketview-native-credentials-'))
  await rm(resolved, { recursive: true, force: true })
}
