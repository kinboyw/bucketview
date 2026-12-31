const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { app, safeStorage } = require('electron')

const [compiledDirectory, fixtureDirectory, phase] = process.argv.slice(2)
app.setPath('userData', path.join(fixtureDirectory, 'profile'))
app.disableHardwareAcceleration()
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('use-mock-keychain')
}
let shutdownStarted = false
app.on('before-quit', event => {
  if (shutdownStarted) return
  shutdownStarted = true
  event.preventDefault()
  setImmediate(() => app.quit())
})
app.whenReady().then(() => {
  try {
    const { ConnectionRepository } = require(path.join(compiledDirectory, 'electron/main/storage-workbench/connection-repository.js'))
    const { createCredentialCipher, createConnectionPersistence } = require(path.join(compiledDirectory, 'electron/main/storage-workbench/connection-persistence.js'))
    const filename = path.join(fixtureDirectory, 'config/workbench-connections.json')
    let oldDocument = null
    if (phase === 'migrate') {
      const prior = JSON.parse(fs.readFileSync(filename, 'utf8'))
      const config = prior.connections[0]
      const cipher = createCredentialCipher(safeStorage)
      oldDocument = JSON.stringify({ schemaVersion: 1, connections: [{ config,
        sealedCredentials: cipher.seal(JSON.stringify({ connectionId: config.id,
          credentialRevision: config.credentialRef.revision,
          credentials: { accessKeyId: 'electron-fixture-access', accessKeySecret: 'electron-fixture-secret' },
        })) }] })
      fs.writeFileSync(filename, oldDocument)
    }
    const snapshots = []
    const repository = new ConnectionRepository(createConnectionPersistence(path.join(fixtureDirectory, 'config')),
      createCredentialCipher(safeStorage), (config, credentials) => snapshots.push({ config, credentials }))
    repository.initialize()
    if (phase === 'write') {
      assert.equal(snapshots.length, 0)
      repository.save({ connectionId: null, expectedRevision: null, displayName: 'Electron fixture', group: '',
        enabled: true, configLocked: false, lifetime: 'persistent',
        publicConfig: { endpoint: 's3.example.invalid', region: 'us-east-1', useSSL: true, pathStyle: true },
        scopePolicy: { kind: 'bucket', bucket: 'fixture-bucket' }, defaultLocation: { container: 'fixture-bucket', rawPath: '' },
        credentials: { accessKeyId: 'electron-fixture-access', accessKeySecret: 'electron-fixture-secret' },
      })
    } else assert.ok(['read', 'migrate', 'read-migrated'].includes(phase))
    assert.equal(snapshots.length, 1)
    assert.equal(snapshots[0].credentials.accessKeyId, 'electron-fixture-access')
    assert.equal(snapshots[0].credentials.accessKeySecret, 'electron-fixture-secret')
    const stored = fs.readFileSync(filename, 'utf8')
    const parsedDoc = JSON.parse(stored)
    assert.equal(parsedDoc.schemaVersion, 3)
    assert.ok(Array.isArray(parsedDoc.connectionHistory?.[snapshots[0].config.id]))
    if (phase === 'migrate') assert.equal(fs.readFileSync(filename + '.v1.backup.json', 'utf8'), oldDocument)
    assert.equal(stored.includes('electron-fixture-secret'), false)
    assert.equal(stored.includes('electron-fixture-access'), false)
    console.log('CONNECTION_REPOSITORY_REPORT=' + JSON.stringify({ phase, platform: process.platform,
      electron: process.versions.electron, encrypted: true, restored: phase !== 'write' }))
    app.quit()
  } catch {
    console.error('Electron credential repository fixture failed; no credential details are printed.')
    app.exit(1)
  }
})
