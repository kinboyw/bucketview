const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { app, BrowserWindow, ipcMain, safeStorage } = require('electron')

const [compiledDirectory, fixtureDirectory, binary] = process.argv.slice(2)
app.setPath('userData', path.join(fixtureDirectory, 'profile'))
app.disableHardwareAcceleration()
let quitting = false
app.on('before-quit', event => {
  if (quitting) return
  quitting = true
  event.preventDefault()
  setImmediate(() => app.quit())
})

app.whenReady().then(async () => {
  const req = name => require(path.join(compiledDirectory, 'electron', name))
  let rcd = null
  let store = null
  try {
    const { RcdService, localCopyContext } = req('main/storage-workbench/rcd-service.js')
    const { CopyService } = req('main/storage-workbench/copy-service.js')
    const { createRunHandlers } = req('main/storage-workbench/run-handler.js')
    const { CopyStoreClient } = req('main/storage-workbench/copy-store-client.js')
    const { createCredentialCipher, createConnectionPersistence } = req('main/storage-workbench/connection-persistence.js')
    const { ConnectionRepository } = req('main/storage-workbench/connection-repository.js')
    const { ReadOnlyBrowseService } = req('main/storage-workbench/read-only-browse.js')
    const { LocalRootRegistry } = req('main/storage-workbench/local-roots.js')
    const { randomUUID } = require('node:crypto')

    const browse = new ReadOnlyBrowseService(() => ({ list: async () => ({ entries: [], nextCursor: null }), destroy: () => {} }))
    const repository = new ConnectionRepository(createConnectionPersistence(path.join(fixtureDirectory, 'config')),
      createCredentialCipher(safeStorage), (config, credentials) => browse.publishConnection(config, credentials))
    repository.initialize()
    const endpoint = process.env.BUCKETVIEW_TEST_ENDPOINT
    const region = process.env.BUCKETVIEW_TEST_REGION
    const bucket = process.env.BUCKETVIEW_TEST_BUCKET
    const prefix = process.env.BUCKETVIEW_TEST_PREFIX
    const connection = repository.save({
      connectionId: null, expectedRevision: null, displayName: 'Electron MinIO fixture', group: '',
      enabled: true, configLocked: false, lifetime: 'persistent',
      publicConfig: { endpoint, region, useSSL: endpoint.startsWith('https:'), pathStyle: true },
      scopePolicy: { kind: 'prefix', bucket, prefix: prefix + '/' },
      defaultLocation: { container: bucket, rawPath: prefix + '/' },
      credentials: { accessKeyId: process.env.BUCKETVIEW_TEST_KEY, accessKeySecret: process.env.BUCKETVIEW_TEST_SECRET },
    })

    const sourceRoot = path.join(fixtureDirectory, 'source')
    fs.mkdirSync(sourceRoot, { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, 'a.txt'), 'alpha\n')
    fs.writeFileSync(path.join(sourceRoot, 'b.txt'), 'beta\n')
    const unregistered = path.join(fixtureDirectory, 'unregistered')
    fs.mkdirSync(unregistered, { recursive: true })
    fs.writeFileSync(path.join(unregistered, 'c.txt'), 'gamma\n')
    let rootStore = null
    const localRoots = new LocalRootRegistry({ read: () => rootStore, write: content => { rootStore = content } })
    localRoots.initialize()

    rcd = new RcdService({ binary })
    const ready = await rcd.start()
    store = new CopyStoreClient(path.join(compiledDirectory, 'electron/main/storage-workbench/copy-store-worker.cjs'),
      path.join(fixtureDirectory, 'runs.sqlite'))
    await store.recoverInterrupted('desktop')

    const context = () => localCopyContext(ready.engineVersion, localRoots.allowedPaths(), [{
      id: connection.id, revision: connection.revision, credentialRevision: connection.credentialRef.revision,
      storageIdentity: endpoint + '|' + region,
      grants: [{ bucket, prefix: prefix + '/', read: true, write: true }],
    }])
    const resolveEndpoints = async () => new Map([[connection.id, { endpoint, region, pathStyle: true }]])
    const resolveSecrets = async () => {
      const trusted = browse.trustedConnection(connection.id)
      return new Map([[connection.credentialRef.revision,
        { accessKeyId: trusted.accessKeyId, accessKeySecret: trusted.accessKeySecret }]])
    }
    const changes = []
    const service = new CopyService({ actorId: 'desktop', store, rcd, resolveEndpoints, resolveSecrets,
      makeId: () => randomUUID(), report: event => changes.push(event.runId), pollIntervalMs: 150 })
    const handlers = createRunHandlers({ actorId: 'desktop', service, store, context },
      () => win.webContents, 'file:///app/index.html')

    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
    await win.loadURL('data:text/html,<title>fixture</title>')
    Object.defineProperty(win.webContents.mainFrame, 'url', { value: 'file:///app/index.html', configurable: true })
    const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }

    const deniedRequest = {
      operation: 'copy', nodeId: 'local-desktop',
      source: { type: 'local', nodeId: 'local-desktop', path: unregistered },
      destination: { type: 's3', connectionId: connection.id, connectionRevision: connection.revision,
        bucket, prefix: prefix + '/denied/' },
      selection: { kind: 'directory' },
    }
    const denied = await handlers.preview(event, deniedRequest)
    assert.deepEqual(denied, { success: false, error: 'SCOPE_DENIED' })
    localRoots.add({ path: sourceRoot, label: 'Fixture source' })

    const request = {
      operation: 'copy', nodeId: 'local-desktop',
      source: { type: 'local', nodeId: 'local-desktop', path: sourceRoot },
      destination: { type: 's3', connectionId: connection.id, connectionRevision: connection.revision,
        bucket, prefix: prefix + '/electron-' + Date.now().toString(36) + '/' },
      selection: { kind: 'directory' },
    }
    const preview = await handlers.preview(event, request)
    assert.equal(preview.success, true, JSON.stringify(preview))
    assert.equal(preview.value.itemCount, 2)
    const started = await handlers.start(event, { previewId: preview.value.previewId, requestId: 'req-electron' })
    assert.equal(started.success, true, JSON.stringify(started))
    const runId = started.value.runId
    let detail = null
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      detail = await store.getRun({ actorId: 'desktop', runId })
      if (detail && ['succeeded', 'failed', 'cancelled', 'unknown'].includes(detail.status)) break
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.equal(detail.status, 'succeeded', JSON.stringify({ status: detail?.status, error: detail?.errorCode }))
    assert.ok(detail.stats)
    assert.ok(changes.includes(runId))
    const page = await store.listRuns({ actorId: 'desktop', limit: 10 })
    assert.equal(page.items.some(item => item.runId === runId), true)
    console.log('RUN_IPC_REPORT=' + JSON.stringify({ runId, status: detail.status, itemCount: preview.value.itemCount,
      transfers: detail.stats.transfers, bytes: detail.stats.bytes, remotePrefix: request.destination.prefix,
      electron: process.versions.electron }))
    await store.close()
    store = null
    rcd.dispose()
    rcd = null
    app.quit()
  } catch (error) {
    console.error('RUN_IPC_FIXTURE_FAILED=' + (error && error.message ? error.message : 'unknown'))
    try { if (store) await store.close() } catch {}
    try { if (rcd) rcd.dispose() } catch {}
    app.exit(1)
  }
})
