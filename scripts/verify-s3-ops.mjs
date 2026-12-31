import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const temporary = await mkdtemp(path.join(root, '.tmp', 's3-ops-'))
await mkdir(path.join(root, '.tmp'), { recursive: true })
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }

try {
  const program = ts.createProgram([
    'src/common/storage-connection.ts',
    'src/workbench/endpoint-capabilities.ts',
    'electron/common/storage-workbench/browse-ipc.ts',
    'electron/common/storage-workbench/s3-ops-ipc.ts',
    'electron/main/storage-workbench/browse-handler.ts',
    'electron/main/storage-workbench/s3-object-ops.ts',
    'electron/main/storage-workbench/s3-ops-handler.ts',
  ].map(file => path.join(root, file)), {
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
      getCurrentDirectory: () => root, getCanonicalFileName: file => file, getNewLine: () => '\n',
    }))
  }
  assert.equal(emitted.emitSkipped, false)
  await writeFile(path.join(temporary, 'package.json'), '{"type":"commonjs"}\n')
  const requireCompiled = createRequire(path.join(temporary, 'index.cjs'))
  const { createS3StorageConnection } = requireCompiled('./src/common/storage-connection.js')
  const { resolveEndpointCapabilities } = requireCompiled('./src/workbench/endpoint-capabilities.js')
  const { S3ObjectOperationService } = requireCompiled('./electron/main/storage-workbench/s3-object-ops.js')
  const { createS3OpsHandlers } = requireCompiled('./electron/main/storage-workbench/s3-ops-handler.js')
  record('s3 object operation service compiles under strict TypeScript')

  let nowMs = 1_700_000_000_000
  let seq = 0
  const calls = []
  let lockedWritableConn = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-locked', displayName: 'Locked Config RW Data', group: '', enabled: true,
    configLocked: true, dataReadOnly: false, revision: 'rev-lock', source: { kind: 'managed' },
    publicConfig: { endpoint: 'https://s3.example.com', region: 'us-east-1', useSSL: true, pathStyle: true },
    credentialRef: { id: 'cred-1', revision: 'cr1', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: 'allowed/' }, scopeRevision: 'sr1',
    defaultLocation: { connectionId: 'conn-locked', container: 'bucket-a', rawPath: 'allowed/', scopeRevision: 'sr1' },
  })
  let dataReadOnlyConn = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-ro', displayName: 'Unlocked Config RO Data', group: '', enabled: true,
    configLocked: false, dataReadOnly: true, revision: 'rev-ro', source: { kind: 'managed' },
    publicConfig: { endpoint: 'https://s3.example.com', region: 'us-east-1', useSSL: true, pathStyle: true },
    credentialRef: { id: 'cred-3', revision: 'cr3', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: 'allowed/' }, scopeRevision: 'sr3',
    defaultLocation: { connectionId: 'conn-ro', container: 'bucket-a', rawPath: 'allowed/', scopeRevision: 'sr3' },
  })
  let writableConn = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-rw', displayName: 'RW', group: '', enabled: true,
    configLocked: false, dataReadOnly: false, revision: 'rev-1', source: { kind: 'managed' },
    publicConfig: { endpoint: 'https://s3.example.com', region: 'us-east-1', useSSL: true, pathStyle: true },
    credentialRef: { id: 'cred-2', revision: 'cr2', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: 'allowed/' }, scopeRevision: 'sr2',
    defaultLocation: { connectionId: 'conn-rw', container: 'bucket-a', rawPath: 'allowed/', scopeRevision: 'sr2' },
  })

  const mockPages = new Map([
    ['allowed/single.txt', [{ key: 'allowed/single.txt', size: 12 }]],
    ['allowed/dir/', [
      { key: 'allowed/dir/__XLDIR__', size: 0 },
      { key: 'allowed/dir/ok.txt', size: 50 },
      { key: 'allowed/dir/deny.txt', size: 80 },
    ]],
  ])
  let partialMode = true
  const mockClient = () => ({
    putEmptyObject: async (bucket, key) => { calls.push({ op: 'put', bucket, key }) },
    listObjects: async (_bucket, prefix) => ({ items: mockPages.get(prefix) || [], nextCursor: null }),
    deleteObjects: async (bucket, keys) => {
      calls.push({ op: 'del', bucket, keys })
      if (!partialMode) return { deletedKeys: keys, errors: [] }
      return {
        deletedKeys: keys.filter(k => !k.endsWith('deny.txt')),
        errors: keys.filter(k => k.endsWith('deny.txt')).map(key => ({ key, code: 'AccessDenied' })),
      }
    },
    getSignedReadUrl: async (bucket, key, contentType, expiresInSeconds, options) =>
      `https://signed.example/${bucket}/${encodeURIComponent(key)}?ct=${encodeURIComponent(contentType || '')}&exp=${expiresInSeconds}&cd=${encodeURIComponent(options?.contentDisposition || '')}`,
    headObject: async (_bucket, key) => key === 'allowed/missing.txt' ? null : ({
      size: 128,
      lastModified: '2026-12-24T10:00:00.000Z',
      contentType: 'text/plain',
      eTag: 'abc123',
      storageClass: 'STANDARD',
      metadata: { author: 'workbench' },
    }),
    copyObject: async (bucket, sourceKey, targetKey) => {
      calls.push({ op: 'copy', bucket, sourceKey, targetKey })
    },
    destroy: () => {},
  })

  const service = new S3ObjectOperationService(
    id => id === 'conn-rw'
      ? { config: writableConn, accessKeyId: 'AKIA-RW', accessKeySecret: 'SECRET-RW' }
      : id === 'conn-locked'
        ? { config: lockedWritableConn, accessKeyId: 'AKIA-LOCK', accessKeySecret: 'SECRET-LOCK' }
        : id === 'conn-ro'
          ? { config: dataReadOnlyConn, accessKeyId: 'AKIA-RO', accessKeySecret: 'SECRET-RO' }
          : null,
    mockClient,
    () => `id-${++seq}`,
    () => nowMs,
  )

  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const handlers = createS3OpsHandlers(service, () => owner, 'file:///app/index.html')

  assert.deepEqual(await handlers.createDirectory({ ...event, senderFrame: { url: owner.mainFrame.url } }, {}), { success: false, error: 'FORBIDDEN' })
  assert.deepEqual(await handlers.createDirectory(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', parentPrefix: 'allowed/', folderName: 'new-dir',
  }), { success: false, error: 'CONNECTION_DATA_READ_ONLY' })
  const createdLocked = await handlers.createDirectory(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', parentPrefix: 'allowed/', folderName: 'locked-ok',
  })
  assert.equal(createdLocked.success, true)
  assert.deepEqual(await handlers.createDirectory(event, {
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'outside/', folderName: 'new-dir',
  }), { success: false, error: 'SCOPE_DENIED' })
  assert.deepEqual(await handlers.createDirectory(event, {
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/', folderName: '../bad',
  }), { success: false, error: 'INVALID_PATH' })
  record('createDirectory allows configLocked writable connection, rejects dataReadOnly, foreign frames, out-of-scope, and unsafe names')

  const created = await handlers.createDirectory(event, {
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/', folderName: 'exports',
  })
  assert.equal(created.success, true)
  assert.equal(created.value.key, 'allowed/exports/__XLDIR__')
  assert.equal(calls.at(-1).key, 'allowed/exports/__XLDIR__')
  record('createDirectory creates explicit __XLDIR__ marker inside scope')

  const preview = await handlers.previewDelete(event, {
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/',
    targets: [{ name: 'dir', kind: 'directory' }, { name: 'single.txt', kind: 'file' }],
  })
  assert.equal(preview.success, true)
  assert.equal(preview.value.totalCount, 4)
  assert.equal(preview.value.totalBytes, 142)

  // Partial failure must not report succeeded
  const executedPartial = await handlers.executeDelete(event, {
    deletePreviewId: preview.value.deletePreviewId, requestId: 'req-del-1',
  })
  assert.equal(executedPartial.success, true)
  assert.equal(executedPartial.value.status, 'partial')
  assert.equal(executedPartial.value.deletedCount, 3)
  assert.equal(executedPartial.value.failedCount, 1)
  assert.deepEqual(executedPartial.value.failures[0], { key: 'allowed/dir/deny.txt', code: 'AccessDenied' })

  // Replay consumed token and duplicate requestId are both rejected
  assert.deepEqual(await handlers.executeDelete(event, {
    deletePreviewId: preview.value.deletePreviewId, requestId: 'req-del-1',
  }), { success: false, error: 'REQUEST_CONFLICT' })
  assert.deepEqual(await handlers.executeDelete(event, {
    deletePreviewId: preview.value.deletePreviewId, requestId: 'req-del-2',
  }), { success: false, error: 'PREVIEW_UNAVAILABLE' })
  record('two-phase delete reports exact partial failures and enforces single-use approval token')

  // Expiration & revision conflict fail closed
  const expiring = await handlers.previewDelete(event, {
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/',
    targets: [{ name: 'single.txt', kind: 'file' }],
  })
  nowMs += 16 * 60 * 1000
  assert.deepEqual(await handlers.executeDelete(event, {
    deletePreviewId: expiring.value.deletePreviewId, requestId: 'req-del-exp',
  }), { success: false, error: 'PREVIEW_EXPIRED' })

  const revMismatch = await handlers.previewDelete(event, {
    connectionId: 'conn-rw', expectedRevision: 'stale-rev', bucket: 'bucket-a', parentPrefix: 'allowed/',
    targets: [{ name: 'single.txt', kind: 'file' }],
  })
  assert.deepEqual(revMismatch, { success: false, error: 'CONNECTION_CHANGED' })
  record('expired delete preview and stale revision fail closed')

  // signReadUrl works on both configLocked and dataReadOnly connections with read scope, without leaking secrets
  const signed = await handlers.signReadUrl(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'allowed/photo.png',
  })
  assert.equal(signed.success, true)
  const signedRo = await handlers.signReadUrl(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/photo.png',
  })
  assert.equal(signedRo.success, true)
  const toInvalidate = await handlers.previewDelete(event, {
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/',
    targets: [{ name: 'single.txt', kind: 'file' }],
  })
  assert.equal(toInvalidate.success, true)
  service.invalidateConnection('conn-rw')
  assert.deepEqual(await handlers.executeDelete(event, {
    deletePreviewId: toInvalidate.value.deletePreviewId, requestId: 'req-invalidated',
  }), { success: false, error: 'PREVIEW_UNAVAILABLE' })
  assert.equal(signed.value.url.includes('SECRET-LOCK'), false)
  assert.equal(signed.value.url.includes('image%2Fpng'), true)
  assert.deepEqual(await handlers.signReadUrl(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'secret/photo.png',
  }), { success: false, error: 'SCOPE_DENIED' })
  record('signReadUrl enforces scope and does not expose credentials')

  // MinIO quirk: hidden __XLDIR__ in listObjects discovered via objectExists and normalized `//` ack on deleteObjects
  const minioService = new S3ObjectOperationService(
    () => ({ config: writableConn, accessKeyId: 'AKIA-RW', accessKeySecret: 'SECRET-RW' }),
    () => ({
      putEmptyObject: async () => {},
      listObjects: async () => ({ items: [], nextCursor: null }),
      objectExists: async (_b, key) => key === 'allowed/minio-empty/__XLDIR__',
      deleteObjects: async (_b, keys) => ({
        deletedKeys: keys.map(k => (k.endsWith('/__XLDIR__') ? `${k.slice(0, -'__XLDIR__'.length)}/` : k)),
        errors: [],
      }),
      getSignedReadUrl: async () => '',
      destroy: () => {},
    }),
    () => `id-${++seq}`,
    () => nowMs,
  )
  const minioPreview = await minioService.previewDelete({
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/',
    targets: [{ name: 'minio-empty', kind: 'directory' }],
  })
  assert.equal(minioPreview.totalCount, 1)
  assert.deepEqual(minioPreview.items.map(i => i.key), ['allowed/minio-empty/__XLDIR__'])
  const minioExec = await minioService.executeDelete({ deletePreviewId: minioPreview.deletePreviewId, requestId: 'req-minio-xldir' })
  assert.equal(minioExec.status, 'succeeded')
  assert.equal(minioExec.deletedCount, 1)
  record('MinIO hidden __XLDIR__ probe and normalized delete acknowledgment handled cleanly')

  // Unacknowledged delete entry is re-checked via objectExists (404 confirms deletion; still-present stays DELETE_UNCONFIRMED)
  let remainingSet = new Set(['allowed/absent.txt', 'allowed/still-there.txt'])
  const confirmProbeService = new S3ObjectOperationService(
    () => ({ config: writableConn, accessKeyId: 'AKIA-RW', accessKeySecret: 'SECRET-RW' }),
    () => ({
      putEmptyObject: async () => {},
      listObjects: async (_b, prefix) => ({ items: remainingSet.has(prefix) ? [{ key: prefix, size: 1 }] : [], nextCursor: null }),
      objectExists: async (_b, key) => remainingSet.has(key),
      deleteObjects: async () => {
        remainingSet.delete('allowed/absent.txt')
        return { deletedKeys: [], errors: [] }
      },
      getSignedReadUrl: async () => '',
      destroy: () => {},
    }),
    () => `id-${++seq}`,
    () => nowMs,
  )
  const probePreview = await confirmProbeService.previewDelete({
    connectionId: 'conn-rw', expectedRevision: 'rev-1', bucket: 'bucket-a', parentPrefix: 'allowed/',
    targets: [{ name: 'absent.txt', kind: 'file' }, { name: 'still-there.txt', kind: 'file' }],
  })
  const probeExec = await confirmProbeService.executeDelete({ deletePreviewId: probePreview.deletePreviewId, requestId: 'req-probe-unconfirmed' })
  assert.equal(probeExec.status, 'partial')
  assert.equal(probeExec.deletedCount, 1)
  assert.equal(probeExec.failedCount, 1)
  assert.deepEqual(probeExec.failures[0], { key: 'allowed/still-there.txt', code: 'DELETE_UNCONFIRMED' })
  record('unacknowledged DeleteObjects keys are reconciled via HeadObject while lingering objects fail closed')

  // WP-30: signReadUrl custom TTL + attachment disposition + validation
  const signedCustom = await handlers.signReadUrl(event, {
    connectionId: 'conn-ro',
    expectedRevision: 'rev-ro',
    bucket: 'bucket-a',
    key: 'allowed/报告 2026.pdf',
    expiresInSeconds: 86400,
    disposition: 'attachment',
  })
  assert.equal(signedCustom.success, true)
  assert.equal(signedCustom.value.expiresInSeconds, 86400)
  assert.equal(signedCustom.value.disposition, 'attachment')
  assert.equal(signedCustom.value.expiresAt, nowMs + 86400 * 1000)
  assert.equal(signedCustom.value.url.includes('exp=86400'), true)
  assert.equal(signedCustom.value.url.includes('attachment%3B'), true)
  assert.equal(signedCustom.value.url.includes('ct=application'), false, 'explicit share URL with disposition must omit response-content-type override')

  // Aliyun OSS rejects response-content-type query override (0017-00000902); ensure both share & preview omit it
  const ossConn = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-oss', displayName: 'Aliyun OSS', group: '', enabled: true,
    configLocked: true, dataReadOnly: false, revision: 'rev-oss', source: { kind: 'managed' },
    publicConfig: { endpoint: 'https://oss-cn-beijing.aliyuncs.com', region: 'cn-beijing', useSSL: true, pathStyle: false, s3Provider: 'Alibaba' },
    credentialRef: { id: 'cred-oss', revision: 'cr-oss', lifetime: 'persistent' },
    scopePolicy: { kind: 'bucket', bucket: 'bucket-oss' }, scopeRevision: 'sr-oss',
    defaultLocation: { connectionId: 'conn-oss', container: 'bucket-oss', rawPath: '', scopeRevision: 'sr-oss' },
  })
  const ossService = new S3ObjectOperationService(
    id => id === 'conn-oss' ? { config: ossConn, accessKeyId: 'AKIA-OSS', accessKeySecret: 'SK-OSS' } : null,
    mockClient,
    () => `id-${++seq}`,
    () => nowMs,
  )
  const ossHandlers = createS3OpsHandlers(ossService, () => owner, 'file:///app/index.html')
  const ossSigned = await ossHandlers.signReadUrl(event, {
    connectionId: 'conn-oss', expectedRevision: 'rev-oss', bucket: 'bucket-oss', key: 'docs/report.pdf',
  })
  assert.equal(ossSigned.success, true)
  assert.equal(ossSigned.value.url.includes('ct=&'), true, 'Aliyun OSS presigned URL must not set ResponseContentType')
  const nonOssOmit = await handlers.signReadUrl(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/photo.png', responseContentType: 'omit',
  })
  assert.equal(nonOssOmit.success, true)
  assert.equal(nonOssOmit.value.url.includes('ct=&'), true)
  assert.deepEqual(await handlers.signReadUrl(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/a.txt', responseContentType: 'bad',
  }), { success: false, error: 'INVALID_REQUEST' })
  assert.deepEqual(await handlers.signReadUrl(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/a.txt', expiresInSeconds: 59,
  }), { success: false, error: 'INVALID_REQUEST' })
  assert.deepEqual(await handlers.signReadUrl(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/a.txt', expiresInSeconds: 604801,
  }), { success: false, error: 'INVALID_REQUEST' })
  assert.deepEqual(await handlers.signReadUrl(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/a.txt', disposition: 'bogus',
  }), { success: false, error: 'INVALID_REQUEST' })
  record('signReadUrl validates TTL bounds (60..604800s) and supports attachment disposition')

  // WP-30: headObject metadata & guards
  const headOk = await handlers.headObject(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/single.txt',
  })
  assert.equal(headOk.success, true)
  assert.equal(headOk.value.eTag, 'abc123')
  assert.equal(headOk.value.metadata.author, 'workbench')
  assert.deepEqual(await handlers.headObject(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/missing.txt',
  }), { success: false, error: 'OBJECT_NOT_FOUND' })
  assert.deepEqual(await handlers.headObject(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'outside/secret.txt',
  }), { success: false, error: 'SCOPE_DENIED' })
  record('headObject returns metadata on readable connection and rejects missing or out-of-scope keys')

  // WP-30: renameObject copy+delete semantics, collision checks, and write guards
  const renameObjects = new Set(['allowed/dir/old.txt', 'allowed/dir/exists.txt'])
  const renameCalls = []
  let failDeleteOnRename = false
  const renameService = new S3ObjectOperationService(
    id => id === 'conn-locked'
      ? { config: lockedWritableConn, accessKeyId: 'AK', accessKeySecret: 'SK' }
      : id === 'conn-ro'
        ? { config: dataReadOnlyConn, accessKeyId: 'AK', accessKeySecret: 'SK' }
        : { config: writableConn, accessKeyId: 'AK', accessKeySecret: 'SK' },
    () => ({
      putEmptyObject: async () => {},
      listObjects: async () => ({ items: [], nextCursor: null }),
      objectExists: async (_b, key) => renameObjects.has(key),
      copyObject: async (_b, src, dst) => {
        renameCalls.push({ src, dst })
        renameObjects.add(dst)
      },
      deleteObjects: async (_b, keys) => {
        if (failDeleteOnRename) return { deletedKeys: [], errors: [{ key: keys[0], code: 'AccessDenied' }] }
        for (const k of keys) renameObjects.delete(k)
        return { deletedKeys: keys, errors: [] }
      },
      getSignedReadUrl: async () => '',
      destroy: () => {},
    }),
    () => `id-${++seq}`,
    () => nowMs,
  )
  const renameHandlers = createS3OpsHandlers(renameService, () => owner, 'file:///app/index.html')
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', sourceKey: 'allowed/dir/old.txt', newName: 'new.txt',
  }), { success: false, error: 'CONNECTION_DATA_READ_ONLY' })
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'allowed/dir/old.txt', newName: 'exists.txt',
  }), { success: false, error: 'OBJECT_ALREADY_EXISTS' })
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'allowed/dir/none.txt', newName: 'new.txt',
  }), { success: false, error: 'OBJECT_NOT_FOUND' })
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'allowed/dir/old.txt', newName: 'sub/bad.txt',
  }), { success: false, error: 'INVALID_PATH' })
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'allowed/dir/old.txt', newName: '   ',
  }), { success: false, error: 'INVALID_PATH' })
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'stale-rev', bucket: 'bucket-a', sourceKey: 'allowed/dir/old.txt', newName: 'new.txt',
  }), { success: false, error: 'CONNECTION_CHANGED' })
  assert.deepEqual(await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'outside/old.txt', newName: 'new.txt',
  }), { success: false, error: 'SCOPE_DENIED' })

  const renamed = await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'allowed/dir/old.txt', newName: 'renamed.txt',
  })
  assert.equal(renamed.success, true)
  assert.deepEqual(renamed.value, {
    bucket: 'bucket-a',
    sourceKey: 'allowed/dir/old.txt',
    targetKey: 'allowed/dir/renamed.txt',
    parentPrefix: 'allowed/dir/',
  })
  assert.equal(renameObjects.has('allowed/dir/old.txt'), false)
  assert.equal(renameObjects.has('allowed/dir/renamed.txt'), true)
  assert.deepEqual(renameCalls, [{ src: 'allowed/dir/old.txt', dst: 'allowed/dir/renamed.txt' }])

  failDeleteOnRename = true
  const partialRename = await renameHandlers.renameObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', sourceKey: 'allowed/dir/renamed.txt', newName: 'second.txt',
  })
  assert.equal(partialRename.error, 'RENAME_FAILED')
  assert.equal(renameObjects.has('allowed/dir/renamed.txt'), true)
  record('renameObject executes CopyObject + DeleteObjects with collision checks, name validation, and write guards')

  // WP-30: endpoint capability matrix strictly gates S3 features on provider === 's3'
  const s3Caps = resolveEndpointCapabilities({
    endpointRef: { kind: 'connection', connectionId: 'conn-locked' },
    connection: lockedWritableConn,
    bucket: 'bucket-a',
  })
  assert.equal(s3Caps.isS3, true)
  assert.equal(s3Caps.canWriteObjects, true)
  assert.equal(s3Caps.canMutateBucket, true)
  assert.equal(s3Caps.supportsPresignedShare, true)
  assert.equal(s3Caps.supportsObjectKeyCopy, true)
  assert.equal(s3Caps.supportsObjectHeadMetadata, true)
  assert.equal(s3Caps.supportsObjectRename, true)
  assert.equal(s3Caps.supportsBucketMount, true)

  const roCaps = resolveEndpointCapabilities({
    endpointRef: { kind: 'connection', connectionId: 'conn-ro' },
    connection: dataReadOnlyConn,
    bucket: 'bucket-a',
  })
  assert.equal(roCaps.canReadObjects, true)
  assert.equal(roCaps.canWriteObjects, false)
  assert.equal(roCaps.supportsPresignedShare, true)
  assert.equal(roCaps.supportsObjectRename, true)

  const localCaps = resolveEndpointCapabilities({
    endpointRef: { kind: 'localRoot', rootId: 'root-1' },
  })
  assert.equal(localCaps.isLocal, true)
  assert.equal(localCaps.isS3, false)
  assert.equal(localCaps.supportsPresignedShare, false)
  assert.equal(localCaps.supportsObjectKeyCopy, false)
  assert.equal(localCaps.supportsObjectHeadMetadata, false)
  assert.equal(localCaps.supportsObjectRename, false)
  assert.equal(localCaps.supportsBucketMount, false)

  const futureNonS3Caps = resolveEndpointCapabilities({
    endpointRef: { kind: 'connection', connectionId: 'conn-smb' },
    connection: { ...writableConn, provider: 'smb' },
    bucket: 'share-1',
  })
  assert.equal(futureNonS3Caps.isS3, false)
  assert.equal(futureNonS3Caps.canWriteObjects, false)
  assert.equal(futureNonS3Caps.supportsPresignedShare, false)
  assert.equal(futureNonS3Caps.supportsObjectKeyCopy, false)
  assert.equal(futureNonS3Caps.supportsObjectHeadMetadata, false)
  assert.equal(futureNonS3Caps.supportsObjectRename, false)
  assert.equal(futureNonS3Caps.supportsBucketMount, false)
  record('resolveEndpointCapabilities strictly gates S3 actions to provider === s3')

  // WP-35: updateObjectMetadata & putTextObject with If-Match ETag concurrency, 2 MiB cap, and dataReadOnly gating
  const editStore = new Map([
    ['allowed/config.json', {
      body: '{"v":1}\n',
      eTag: 'etag-v1',
      contentType: 'application/json',
      cacheControl: '',
      metadata: { author: 'init' },
    }],
  ])
  const editService = new S3ObjectOperationService(
    id => id === 'conn-locked'
      ? { config: lockedWritableConn, accessKeyId: 'AK', accessKeySecret: 'SK' }
      : id === 'conn-ro'
        ? { config: dataReadOnlyConn, accessKeyId: 'AK', accessKeySecret: 'SK' }
        : null,
    () => ({
      putEmptyObject: async () => {},
      listObjects: async () => ({ items: [], nextCursor: null }),
      deleteObjects: async () => ({ deletedKeys: [], errors: [] }),
      getSignedReadUrl: async () => '',
      headObject: async (_b, key) => {
        const obj = editStore.get(key)
        if (!obj) return null
        return {
          size: Buffer.byteLength(obj.body, 'utf8'),
          lastModified: '2026-12-29T00:00:00.000Z',
          contentType: obj.contentType,
          cacheControl: obj.cacheControl,
          eTag: obj.eTag,
          storageClass: 'STANDARD',
          metadata: { ...obj.metadata },
        }
      },
      replaceObjectMetadata: async (_b, key, opts) => {
        const obj = editStore.get(key)
        if (!obj) throw new Error('404')
        editStore.set(key, {
          ...obj,
          contentType: opts.contentType || obj.contentType,
          cacheControl: opts.cacheControl || '',
          metadata: { ...opts.metadata },
          eTag: `${obj.eTag}-meta`,
        })
      },
      putTextObject: async (_b, key, body, opts) => {
        const obj = editStore.get(key)
        const nextTag = `etag-${Buffer.byteLength(body)}`
        editStore.set(key, {
          body: body.toString('utf8'),
          contentType: opts.contentType,
          cacheControl: opts.cacheControl || obj?.cacheControl || '',
          metadata: opts.metadata ? { ...opts.metadata } : (obj?.metadata || {}),
          eTag: nextTag,
        })
        return { eTag: nextTag }
      },
      destroy: () => {},
    }),
    () => `id-${++seq}`,
    () => nowMs,
  )
  const editHandlers = createS3OpsHandlers(editService, () => owner, 'file:///app/index.html')

  assert.deepEqual(await editHandlers.updateObjectMetadata(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/config.json',
    contentType: 'application/json; charset=utf-8',
  }), { success: false, error: 'CONNECTION_DATA_READ_ONLY' })

  assert.deepEqual(await editHandlers.updateObjectMetadata(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'allowed/config.json',
    expectedETag: 'stale-etag', contentType: 'text/plain',
  }), { success: false, error: 'ETAG_CONFLICT' })

  const metaUpdated = await editHandlers.updateObjectMetadata(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'allowed/config.json',
    expectedETag: 'etag-v1',
    contentType: 'application/json; charset=utf-8',
    cacheControl: 'public, max-age=600',
    metadata: { 'x-amz-meta-owner': 'team-a', env: 'prod' },
  })
  assert.equal(metaUpdated.success, true)
  assert.equal(metaUpdated.value.contentType, 'application/json; charset=utf-8')
  assert.equal(metaUpdated.value.cacheControl, 'public, max-age=600')
  assert.deepEqual(metaUpdated.value.metadata, { owner: 'team-a', env: 'prod' })
  assert.equal(metaUpdated.value.eTag, 'etag-v1-meta')

  assert.deepEqual(await editHandlers.putTextObject(event, {
    connectionId: 'conn-ro', expectedRevision: 'rev-ro', bucket: 'bucket-a', key: 'allowed/config.json',
    content: '{"v":2}\n', expectedETag: 'etag-v1-meta',
  }), { success: false, error: 'CONNECTION_DATA_READ_ONLY' })

  assert.deepEqual(await editHandlers.putTextObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'allowed/config.json',
    content: '{"v":2}\n', expectedETag: 'etag-v1',
  }), { success: false, error: 'ETAG_CONFLICT' })

  assert.deepEqual(await editHandlers.putTextObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'allowed/config.json',
    content: 'x'.repeat(2 * 1024 * 1024 + 1), expectedETag: 'etag-v1-meta',
  }), { success: false, error: 'PAYLOAD_TOO_LARGE' })

  const savedText = await editHandlers.putTextObject(event, {
    connectionId: 'conn-locked', expectedRevision: 'rev-lock', bucket: 'bucket-a', key: 'allowed/config.json',
    content: '{"v":2,"saved":true}\n', expectedETag: 'etag-v1-meta',
  })
  assert.equal(savedText.success, true)
  assert.equal(savedText.value.size, 21)
  assert.equal(savedText.value.eTag, 'etag-21')
  assert.equal(editStore.get('allowed/config.json').body, '{"v":2,"saved":true}\n')
  record('updateObjectMetadata and putTextObject enforce ETag concurrency, 2 MiB bound, scope and dataReadOnly')

  console.log(`S3 object operations: ${checks} checks passed. No real S3 network was used.`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
