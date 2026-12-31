import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const temporary = await mkdtemp(path.join(root, '.tmp', 'mount-service-'))
await mkdir(path.join(root, '.tmp'), { recursive: true })
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }

try {
  const program = ts.createProgram([
    'electron/common/storage-workbench/mount-ipc.ts',
    'electron/main/storage-workbench/mount-service.ts',
    'electron/main/storage-workbench/mount-handler.ts',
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
  const { MountService, MountServiceError } = requireCompiled('./electron/main/storage-workbench/mount-service.js')
  const { createMountHandlers } = requireCompiled('./electron/main/storage-workbench/mount-handler.js')
  const { createS3StorageConnection } = requireCompiled('./src/common/storage-connection.js')
  record('mount service contracts compile under strict TypeScript')

  const dataDir = path.join(temporary, 'userdata')
  const connWritable = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-rw', revision: 'rev-1', displayName: 'RW', group: 'g',
    enabled: true, configLocked: true, dataReadOnly: false, lockStateSource: 'default',
    source: { kind: 'managed' },
    publicConfig: { endpoint: 'http://127.0.0.1:9000', region: 'us-east-1', pathStyle: true, s3Provider: 'Minio' },
    scopePolicy: { kind: 'prefix', bucket: 'bkt-1', prefix: 'team/' },
    scopeRevision: 'srev-1',
    defaultLocation: { connectionId: 'conn-rw', container: 'bkt-1', rawPath: 'team/', scopeRevision: 'srev-1' },
    credentialRef: { id: 'cred-1', revision: 'crev-1', lifetime: 'persistent' },
  })
  const connReadOnly = createS3StorageConnection({
    ...connWritable, id: 'conn-ro', dataReadOnly: true, lockStateSource: 'legacyReadonly',
    scopePolicy: { kind: 'bucket', bucket: 'bkt-1' },
    defaultLocation: { connectionId: 'conn-ro', container: 'bkt-1', rawPath: '', scopeRevision: 'srev-1' },
  })
  const trustedMap = new Map([
    ['conn-rw', { config: connWritable, accessKeyId: 'AK_RW', accessKeySecret: 'SK_SECRET_VALUE_RW' }],
    ['conn-ro', { config: connReadOnly, accessKeyId: 'AK_RO', accessKeySecret: 'SK_SECRET_VALUE_RO' }],
  ])

  let spawnedCalls = []
  let rcCalls = []
  let dirtyUploads = 0
  let vfsRefreshShouldFail = false
  let driveStatus = 'complete'
  let usedLetters = ['C:', 'D:']
  let winfspReady = true
  const telemetry = []

  const svc = new MountService({
    userDataDir: dataDir,
    platform: 'win32',
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/fake/rclone.exe',
    getDriveSnapshot: async () => ({ status: driveStatus, usedLetters }),
    checkWinFsp: () => winfspReady,
    allocatePort: async () => 56123,
    isPathAccessible: () => true,
    getExeNameForPid: () => 'C:\\rclone.exe',
    isPidAlive: () => false,
    mountPollAttempts: 2,
    mountPollDelayMs: 5,
    onTelemetry: ev => telemetry.push(ev),
    spawnMount: (binary, args, env) => {
      spawnedCalls.push({ binary, args: [...args], env: { ...env } })
      return {
        pid: 445566,
        waitSpawn: Promise.resolve(),
        onceExit: () => {},
        kill: () => {},
      }
    },
    rcPost: async (_port, _auth, method, payload) => {
      rcCalls.push({ method, payload })
      if (method === 'core/version') return { ok: true, status: 200, body: { version: 'v1.74.1' } }
      if (method === 'core/pid') return { ok: true, status: 200, body: { pid: 445566 } }
      if (method === 'vfs/stats') return { ok: true, status: 200, body: { diskCache: { uploadsInProgress: dirtyUploads, uploadsQueued: 0, bytesUsed: 512, files: 1 } } }
      if (method === 'vfs/refresh' && vfsRefreshShouldFail) return { ok: false, status: 500, body: { error: 'boom' } }
      return { ok: true, status: 200, body: {} }
    },
  })
  svc.initialize()

  // Scope boundary rejection
  assert.throws(() => svc.save({ connectionId: 'conn-rw', bucket: 'other-bucket', mountPoint: 'M:' }), /SCOPE_DENIED/)
  assert.throws(() => svc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'outside/', mountPoint: 'M:' }), /SCOPE_DENIED/)

  const entryRw = svc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/sub', mountPoint: 'M:', vfsCacheMode: 'writes' })
  const entryRo = svc.save({ connectionId: 'conn-ro', bucket: 'bkt-1', mountPoint: 'N:', vfsCacheMode: 'writes', readOnly: false })

  // Persisted JSON must never contain secrets
  const diskJson = fs.readFileSync(path.join(dataDir, 'workbench-mounts.json'), 'utf8')
  assert.equal(diskJson.includes('SK_SECRET_VALUE'), false)
  assert.equal(diskJson.includes('AK_RW'), false)

  // AT-070: Unavailable drive discovery fails closed without guessing
  driveStatus = 'unavailable'
  await assert.rejects(() => svc.mount(entryRw.config.id), /DRIVE_DISCOVERY_UNAVAILABLE/)
  driveStatus = 'complete'

  // AT-070: Occupied drive letter fails closed
  usedLetters = ['C:', 'D:', 'M:']
  await assert.rejects(() => svc.mount(entryRw.config.id), /MOUNT_POINT_OCCUPIED/)
  usedLetters = ['C:', 'D:']

  // Mount uses empty placeholder config (never \\.\nul) + env credentials + loopback auth, and respects dataReadOnly => --read-only
  const mountedRw = await svc.mount(entryRw.config.id)
  assert.equal(mountedRw.status, 'mounted')
  assert.equal(mountedRw.effectiveReadOnly, false)
  const cfgIdx = spawnedCalls[0].args.indexOf('--config')
  assert.notEqual(cfgIdx, -1)
  assert.equal(spawnedCalls[0].args[cfgIdx + 1].endsWith('empty.conf'), true)
  assert.equal(spawnedCalls[0].args.includes('\\\\.\\nul'), false)
  assert.equal(spawnedCalls[0].env.RCLONE_CONFIG, spawnedCalls[0].args[cfgIdx + 1])
  assert.equal(spawnedCalls[0].env.RCLONE_CONFIG_BVMOUNT_ENV_AUTH, 'false')
  assert.equal(spawnedCalls[0].args.includes('--rc-no-auth'), false)
  assert.equal(spawnedCalls[0].args.includes('--read-only'), false)
  assert.equal(spawnedCalls[0].args.includes('--network-mode'), false, 'win32 must mount as standard WinFsp fixed drive instead of --network-mode to avoid disconnected Explorer ghosts after unmount')
  assert.equal(spawnedCalls[0].env.RCLONE_CONFIG_BVMOUNT_SECRET_ACCESS_KEY, 'SK_SECRET_VALUE_RW')

  const mountedRo = await svc.mount(entryRo.config.id)
  assert.equal(mountedRo.effectiveReadOnly, true)
  assert.equal(spawnedCalls[1].args.includes('--read-only'), true)
  record('AT-031/AT-070/AT-136: scope enforcement, drive snapshot guard, env secret injection, and dataReadOnly --read-only verified')

  // AT-036: Targeted VFS refresh scoped + failure isolated
  rcCalls = []
  vfsRefreshShouldFail = true
  await svc.notifyS3LocationChanged('conn-rw', 'bkt-1', 'team/sub/docs')
  assert.equal(rcCalls.some(c => c.method === 'vfs/refresh' && c.payload.dir === 'docs'), true)
  const listAfterFail = await svc.list()
  const rwView = listAfterFail.entries.find(e => e.config.id === entryRw.config.id)
  assert.equal(rwView.lastRefresh.ok, false)
  assert.equal(telemetry.some(t => t.operation === 'mount.vfsRefresh' && t.errorCode === 'VFS_REFRESH_FAILED'), true)

  // AT-030: Dirty upload unmount guard blocks unless confirmDiscardDirty=true
  let aliveForDirty = true
  let killCalled = false
  const dirtySvc = new MountService({
    userDataDir: path.join(temporary, 'dirty-data'),
    platform: 'win32',
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/fake/rclone.exe',
    getDriveSnapshot: async () => ({ status: 'complete', usedLetters: ['C:'] }),
    checkWinFsp: () => true,
    allocatePort: async () => 56124,
    isPathAccessible: () => true,
    getExeNameForPid: () => 'C:\\rclone.exe',
    isPidAlive: () => aliveForDirty,
    mountPollAttempts: 2,
    mountPollDelayMs: 5,
    unmountGraceTimeoutMs: 120,
    spawnMount: () => ({ pid: 778899, waitSpawn: Promise.resolve(), onceExit: () => {}, kill: () => { killCalled = true; aliveForDirty = false } }),
    rcPost: async (_port, _auth, method) => {
      if (method === 'core/version') return { ok: true, status: 200, body: { version: 'v1.74.1' } }
      if (method === 'core/pid') return { ok: true, status: 200, body: { pid: 778899 } }
      if (method === 'vfs/stats') return { ok: true, status: 200, body: { diskCache: { uploadsInProgress: dirtyUploads, uploadsQueued: 1 } } }
      return { ok: true, status: 200, body: {} }
    },
  })
  dirtySvc.initialize()
  const dm = dirtySvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: 'P:', vfsCacheMode: 'writes' })
  await dirtySvc.mount(dm.config.id)
  dirtyUploads = 2
  await assert.rejects(() => dirtySvc.unmount(dm.config.id), /MOUNT_HAS_DIRTY_UPLOADS/)
  const forced = await dirtySvc.unmount(dm.config.id, { confirmDiscardDirty: true })
  assert.equal(forced.status, 'unmounted')
  assert.equal(killCalled, true)

  // Clean core/quit exit within grace window must NOT call hard TerminateProcess kill()
  let gracefulAlive = true
  let gracefulKilled = false
  const gracefulSvc = new MountService({
    userDataDir: path.join(temporary, 'graceful-data'),
    platform: 'win32',
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/fake/rclone.exe',
    getDriveSnapshot: async () => ({ status: 'complete', usedLetters: ['C:'] }),
    checkWinFsp: () => true,
    allocatePort: async () => 56125,
    isPathAccessible: () => true,
    getExeNameForPid: () => 'C:\\rclone.exe',
    isPidAlive: () => gracefulAlive,
    mountPollAttempts: 2,
    mountPollDelayMs: 5,
    unmountGraceTimeoutMs: 600,
    spawnMount: () => ({ pid: 778900, waitSpawn: Promise.resolve(), onceExit: () => {}, kill: () => { gracefulKilled = true; gracefulAlive = false } }),
    rcPost: async (_port, _auth, method) => {
      if (method === 'core/version') return { ok: true, status: 200, body: { version: 'v1.74.1' } }
      if (method === 'core/pid') return { ok: true, status: 200, body: { pid: 778900 } }
      if (method === 'vfs/stats') return { ok: true, status: 200, body: { diskCache: { uploadsInProgress: 0, uploadsQueued: 0, bytesUsed: 0, files: 0 } } }
      if (method === 'core/quit') setTimeout(() => { gracefulAlive = false }, 80)
      return { ok: true, status: 200, body: {} }
    },
  })
  gracefulSvc.initialize()
  const gm = gracefulSvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: 'T:', vfsCacheMode: 'writes' })
  await gracefulSvc.mount(gm.config.id)
  const unmountedGraceful = await gracefulSvc.unmount(gm.config.id)
  assert.equal(unmountedGraceful.status, 'unmounted')
  assert.equal(gracefulKilled, false, 'clean core/quit exit within grace window must not force-kill rclone')
  record('AT-030/AT-036: dirty VFS upload protection, graceful quit teardown, and isolated targeted VFS refresh verified')

  // AT-072 & MainFrameGuard: orphan PID enters needsAttention without force-killing, foreign IPC rejected
  const orphanDir = path.join(temporary, 'orphan-data')
  const orphanSvc = new MountService({
    userDataDir: orphanDir,
    platform: 'win32',
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/fake/rclone.exe',
    isPidAlive: () => true,
  })
  orphanSvc.initialize()
  const oEntry = orphanSvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: 'Q:' })
  const stem = requireCompiled('node:crypto').createHash('sha256').update(oEntry.config.id).digest('hex').slice(0, 32)
  fs.writeFileSync(path.join(orphanDir, 'workbench-mount-runtime', `${stem}.pid`), '998877', 'utf8')
  const orphanReloaded = new MountService({
    userDataDir: orphanDir,
    platform: 'win32',
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/fake/rclone.exe',
    isPidAlive: () => true,
  })
  orphanReloaded.initialize()
  const reloadedList = await orphanReloaded.list()
  assert.equal(reloadedList.entries[0].status, 'needsAttention')
  await assert.rejects(() => orphanReloaded.unmount(oEntry.config.id), /MOUNT_OWNERSHIP_UNVERIFIED/)

  const mainOwner = { id: 1, mainFrame: { url: 'http://127.0.0.1:3344/' }, isDestroyed: () => false }
  const handlers = createMountHandlers(orphanReloaded, () => mainOwner, 'http://127.0.0.1:3344/')
  const foreignRes = await handlers.list({ sender: mainOwner, senderFrame: { url: 'http://evil.local/' } })
  assert.deepEqual(foreignRes, { success: false, error: 'FORBIDDEN' })
  assert.equal(MountServiceError.name, 'MountServiceError')
  record('AT-072: orphan process enters needsAttention safely and main-frame IPC guard enforced')

  // AT-147: early exit stops probing immediately and surfaces sanitized runtime log errors without leaking secrets
  const failDir = path.join(temporary, 'fail-data')
  let failHandlerCalls = 0
  let exitCb = null
  const failSvc = new MountService({
    userDataDir: failDir,
    platform: 'win32',
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/fake/rclone.exe',
    getDriveSnapshot: async () => ({ status: 'complete', usedLetters: ['C:'] }),
    checkWinFsp: () => true,
    allocatePort: async () => 56129,
    isPathAccessible: () => false,
    isPidAlive: () => false,
    mountPollAttempts: 30,
    mountPollDelayMs: 50,
    spawnMount: (_bin, args) => {
      const logArg = args[args.indexOf('--log-file') + 1]
      fs.writeFileSync(logArg, '2026/12/22 INFO  : init\n2026/12/22 CRITICAL: failed to mount SK_SECRET_VALUE_RW test error\n', 'utf8')
      return {
        pid: 889911,
        waitSpawn: Promise.resolve(),
        onceExit: cb => { exitCb = cb; setTimeout(() => cb(1, null), 10) },
        kill: () => {},
      }
    },
    onChanged: () => { failHandlerCalls += 1 },
  })
  failSvc.initialize()
  const fEntry = failSvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: 'R:' })
  const tStart = Date.now()
  let caughtErr = null
  try {
    await failSvc.mount(fEntry.config.id)
  } catch (err) {
    caughtErr = err
  }
  assert.ok(caughtErr instanceof MountServiceError)
  assert.equal(caughtErr.code, 'MOUNT_START_FAILED')
  assert.equal(Date.now() - tStart < 1000, true, 'early exit must abort probe loop without waiting full timeout')
  assert.equal(caughtErr.detail.includes('CRITICAL: failed to mount <redacted> test error'), true)
  assert.equal(caughtErr.detail.includes('SK_SECRET_VALUE_RW'), false)
  assert.equal(typeof exitCb, 'function')
  assert.equal(failHandlerCalls >= 1, true)
  record('AT-147: empty.conf avoids nul error and early exit extracts redacted runtime log error')

  // AT-164: macOS native nfsmount, defaultMountRoot, off->writes writable cache promotion, non-empty directory guard & directory picker
  const posixDir = path.join(temporary, 'posix-data')
  const posixDefaultRoot = path.join(temporary, 'BucketMounts')
  let posixDriverReady = false
  const darwinSpawnedArgs = []
  const posixSvc = new MountService({
    userDataDir: posixDir,
    platform: 'posix',
    hostPlatform: 'darwin',
    defaultMountRoot: posixDefaultRoot,
    resolveConnection: id => trustedMap.get(id) ?? null,
    resolveRcloneBinary: async () => '/usr/local/bin/rclone',
    getDriveSnapshot: async () => ({ status: 'complete', usedLetters: [] }),
    checkWinFsp: () => posixDriverReady,
    allocatePort: async () => 56130,
    isPathAccessible: () => true,
    isPidAlive: () => false,
    mountPollAttempts: 2,
    mountPollDelayMs: 5,
    spawnMount: (_bin, args) => {
      darwinSpawnedArgs.push([...args])
      return { pid: 991122, waitSpawn: Promise.resolve(), onceExit: () => {}, kill: () => {} }
    },
    rcPost: async (_port, _auth, method) => {
      if (method === 'core/version') return { ok: true, status: 200, body: { version: 'v1.74.1' } }
      if (method === 'core/pid') return { ok: true, status: 200, body: { pid: 991122 } }
      return { ok: true, status: 200, body: {} }
    },
  })
  posixSvc.initialize()
  assert.throws(() => posixSvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: '/' }), /INVALID_MOUNT_REQUEST/)
  const posixMountTargetDir = path.join(posixDefaultRoot, 'team-media')
  const posixSaved = posixSvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: posixMountTargetDir, vfsCacheMode: 'off' })
  assert.equal(posixSaved.config.mountPoint, posixMountTargetDir)
  const posixEnvMissing = await posixSvc.getEnvironmentSnapshot()
  assert.equal(posixEnvMissing.platform, 'posix')
  assert.equal(posixEnvMissing.fuseDriverLabel, '系统原生 NFS')
  assert.equal(posixEnvMissing.defaultMountRoot, posixDefaultRoot)
  assert.equal(posixEnvMissing.winfspInstalled, false)
  await assert.rejects(() => posixSvc.mount(posixSaved.config.id), /WINFSP_UNAVAILABLE/)

  // Non-empty target folder must fail closed with MOUNT_POINT_NOT_EMPTY without touching existing files
  posixDriverReady = true
  const nonEmptyTargetDir = path.join(posixDefaultRoot, 'non-empty-local')
  fs.mkdirSync(nonEmptyTargetDir, { recursive: true })
  fs.writeFileSync(path.join(nonEmptyTargetDir, 'keep-me.txt'), 'important-local-file\n', 'utf8')
  const nonEmptySaved = posixSvc.save({ connectionId: 'conn-rw', bucket: 'bkt-1', pathPrefix: 'team/', mountPoint: nonEmptyTargetDir })
  await assert.rejects(() => posixSvc.mount(nonEmptySaved.config.id), /MOUNT_POINT_NOT_EMPTY/)
  assert.equal(fs.readFileSync(path.join(nonEmptyTargetDir, 'keep-me.txt'), 'utf8'), 'important-local-file\n')
  assert.equal(darwinSpawnedArgs.length, 0, 'non-empty directory guard must block before spawning rclone')

  // Writable darwin mount runs nfsmount and upgrades vfsCacheMode off -> writes
  const posixMounted = await posixSvc.mount(posixSaved.config.id)
  assert.equal(posixMounted.status, 'mounted')
  assert.equal(fs.existsSync(posixMountTargetDir), true)
  assert.equal(darwinSpawnedArgs[0][0], 'nfsmount')
  const darwinCacheIdx = darwinSpawnedArgs[0].indexOf('--vfs-cache-mode')
  assert.notEqual(darwinCacheIdx, -1, 'writable darwin nfsmount must enable VFS cache')
  assert.equal(darwinSpawnedArgs[0][darwinCacheIdx + 1], 'writes')

  // Read-only darwin mount with vfsCacheMode off runs nfsmount --read-only without forcing cache
  const posixRoDir = path.join(posixDefaultRoot, 'ro-media')
  const posixRoSaved = posixSvc.save({ connectionId: 'conn-ro', bucket: 'bkt-1', mountPoint: posixRoDir, vfsCacheMode: 'off' })
  await posixSvc.mount(posixRoSaved.config.id)
  assert.equal(darwinSpawnedArgs[1][0], 'nfsmount')
  assert.equal(darwinSpawnedArgs[1].includes('--read-only'), true)
  assert.equal(darwinSpawnedArgs[1].includes('--vfs-cache-mode'), false)

  const posixHandlers = createMountHandlers(posixSvc, () => mainOwner, 'http://127.0.0.1:3344/', {
    pickDirectory: async () => posixMountTargetDir,
  })
  const nonEmptyIpcRes = await posixHandlers.mount(
    { sender: mainOwner, senderFrame: mainOwner.mainFrame },
    { id: nonEmptySaved.config.id },
  )
  assert.equal(nonEmptyIpcRes.success, false)
  assert.equal(nonEmptyIpcRes.error, 'MOUNT_POINT_NOT_EMPTY')
  const pickedDirRes = await posixHandlers.pickDirectory({ sender: mainOwner, senderFrame: mainOwner.mainFrame })
  assert.deepEqual(pickedDirRes, { success: true, value: posixMountTargetDir })
  record('AT-164: macOS native nfsmount, defaultMountRoot, off->writes promotion, non-empty folder guard & picker verified')

  console.log(`Mount service verification: ${checks} checks passed.`)
} finally {
  await rm(temporary, { recursive: true, force: true }).catch(() => {})
}
