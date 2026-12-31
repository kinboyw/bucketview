import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { createRequire } from 'node:module'

const argumentsList = process.argv.slice(2)
assert(argumentsList.length === 0 || (argumentsList.length === 2 && argumentsList[0] === '--report' && argumentsList[1]), 'Use --report FILE to save successful evidence')
const root = fileURLToPath(new URL('../', import.meta.url))
const startedAt = new Date().toISOString()
const sources = [
  'electron/common/storage-workbench/copy-spec.ts',
  'electron/common/storage-workbench/durable-copy.ts',
  'electron/main/storage-workbench/durable-copy-store.ts',
  'electron/main/storage-workbench/durable-copy-worker.ts'
]
const fixture = 'scripts/fixtures/durable-copy-store.cjs'
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const temporary = await mkdtemp(path.join(root, '.tmp-durable-copy-'))
try {
  const program = ts.createProgram(sources.map((name) => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true, esModuleInterop: true, skipLibCheck: true, noEmitOnError: true, types: ['node'], typeRoots: [nodeTypes],
    rootDir: path.join(root, 'electron'), outDir: temporary
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root, getCanonicalFileName: (name) => name, getNewLine: () => '\n'
  }))
  assert.equal(program.emit().emitSkipped, false)
  await writeFile(path.join(temporary, 'package.json'), '{"type":"commonjs"}\n')
  const require = createRequire(import.meta.url)
  const result = spawnSync(require('electron'), [path.join(root, fixture), temporary, root], {
    cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024
  })
  if (result.stdout) process.stdout.write(result.stdout.split(/\r?\n/).filter((line) => line && !line.startsWith('DURABLE_COPY_REPORT=')).join('\n') + '\n')
  if (result.stderr) process.stderr.write(result.stderr)
  assert.equal(result.error, undefined, 'Electron fixture did not complete')
  assert.equal(result.status, 0, 'Durable copy store checks failed')
  const marker = result.stdout.split(/\r?\n/).find((line) => line.startsWith('DURABLE_COPY_REPORT='))
  assert(marker, 'Native fixture did not return evidence')
  const evidence = JSON.parse(marker.slice('DURABLE_COPY_REPORT='.length))
  if (argumentsList[1]) {
    const hashes = {}
    for (const name of [...sources, fixture, 'scripts/verify-durable-copy-store.mjs']) {
      hashes[name] = createHash('sha256').update(await readFile(path.join(root, name))).digest('hex')
    }
    await writeFile(argumentsList[1], JSON.stringify({
      specVersion: '0.10', startedAt, completedAt: new Date().toISOString(),
      status: 'passed', evidence: ['M', 'L'], ...evidence, strictTypeScript: true, hashes,
      acceptance: ['AT-086', 'AT-087', 'AT-096', 'AT-098'], releaseGatesPassed: false,
      scope: 'Isolated worker-thread SQLite repository with trusted approval fixtures. No production authorization, preview approval service, application IPC, queue switch, engine submission, GUI, S3 transfer, complete restart recovery or packaging proof.'
    }, null, 2) + '\n')
  }
} finally {
  const resolved = await realpath(temporary)
  const workspace = await realpath(root)
  const relative = path.relative(workspace, resolved)
  assert(relative && !path.isAbsolute(relative) && !relative.startsWith('..') && path.basename(resolved).startsWith('.tmp-durable-copy-'))
  await rm(resolved, { recursive: true, force: true })
}
