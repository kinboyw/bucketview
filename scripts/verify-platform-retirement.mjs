import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'

const sourceNames = [
  'electron/preload/drivelist/win32.ts',
  'electron/preload/drivelist/index.ts',
  'electron/preload/index.ts',
  'electron/preload/storage/fuse.ts',
  'electron/common/secret-crypto.ts',
  'electron/preload/storage/transfer.ts',
  'electron/common/plugins/manager.ts',
]

const sources = new Map()
for (const name of sourceNames) {
  sources.set(name, await readFile(new URL(`../${name}`, import.meta.url), 'utf8'))
}

function compile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText
}

function loadModule(name, dependencies) {
  const mod = { exports: {} }
  vm.runInNewContext(compile(sources.get(name)), {
    module: mod,
    exports: mod.exports,
    require: (specifier) => {
      assert(Object.hasOwn(dependencies, specifier), `Unexpected dependency: ${specifier}`)
      return dependencies[specifier]
    },
    process: dependencies.process ?? process,
    Buffer,
    console,
  }, { timeout: 1000, filename: name })
  return mod.exports
}

let checks = 0
async function verify(label, action) {
  await action()
  checks += 1
  console.log(`PASS ${label}`)
}

await verify('WP-19-B: win32 discovery uses only GetLogicalDrives and rejects net use fallback', async () => {
  const win32Src = sources.get('electron/preload/drivelist/win32.ts')
  assert.equal(/exec(?:File|Sync)?\s*\(/.test(win32Src), false)
  assert.equal(win32Src.includes('child_process'), false)

  const modOk = loadModule('electron/preload/drivelist/win32.ts', {
    koffi: { load: () => ({ func: () => () => 4 }) }, // C: only
  })
  const okRes = await new Promise((resolve) => modOk.execDriveList((err, drives) => resolve({ err, drives })))
  assert.equal(okRes.err, null)
  assert.deepEqual([...okRes.drives.map(d => d.mountpoint)], ['C:'])

  const modFail = loadModule('electron/preload/drivelist/win32.ts', {
    koffi: { load: () => { throw new Error('native unavailable') } },
  })
  const failRes = await new Promise((resolve) => modFail.execDriveList((err, drives) => resolve({ err, drives })))
  assert.match(failRes.err?.message || '', /DRIVE_DISCOVERY_UNAVAILABLE/)
  assert.equal(failRes.drives, undefined)
})

await verify('WP-19-B: drivelist surfaces failure state in snapshot and rejects empty masquerade', async () => {
  const providerFail = { execDriveList: (cb) => cb(new Error('DRIVE_DISCOVERY_UNAVAILABLE')) }
  const dl = loadModule('electron/preload/drivelist/index.ts', {
    'node:os': { platform: () => 'win32' },
    './win32': providerFail,
    './posix': providerFail,
  })
  const snap = await dl.getDriveSnapshot()
  assert.equal(snap.status, 'unavailable')
  assert.deepEqual([...snap.drives], [])
  assert.equal(snap.errorCode, 'DRIVE_DISCOVERY_UNAVAILABLE')
  await assert.rejects(() => dl.getDriveList(), /DRIVE_DISCOVERY_UNAVAILABLE/)
})

await verify('WP-19-B: preload availableDriveLetters never runs sync A-Z existsSync or assumes free on failure', async () => {
  const filename = 'electron/preload/index.ts'
  const source = ts.createSourceFile(filename, sources.get(filename), ts.ScriptTarget.Latest, true)
  let method
  const visit = (node) => {
    if (ts.isCallExpression(node)
      && node.expression.getText(source) === 'contextBridge.exposeInMainWorld'
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'fuse'
      && ts.isObjectLiteralExpression(node.arguments[1])) {
      method = node.arguments[1].properties.find(
        p => ts.isMethodDeclaration(p) && p.name.getText(source) === 'availableDriveLetters',
      )
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert(method && ts.isMethodDeclaration(method), 'availableDriveLetters missing')
  const expr = ts.factory.createFunctionExpression(undefined, undefined, undefined, undefined, method.parameters, method.type, method.body)
  const text = ts.createPrinter().printNode(ts.EmitHint.Expression, expr, source)
  assert.equal(text.includes('existsSync'), false)

  const discoverZero = vm.runInNewContext(compile(`const fn = ${text};`) + '\nfn;', {
    nodeOs: { platform: () => 'win32' },
    getKernel32LogicalDrivesBitmask: () => 0,
  }, { timeout: 1000 })
  assert.deepEqual([...discoverZero()], [], 'unavailable bitmask must return [] instead of 26 free letters')

  const discoverCD = vm.runInNewContext(compile(`const fn = ${text};`) + '\nfn;', {
    nodeOs: { platform: () => 'win32' },
    getKernel32LogicalDrivesBitmask: () => (1 << 2) | (1 << 3), // C: and D: occupied
  }, { timeout: 1000 })
  const free = discoverCD()
  assert.equal(free.includes('C:'), false)
  assert.equal(free.includes('D:'), false)
  assert.equal(free.includes('Z:'), true)
})

await verify('WP-19-C/D & WP-13: fuse retires ghost drive nuke, vfs cache unlink, rc-no-auth, and unverified kill', async () => {
  const fuseSrc = sources.get('electron/preload/storage/fuse.ts')
  assert.equal(fuseSrc.includes('removeWindowsDriveMapping'), false)
  assert.equal(fuseSrc.includes('cleanupGhostDrive'), false)
  assert.equal(fuseSrc.includes('--rc-no-auth'), false)
  assert.equal(fuseSrc.includes('getMountConfig'), false)
  assert.equal(fuseSrc.includes('WNetCancelConnection2W'), false)
  assert.equal(fuseSrc.includes('DefineDosDeviceW'), false)
  assert.equal(fuseSrc.includes('setTimeout(() => scrubMountConfigSecrets'), false)

  const fuseAst = ts.createSourceFile('electron/preload/storage/fuse.ts', fuseSrc, ts.ScriptTarget.Latest, true)
  const rcCheckDecl = fuseAst.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'rcResponseHasError')
  assert(rcCheckDecl, 'rcResponseHasError missing')
  const rcResponseHasError = vm.runInNewContext(compile(`const fn = ${rcCheckDecl.getText(fuseAst)};`) + '\nfn;', {}, { timeout: 1000 })
  assert.equal(rcResponseHasError({ status: 200, body: '{invalid-json' }), true)
  assert.equal(rcResponseHasError({ status: 200, body: '{"error":"boom"}' }), true)
  assert.equal(rcResponseHasError({ status: 200, body: '{"forgotten":[]}' }), false)

  const managedDecl = fuseAst.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'isManagedRcloneProcess')
  assert(managedDecl, 'isManagedRcloneProcess missing')
  const isManagedNoSession = vm.runInNewContext(compile(`const fn = ${managedDecl.getText(fuseAst)};`) + '\nfn;', {
    rcSessions: new Map(),
    getProcessExeName: () => 'C:\\bin\\rclone.exe',
  }, { timeout: 1000 })
  assert.equal(isManagedNoSession(12345, 60000, 'target-1'), false, 'process name alone must never establish ownership')

  const fakeDeps = {
    'node:os': { devNull: '/dev/null', platform: () => 'win32' },
    'node:fs': { existsSync: () => false, mkdirSync: () => {}, unlinkSync: () => { throw new Error('SHOULD_NOT_UNLINK') } },
    'node:path': { join: (...a) => a.join('/'), dirname: p => p, isAbsolute: () => true },
    child_process: {},
    'node:http': {},
    'node:net': {},
    'node:crypto': { createHash: () => ({ update: () => ({ digest: () => '0'.repeat(32) }) }), randomBytes: () => Buffer.alloc(24) },
    '../drivelist': { getDriveSnapshot: async () => ({ status: 'unavailable', drives: [], errorCode: 'DRIVE_DISCOVERY_UNAVAILABLE' }) },
    '../../common': { Platform: { windows: () => true }, sleep: async () => {} },
    'electron-store': class { constructor() { this.path = '/tmp/store.json' } get() {} set() {} delete() {} has() { return false } },
    '../../common/secret-crypto': { decryptConnectionSecrets: c => c, encryptConnectionSecrets: c => c },
  }
  const fuseMod = loadModule('electron/preload/storage/fuse.ts', fakeDeps)
  assert.throws(() => fuseMod.Fuse.deleteVfsDiskCache('c1', 'bkt', '', ['a.exe'], '/tmp/cache'), /RETIRED_UNSAFE_OPERATION/)
  await assert.rejects(() => fuseMod.Fuse.preMountCleanup({ id: 't1', bucket: 'bkt', mountPoint: 'Z:' }), /RETIRED_UNSAFE_OPERATION/)
  await assert.rejects(() => fuseMod.Fuse.driveList(), /DRIVE_DISCOVERY_UNAVAILABLE/)
})

await verify('WP-19-D: secret-crypto fails closed and transfer.ts rejects cwd DB fallback; plugins remove winget/brew', async () => {
  const secMod = loadModule('electron/common/secret-crypto.ts', {
    electron: { safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.from('x'), decryptString: () => 'x' } },
  })
  assert.throws(() => secMod.encryptSecret('my-top-secret'), /SECURE_STORAGE_UNAVAILABLE/)
  assert.throws(() => secMod.decryptSecret('enc:v1:abc'), /SECURE_STORAGE_UNAVAILABLE/)
  assert.equal(secMod.encryptSecret(''), '')

  const transferSrc = sources.get('electron/preload/storage/transfer.ts')
  assert.equal(transferSrc.includes('process.cwd()'), false)
  assert.match(transferSrc, /TRANSFER_DB_PATH_UNAVAILABLE/)

  const pluginSrc = sources.get('electron/common/plugins/manager.ts')
  assert.equal(pluginSrc.includes('winget.exe'), false)
  assert.equal(pluginSrc.includes('shinchiro.mpv'), false)
  assert.equal(pluginSrc.includes('/opt/homebrew/bin/brew'), false)
})

console.log(`Platform retirement verification: ${checks} contracts passed.`)
