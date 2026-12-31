import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'))
const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')))
const temporary = await mkdtemp(path.join(root, '.tmp', 'run-ipc-'))
await mkdir(path.join(root, '.tmp'), { recursive: true })
let checks = 0
const record = name => { checks += 1; console.log('PASS ' + name) }

try {
  const program = ts.createProgram([
    'electron/common/storage-workbench/copy-spec.ts',
    'electron/common/storage-workbench/durable-copy.ts',
    'electron/common/storage-workbench/run-ipc.ts',
    'electron/common/storage-workbench/task-ipc.ts',
    'electron/main/storage-workbench/spec-compiler.ts',
    'electron/main/storage-workbench/rcd-service.ts',
    'electron/main/storage-workbench/copy-preview.ts',
    'electron/main/storage-workbench/copy-runner.ts',
    'electron/main/storage-workbench/copy-service.ts',
    'electron/main/storage-workbench/browse-handler.ts',
    'electron/main/storage-workbench/run-handler.ts',
    'electron/main/storage-workbench/task-handler.ts',
  ].map(name => path.join(root, name)), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true, esModuleInterop: true, skipLibCheck: true, outDir: temporary, rootDir: root,
    noEmitOnError: true, types: ['node'], typeRoots: [nodeTypes],
  })
  const emitted = program.emit()
  if (emitted.emitSkipped) {
    console.error(ts.formatDiagnosticsWithColorAndContext(ts.getPreEmitDiagnostics(program), {
      getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n' }))
  }
  assert.equal(emitted.emitSkipped, false)
  await writeFile(path.join(temporary, 'package.json'), '{"type":"commonjs"}\n')
  const requireCompiled = createRequire(path.join(temporary, 'index.cjs'))
  const { createRunHandlers, escapeCsvCell } = requireCompiled('./electron/main/storage-workbench/run-handler.js')
  const { createTaskHandlers } = requireCompiled('./electron/main/storage-workbench/task-handler.js')
  const { createCopyExecutionSpec } = requireCompiled('./electron/common/storage-workbench/copy-spec.js')
  record('run handler compiles with the trusted contracts')

  const context = {
    node: { id: 'local-desktop', mode: 'bareRc', platform: 'win32', ready: true, engineVersion: 'v1.74.1',
      capabilityRevision: 'local-rclone-1', supportedBackends: ['s3', 'local'], localRoots: ['G:\\data'] },
    connections: [{ id: 'conn-a', revision: 'rev-1', credentialRevision: 'cred-1', storageIdentity: 'identity-a',
      grants: [{ bucket: 'bucket-a', prefix: '', read: true, write: true }] }],
  }
  const request = {
    operation: 'copy', nodeId: 'local-desktop',
    source: { type: 'local', nodeId: 'local-desktop', path: 'G:\\data\\source' },
    destination: { type: 's3', connectionId: 'conn-a', connectionRevision: 'rev-1', bucket: 'bucket-a', prefix: 'dest/' },
    selection: { kind: 'directory' },
  }
  const { spec, digest } = createCopyExecutionSpec(request, context)
  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const approvals = []
  const acceptances = []
  const started = []
  const openedDirs = []
  const store = {
    recordApproval: async input => { approvals.push(input); return { approvalId: input.approvalId, specDigest: input.specDigest } },
    acceptCopy: async input => { acceptances.push(input); return { runId: 'run-1', status: 'queued', acceptedAt: 1767052800000, spec } },
    getRun: async input => ({ runId: input.runId, status: 'succeeded', acceptedAt: 1767052800000, spec }),
    listRuns: async () => ({ items: [], nextCursor: null }),
    listLedger: async () => ({
      items: [
        { seq: 1, relPath: '=CMD|\' /C calc\'!A0.txt', size: 10, plannedAction: 'add', outcome: 'succeeded', bytesTransferred: 10, errorCode: null, errorMessage: null, updatedAt: 1767052801000 },
        { seq: 2, relPath: 'sub/fail.txt', size: 20, plannedAction: 'update', outcome: 'failed', bytesTransferred: 0, errorCode: 'ACCESS_DENIED', errorMessage: '+403 权限不足', updatedAt: 1767052802000 },
      ],
      totalMatched: 2,
      storedCount: 2,
      ledgerTotalCount: 2,
      ledgerTruncated: false,
      counts: { all: 2, failed: 1, changed: 1, skipped: 0 },
    }),
    deleteRun: async ({ runId }) => {
      if (runId === 'run-active') throw Object.assign(new Error('RUN_NOT_TERMINAL'), { code: 'RUN_NOT_TERMINAL' })
      return { deleted: true }
    },
    clearFinishedRuns: async () => ({ deletedCount: 3 }),
  }
  const service = {
    preview: async () => ({ previewId: 'preview-1', itemCount: 2, totalBytes: 20, completeness: 'incomplete',
      expiresAt: Date.now() + 60000, specDigest: digest, createdAt: Date.now(), capabilityRevision: 'local-rclone-1',
      action: 'copy', items: [
        { path: 'a.txt', destinationPath: 'dest/a.txt', size: 10, modTime: '2026-12-01T00:00:00Z' },
        { path: 'b.txt', destinationPath: 'dest/b.txt', size: 10, modTime: null },
      ], truncated: true, dryRunVerified: true }),
    start: async detail => { started.push(detail) },
    cancel: async runId => ({ runId, status: 'cancelling', spec }),
  }
  let ids = 0
  const handlers = createRunHandlers({ actorId: 'desktop', service, store, context: () => context,
    makeId: () => `id-${++ids}`, openLocalDirectory: async dir => { openedDirs.push(dir); return true } }, () => owner, 'file:///app/index.html')

  const foreign = await handlers.preview({ ...event, senderFrame: { url: owner.mainFrame.url } }, request)
  assert.deepEqual(foreign, { success: false, error: 'FORBIDDEN' })
  const injected = { ...owner, mainFrame: { url: 'file:///app/index.html?x=1' } }
  const injectedResult = await handlers.preview({ sender: injected, senderFrame: injected.mainFrame }, request)
  assert.deepEqual(injectedResult, { success: false, error: 'FORBIDDEN' })
  record('run IPC rejects foreign frames and altered document URLs')

  const preview = await handlers.preview(event, request)
  assert.equal(preview.success, true)
  assert.equal(preview.value.itemCount, 2)
  assert.equal(preview.value.specDigest, digest)
  assert.equal(preview.value.truncated, true)
  assert.equal(preview.value.items.length, 2)
  assert.equal(preview.value.items[0].path, 'a.txt')
  record('preview returns a bounded summary and sanitized item list without secrets')

  const start = await handlers.start(event, { previewId: preview.value.previewId, requestId: 'req-1' })
  assert.equal(start.success, true)
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].specDigest, digest)
  assert.equal(approvals[0].actorId, 'desktop')
  assert.equal(acceptances[0].requestId, 'req-1')
  assert.equal(started.length, 1)
  record('start binds the stored preview to an approval and acceptance')

  const replay = await handlers.start(event, { previewId: preview.value.previewId, requestId: 'req-2' })
  assert.deepEqual(replay, { success: false, error: 'PREVIEW_UNAVAILABLE' })
  record('a consumed preview cannot start a second run')

  const forged = await handlers.start(event, { previewId: 'missing', requestId: 'req-3',
    source: { type: 'local', nodeId: 'local-desktop', path: 'G:\\elsewhere' } })
  assert.deepEqual(forged, { success: false, error: 'PREVIEW_UNAVAILABLE' })
  record('renderer cannot inject a different request into start')

  const cancelled = await handlers.cancel(event, { runId: 'run-1' })
  assert.equal(cancelled.success, true)
  assert.equal(cancelled.value.status, 'cancelling')
  const fetched = await handlers.get(event, { runId: 'run-1' })
  assert.equal(fetched.success, true)
  const listed = await handlers.list(event, { limit: 10 })
  assert.equal(listed.success, true)
  record('cancel, get and list stay inside the trusted actor scope')

  const invalid = await handlers.preview(event, { ...request, operation: 'purge' })
  assert.deepEqual(invalid, { success: false, error: 'UNSUPPORTED_OPERATION' })
  const denied = await handlers.preview(event, { ...request,
    destination: { ...request.destination, bucket: 'other-bucket' } })
  assert.deepEqual(denied, { success: false, error: 'SCOPE_DENIED' })
  record('unsupported operations and out-of-scope targets are rejected')

  let blockEmpty = true
  const syncHandlers = createRunHandlers({
    actorId: 'desktop',
    service: {
      ...service,
      preview: async () => ({
        previewId: 'preview-empty-sync', action: 'sync', itemCount: 0, totalBytes: 0,
        deleteCount: 3, overwriteCount: 0, skipCount: 0, emptySourceBlocked: blockEmpty,
        completeness: 'complete', expiresAt: Date.now() + 60000,
        specDigest: createCopyExecutionSpec({ ...request, operation: 'sync' }, context).digest,
        createdAt: Date.now(), capabilityRevision: 'local-rclone-1', items: [], truncated: false, dryRunVerified: true,
      }),
    },
    store,
    context: () => context,
    makeId: () => `id-${++ids}`,
  }, () => owner, 'file:///app/index.html')
  const emptyPreview = await syncHandlers.preview(event, { ...request, operation: 'sync' })
  assert.equal(emptyPreview.success, true)
  assert.equal(emptyPreview.value.emptySourceBlocked, true)
  const blockedStart = await syncHandlers.start(event, { previewId: emptyPreview.value.previewId, requestId: 'req-empty-sync' })
  assert.deepEqual(blockedStart, { success: false, error: 'SYNC_EMPTY_SOURCE_BLOCKED' })
  record('main process blocks empty-source sync execution before store approval')

  const taskMemory = new Map()
  const taskContext = {
    ...context,
    node: { ...context.node, sessionGrants: [{ root: 'G:\\temp-drop', access: 'read' }] },
  }
  const taskHandlers = createTaskHandlers({
    actorId: 'desktop',
    context: () => taskContext,
    store: {
      listTasks: async () => [...taskMemory.values()],
      getTask: async ({ taskId }) => taskMemory.get(taskId) ?? null,
      saveTask: async input => {
        const task = {
          taskId: input.taskId || 'task-1', revision: (taskMemory.get(input.taskId)?.revision ?? 0) + 1,
          ...input, createdAt: 1, updatedAt: 2,
        }
        taskMemory.set(task.taskId, task)
        return task
      },
      deleteTask: async ({ taskId }) => ({ deleted: taskMemory.delete(taskId) }),
      listPresets: async () => [],
      savePreset: async input => ({ presetId: 'preset-1', ...input, createdAt: 1, updatedAt: 2 }),
      deletePreset: async () => ({ deleted: true }),
    },
    previewAttributed: (ev, req, attr) => handlers.previewAttributed(ev, req, attr),
  }, () => owner, 'file:///app/index.html')

  const badGrantSave = await taskHandlers.saveTask(event, {
    name: 'bad-session-grant',
    operation: 'copy',
    nodeId: 'local-desktop',
    source: { type: 'local', nodeId: 'local-desktop', path: 'G:\\temp-drop' },
    destination: { type: 's3', connectionId: 'conn-a', bucket: 'bucket-a', prefix: 'dest/' },
    selection: { kind: 'directory' },
    verification: 'default',
    options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  })
  assert.deepEqual(badGrantSave, { success: false, error: 'SESSION_GRANT_NOT_PERSISTABLE' })

  const savedTaskRes = await taskHandlers.saveTask(event, {
    name: 'saved-copy',
    operation: 'copy',
    nodeId: 'local-desktop',
    source: { type: 'local', nodeId: 'local-desktop', path: 'G:\\data\\source' },
    destination: { type: 's3', connectionId: 'conn-a', bucket: 'bucket-a', prefix: 'dest/' },
    selection: { kind: 'directory' },
    verification: 'default',
    options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  })
  assert.equal(savedTaskRes.success, true)
  const prepared = await taskHandlers.prepareRun(event, { taskId: savedTaskRes.value.taskId })
  assert.equal(prepared.success, true)
  assert.equal(prepared.value.taskId, savedTaskRes.value.taskId)
  const taskStart = await handlers.start(event, { previewId: prepared.value.previewId, requestId: 'req-saved-1' })
  assert.equal(taskStart.success, true)
  assert.equal(approvals.at(-1).origin, 'savedDefinition')
  assert.equal(approvals.at(-1).definitionId, savedTaskRes.value.taskId)
  assert.equal(approvals.at(-1).definitionRevision, 1)
  record('task handlers reject session grant paths and attribute savedDefinition runs on start')

  assert.equal(escapeCsvCell('=1+1'), '"\'=1+1"')
  assert.equal(escapeCsvCell(' +SUM(A1)'), '"\' +SUM(A1)"')
  assert.equal(escapeCsvCell('-cmd'), '"\'-cmd"')
  assert.equal(escapeCsvCell('@IMPORTXML()'), '"\'@IMPORTXML()"')
  assert.equal(escapeCsvCell('\t=evil'), '"\'\t=evil"')
  const ledgerRes = await handlers.listLedger(event, { runId: 'run-1', filter: 'all' })
  assert.equal(ledgerRes.success, true)
  assert.equal(ledgerRes.value.items.length, 2)
  const csvRes = await handlers.exportLedgerCsv(event, { runId: 'run-1' })
  assert.equal(csvRes.success, true)
  assert.equal(csvRes.value.csv.startsWith('\uFEFF序号,文件相对路径,'), true)
  assert.equal(csvRes.value.csv.includes('"\'=CMD|\' /C calc\'!A0.txt"'), true)
  assert.equal(csvRes.value.csv.includes('"\'+403 权限不足"'), true)
  // Default verification run must label succeeded row as '已完成' (never '校验通过')
  assert.equal(csvRes.value.csv.includes(',已完成,'), true)
  assert.equal(csvRes.value.csv.includes('校验通过'), false)

  const blockedDel = await handlers.deleteRun(event, { runId: 'run-active' })
  assert.deepEqual(blockedDel, { success: false, error: 'RUN_NOT_TERMINAL' })
  const okDel = await handlers.deleteRun(event, { runId: 'run-1' })
  assert.deepEqual(okDel, { success: true, value: { deleted: true } })
  const clearedRes = await handlers.clearFinishedRuns(event)
  assert.deepEqual(clearedRes, { success: true, value: { deletedCount: 3 } })
  const openDestRes = await handlers.openDestination(event, { runId: 'run-1' })
  assert.deepEqual(openDestRes, { success: true, value: { kind: 's3', connectionId: 'conn-a', bucket: 'bucket-a', prefix: 'dest/' } })
  record('ledger listing, formula-safe CSV export, terminal-only run deletion, and destination jump contracts pass')

  console.log(`Run IPC: ${checks} checks passed. No live backend or GUI wiring is claimed.`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
