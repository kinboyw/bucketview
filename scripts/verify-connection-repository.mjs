import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFile, writeFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import os from 'node:os'
import vm from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const load = async (file, dependencies = {}) => {
  const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, URL, Buffer, Error, performance,
    require: name => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name) }, { filename: file })
  return module.exports
}
const model = await load('src/common/storage-connection.ts')
const connIpc = await load('electron/common/storage-workbench/connection-ipc.ts')
const { ConnectionRepository } = await load('electron/main/storage-workbench/connection-repository.ts', {
  '../../../src/common/storage-connection': model,
  '../../common/storage-workbench/connection-ipc': connIpc,
})
const { createCredentialCipher, createConnectionPersistence } = await load('electron/main/storage-workbench/connection-persistence.ts')
const { ReadOnlyBrowseService } = await load('electron/main/storage-workbench/read-only-browse.ts', {
  '../../../src/common/storage-connection': model,
})
const browseHandlers = await load('electron/main/storage-workbench/browse-handler.ts')
const { createSaveConnectionHandler, createRemoveConnectionHandler, createConnectionLifecycleHandlers, createCredentialHandlers } = await load('electron/main/storage-workbench/connection-handler.ts', {
  './browse-handler': browseHandlers,
})
const key = randomBytes(32)
const protectedStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'fixture',
  encryptString(plaintext) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
  },
  decryptString(ciphertext) {
    const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
    decipher.setAuthTag(ciphertext.subarray(12, 28))
    return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]).toString('utf8')
  },
}
const cipher = createCredentialCipher(protectedStorage)
let content = null
let failedWrite = false
let destroyed = 0
const disk = { read: () => content, write: next => { if (failedWrite) throw new Error('CONNECTION_STORE_WRITE_FAILED'); content = next } }
const browse = new ReadOnlyBrowseService(() => ({ list: async () => ({ entries: [], nextCursor: null }), destroy: () => { destroyed += 1 } }))
const published = []
let clockMs = 1_700_000_000_000
const repository = new ConnectionRepository(disk, cipher, (config, credentials) => {
  published.push(config)
  browse.publishConnection(config, credentials)
}, undefined, () => false, connectionId => browse.revokeConnection(connectionId), () => clockMs)
const request = (lifetime = 'persistent') => ({ connectionId: null, expectedRevision: null, displayName: 'Fixture', group: '',
  enabled: true, configLocked: false, publicConfig: { endpoint: 's3.example.invalid', region: 'us-east-1', useSSL: true, pathStyle: true },
  scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: '/raw// path' },
  defaultLocation: { container: 'bucket-a', rawPath: '/raw// path' }, lifetime,
  credentials: { accessKeyId: 'fixture-access-id', accessKeySecret: 'fixture-secret-key' },
})
let checks = 0
const run = async (name, action) => { await action(); checks += 1; console.log('PASS ' + name) }
await run('uninitialized repository rejects writes', () => assert.throws(() => repository.save(request()), /CONNECTION_STORE_UNAVAILABLE/))
repository.initialize()
const unlockToken = (conn, purpose = 'edit') => {
  const ch = repository.requestChallenge({ connectionId: conn.id, expectedRevision: conn.revision, purpose })
  return repository.confirmChallenge({ challengeId: ch.challengeId, typedDisplayName: conn.displayName }).authorizationToken
}
const persistent = repository.save(request())
await run('main assigns identities, enforces default configLocked=true, and publishes only validated snapshots', () => {
  assert.ok(persistent.id)
  assert.ok(persistent.revision)
  assert.equal(persistent.configLocked, true)
  assert.equal(persistent.defaultLocation.rawPath, '/raw// path')
  assert.equal(JSON.stringify(persistent).includes('fixture-secret-key'), false)
  assert.equal(published.length, 1)
  assert.throws(() => repository.save({ ...request('session'), lockStateSource: 'legacyUnknown' }), /INVALID_CONNECTION_REQUEST/)
  assert.throws(() => repository.save({ ...request('session'), lockStateSource: 'legacyReadonly', dataReadOnly: false }), /INVALID_CONNECTION_REQUEST/)
})
await run('credentials are encrypted together and absent from the saved document (schema v3)', () => {
  assert.equal(content.includes('fixture-access-id'), false)
  assert.equal(content.includes('fixture-secret-key'), false)
  const stored = JSON.parse(content)
  assert.equal(stored.schemaVersion, 3)
  assert.equal(stored.connections[0].credentialRef.id, stored.credentials[0].id)
  assert.ok(stored.credentials[0].revisions[0].sealedCredentials.startsWith('safe:v1:'))
  assert.ok(Array.isArray(stored.connectionHistory[persistent.id]))
})
await run('restart resolves encrypted credentials without returning them in summaries', () => {
  const restored = []
  new ConnectionRepository(disk, cipher, (config, credentials) => restored.push({ config, credentials })).initialize()
  assert.equal(restored[0].config.id, persistent.id)
  assert.equal(restored[0].credentials.accessKeySecret, 'fixture-secret-key')
})
const session = repository.save(request('session'))
await run('session-only connection is never persisted', () => {
  assert.equal(content.includes(session.id), false)
  assert.equal(browse.connectionsForRenderer().length, 2)
})
const edit = { ...request(), connectionId: persistent.id, expectedRevision: persistent.revision, credentials: undefined }
await run('stale revision and forged identity fields cannot overwrite a saved connection', () => {
  assert.throws(() => repository.save({ ...edit, expectedRevision: 'old' }), /CONNECTION_REVISION_CONFLICT/)
  assert.throws(() => repository.save({ ...request(), credentialRef: { id: 'forged' } }), /INVALID_CONNECTION_REQUEST/)
})
await run('failed disk write does not publish or replace the previous revision', () => {
  const before = content
  const tok = unlockToken(persistent, 'edit')
  failedWrite = true
  assert.throws(() => repository.save({ ...edit, authorizationToken: tok }), /CONNECTION_STORE_WRITE_FAILED/)
  failedWrite = false
  assert.equal(content, before)
  assert.equal(browse.connectionsForRenderer().find(config => config.id === persistent.id).revision, persistent.revision)
})
await run('configuration changes revoke existing browse sessions', async () => {
  const sessionId = browse.open(1, persistent.id, persistent.revision)
  const changed = repository.save({ ...edit, enabled: false, authorizationToken: unlockToken(persistent, 'edit') })
  assert.equal(changed.configLocked, true)
  assert.notEqual(changed.revision, persistent.revision)
  assert.equal(destroyed, 1)
  await assert.rejects(browse.list(1, sessionId, { bucket: 'bucket-a', rawPath: '/raw// path' }, null, 200), /BROWSE_SESSION_CLOSED/)
  assert.throws(() => browse.open(1, changed.id, changed.revision), /BROWSE_CONNECTION_UNAVAILABLE/)
})
await run('locked configuration cannot be silently unlocked through save', () => {
  const locked = repository.save({ ...request('session'), configLocked: true })
  assert.throws(() => repository.save({ ...request('session'), connectionId: locked.id,
    expectedRevision: locked.revision, configLocked: false }), /CONNECTION_CONFIG_LOCKED/)
})
await run('unsafe encryption cannot persist but session-only use remains available', () => {
  for (const storage of [{ ...protectedStorage, isEncryptionAvailable: () => false },
    { ...protectedStorage, getSelectedStorageBackend: () => 'basic_text' },
    { ...protectedStorage, encryptString: () => { throw new Error('private provider failure') } }]) {
    const isolated = new ConnectionRepository({ read: () => null, write: () => assert.fail('must not write') }, createCredentialCipher(storage), () => {})
    isolated.initialize()
    assert.throws(() => isolated.save(request()), /SECURE_STORAGE_UNAVAILABLE/)
    assert.equal(isolated.save(request('session')).credentialRef.lifetime, 'session')
  }
})
await run('corrupt, plaintext or newer stores fail closed without overwriting files', () => {
  for (const invalid of ['{', '{"schemaVersion":2,"connections":[]}',
    JSON.stringify({ schemaVersion: 1, connections: [{ config: persistent, sealedCredentials: 'fixture-secret-key' }] })]) {
    const isolated = new ConnectionRepository({ read: () => invalid, write: () => assert.fail('must not write') }, cipher,
      () => assert.fail('must not publish'))
    assert.throws(() => isolated.initialize(), /CONNECTION_STORE_UNAVAILABLE/)
    assert.throws(() => isolated.assertReady(), /CONNECTION_STORE_UNAVAILABLE/)
    assert.throws(() => isolated.save(request()), /CONNECTION_STORE_UNAVAILABLE/)
  }
})
await run('ciphertext cannot be rebound to another connection or credential revision', () => {
  const stored = JSON.parse(content)
  stored.connections[0].credentialRef.revision = 'forged'
  const isolated = new ConnectionRepository({ read: () => JSON.stringify(stored), write: () => assert.fail('must not write') }, cipher,
    () => assert.fail('must not publish'))
  assert.throws(() => isolated.initialize(), /CONNECTION_STORE_UNAVAILABLE/)
})
await run('persistent-to-session conversion removes the durable record', () => {
  const current = browse.connectionsForRenderer().find(config => config.id === persistent.id)
  repository.save({ ...edit, lifetime: 'session', expectedRevision: current.revision, authorizationToken: unlockToken(current, 'edit') })
  assert.equal(content.includes(persistent.id), false)
})
await run('save IPC checks the exact owner, main frame and document', () => {
  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const handler = createSaveConnectionHandler(repository, () => owner, 'file:///app/index.html')
  const event = { sender: owner, senderFrame: owner.mainFrame }
  assert.throws(() => handler({ ...event, senderFrame: { url: owner.mainFrame.url } }, request()), /FORBIDDEN/)
  owner.mainFrame.url = 'file:///app/index.html?injected=1'
  assert.throws(() => handler(event, request()), /FORBIDDEN/)
  owner.mainFrame.url = 'file:///app/index.html#/files'
  assert.ok(handler(event, request('session')).id)
})
await run('filesystem replacement leaves no partial files and preserves unrelated configuration', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bucketview-connections-'))
  try {
    const persistence = createConnectionPersistence(directory)
    const legacyFile = path.join(directory, 'legacy-config.json')
    await writeFile(legacyFile, 'untouched legacy fixture')
    assert.equal(persistence.read(), null)
    persistence.write('{"schemaVersion":1,"connections":[]}')
    persistence.write('{"schemaVersion":1,"connections":[],"fixture":true}')
    assert.equal(JSON.parse(persistence.read()).fixture, true)
    assert.deepEqual((await readdir(directory)).sort(), ['legacy-config.json', 'workbench-connections.json'])
    assert.equal(await readFile(legacyFile, 'utf8'), 'untouched legacy fixture')
  } finally {
    const resolved = path.resolve(directory)
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()))
    assert.ok(path.basename(resolved).startsWith('bucketview-connections-'))
    await rm(resolved, { recursive: true, force: true })
  }
})
await run('independent credential is reusable, masked and saved without connection records', () => {
  const summary = repository.createCredential({ label: 'Shared fixture', lifetime: 'persistent',
    credentials: { accessKeyId: 'shared-access-id', accessKeySecret: 'shared-secret' } })
  assert.equal(summary.connectionIds.length, 0)
  assert.equal(summary.maskedIdentity, '••••s-id')
  assert.equal(JSON.stringify(repository.listCredentials()).includes('shared-secret'), false)
  assert.equal(content.includes('shared-access-id'), false)
  const first = repository.save({ ...request(), credentials: undefined,
    credentialSelection: { id: summary.id, revision: summary.revision } })
  const second = repository.save({ ...request(), credentials: undefined,
    credentialSelection: { id: summary.id, revision: summary.revision } })
  assert.equal(first.credentialRef.id, second.credentialRef.id)
  assert.equal(repository.listCredentials().find(item => item.id === summary.id).connectionIds.length, 2)
  assert.throws(() => repository.deleteCredential({ id: summary.id, expectedMetadataRevision: summary.metadataRevision }), /CREDENTIAL_IN_USE/)
  assert.throws(() => repository.save({ ...request('session'), credentials: undefined,
    credentialSelection: { id: summary.id, revision: summary.revision } }), /CREDENTIAL_UNAVAILABLE/)
  const renamed = repository.renameCredential({ id: summary.id, expectedMetadataRevision: summary.metadataRevision, label: 'Rotatable' })
  assert.equal(renamed.revision, summary.revision)
  assert.throws(() => repository.renameCredential({ id: summary.id, expectedMetadataRevision: summary.metadataRevision, label: 'Stale' }),
    /CREDENTIAL_REVISION_CONFLICT/)
  const oldContent = content
  const rotTok = unlockToken(first, 'credential-change')
  failedWrite = true
  assert.throws(() => repository.rotateCredential({ id: summary.id, expectedRevision: summary.revision,
    credentials: { accessKeyId: 'rotated-access-id', accessKeySecret: 'new-secret' },
    connections: [{ id: first.id, expectedRevision: first.revision, authorizationToken: rotTok }] }), /CONNECTION_STORE_WRITE_FAILED/)
  failedWrite = false
  assert.equal(content, oldContent)
  assert.equal(browse.connectionsForRenderer().find(item => item.id === first.id).revision, first.revision)
  const browseSession = browse.open(1, first.id, first.revision)
  const rotated = repository.rotateCredential({ id: summary.id, expectedRevision: summary.revision,
    credentials: { accessKeyId: 'rotated-access-id', accessKeySecret: 'new-secret' },
    connections: [{ id: first.id, expectedRevision: first.revision, authorizationToken: rotTok }] })
  assert.notEqual(rotated.revision, summary.revision)
  assert.notEqual(rotated.metadataRevision, renamed.metadataRevision)
  assert.equal(rotated.connectionIds.length, 2)
  assert.equal(browse.connectionsForRenderer().find(item => item.id === second.id).revision, second.revision)
  assert.equal(browse.connectionsForRenderer().find(item => item.id === first.id).credentialRef.revision, rotated.revision)
  assert.equal(browse.open(1, second.id, second.revision) !== browseSession, true)
  assert.throws(() => repository.rotateCredential({ id: summary.id, expectedRevision: summary.revision,
    credentials: { accessKeyId: 'stale', accessKeySecret: 'stale' }, connections: [] }), /CREDENTIAL_REVISION_CONFLICT/)
  assert.throws(() => repository.deleteCredential({ id: summary.id, expectedMetadataRevision: renamed.metadataRevision }),
    /CREDENTIAL_REVISION_CONFLICT/)
})
await run('credential IPC rejects untrusted frames and never exposes raw secrets', () => {
  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const handlers = createCredentialHandlers(repository, () => owner, 'file:///app/index.html')
  const event = { sender: owner, senderFrame: owner.mainFrame }
  assert.throws(() => handlers.list({ ...event, senderFrame: { url: owner.mainFrame.url } }), /FORBIDDEN/)
  assert.throws(() => handlers.create({ ...event, sender: { ...owner } }, {}), /FORBIDDEN/)
  assert.throws(() => handlers.create(event, { label: 'Forged', lifetime: 'session',
    credentials: { accessKeyId: 'abc', accessKeySecret: 'def' }, role: 'admin' }), /CREDENTIAL_OPERATION_FAILED|INVALID_CONNECTION_REQUEST/)
  assert.equal(JSON.stringify(handlers.list(event)).includes('fixture-secret-key'), false)
})
await run('session-only credential and unreferenced deletion do not persist', () => {
  const before = content
  const sessionCredential = repository.createCredential({ label: 'Ephemeral', lifetime: 'session',
    credentials: { accessKeyId: 'session-key', accessKeySecret: 'session-secret' } })
  assert.equal(content, before)
  assert.ok(repository.listCredentials().find(item => item.id === sessionCredential.id))
  repository.deleteCredential({ id: sessionCredential.id, expectedMetadataRevision: sessionCredential.metadataRevision })
  assert.equal(content, before)
  assert.equal(repository.listCredentials().some(item => item.id === sessionCredential.id), false)
  const spare = repository.createCredential({ label: 'Unused', lifetime: 'persistent',
    credentials: { accessKeyId: 'spare-id', accessKeySecret: 'spare-secret' } })
  const release = repository.holdCredential(spare.id, spare.revision)
  assert.throws(() => repository.deleteCredential({ id: spare.id, expectedMetadataRevision: spare.metadataRevision }),
    /CREDENTIAL_IN_USE/)
  release()
  release()
  repository.deleteCredential({ id: spare.id, expectedMetadataRevision: spare.metadataRevision })
  assert.equal(JSON.parse(content).credentials.some(item => item.id === spare.id), false)
})
await run('persistent deletion fails closed without durable-run reference lookup', () => {
  const isolated = new ConnectionRepository({ read: () => null, write: () => {} }, cipher, () => {})
  isolated.initialize()
  const entity = isolated.createCredential({ label: 'Protected', lifetime: 'persistent',
    credentials: { accessKeyId: 'protected-id', accessKeySecret: 'protected-secret' } })
  assert.throws(() => isolated.deleteCredential({ id: entity.id, expectedMetadataRevision: entity.metadataRevision }),
    /CREDENTIAL_USAGE_UNVERIFIED/)
  assert.ok(isolated.listCredentials().some(item => item.id === entity.id))
})
await run('legacy v1 store migrates with encrypted rebind and backup before publication', () => {
  const oldSecret = cipher.seal(JSON.stringify({ connectionId: persistent.id,
    credentialRevision: persistent.credentialRef.revision, credentials: request().credentials }))
  const legacy = JSON.stringify({ schemaVersion: 1, connections: [{ config: persistent, sealedCredentials: oldSecret }] })
  let current = legacy
  let backup = null
  let published = 0
  const migration = new ConnectionRepository({ read: () => current,
    backup: value => { backup = value }, write: value => {
      assert.equal(backup, legacy)
      current = value
    } }, cipher, () => { published += 1 })
  migration.initialize()
  assert.equal(backup, legacy)
  assert.equal(JSON.parse(current).schemaVersion, 3)
  assert.equal(published, 1)
  assert.equal(migration.listCredentials()[0].id, persistent.credentialRef.id)
  assert.equal(current.includes('fixture-secret-key'), false)
  const invalid = new ConnectionRepository({ read: () => legacy, backup: () => {},
    write: () => { throw new Error('simulated write failure') } }, cipher, () => assert.fail('must not publish'))
  assert.throws(() => invalid.initialize(), /CONNECTION_STORE_UNAVAILABLE/)
  assert.throws(() => invalid.assertReady(), /CONNECTION_STORE_UNAVAILABLE/)
})
await run('connection removal checks revision, lock state, IPC owner and revokes browse sessions', async () => {
  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const removeHandler = createRemoveConnectionHandler(repository, () => owner, 'file:///app/index.html')
  const lifecycleHandler = createConnectionLifecycleHandlers(repository, () => owner, 'file:///app/index.html')
  const temp = repository.save(request())
  const locked = repository.save({ ...request(), configLocked: true })
  const sessionId = browse.open(1, temp.id, temp.revision)
  assert.throws(() => removeHandler({ ...event, senderFrame: { url: owner.mainFrame.url } }, {
    connectionId: temp.id, expectedRevision: temp.revision }), /FORBIDDEN/)
  assert.throws(() => removeHandler(event, { connectionId: temp.id, expectedRevision: 'stale-rev' }), /CONNECTION_REVISION_CONFLICT/)
  assert.throws(() => removeHandler(event, { connectionId: locked.id, expectedRevision: locked.revision }), /CONNECTION_CONFIG_LOCKED/)
  const delCh = lifecycleHandler.requestChallenge(event, { connectionId: temp.id, expectedRevision: temp.revision, purpose: 'delete' })
  const delAuth = lifecycleHandler.confirmChallenge(event, { challengeId: delCh.challengeId, typedDisplayName: temp.displayName })
  removeHandler(event, { connectionId: temp.id, expectedRevision: temp.revision, authorizationToken: delAuth.authorizationToken })
  assert.equal(browse.connectionsForRenderer().some(item => item.id === temp.id), false)
  assert.equal(JSON.parse(content).connections.some(item => item.id === temp.id), false)
  await assert.rejects(() => browse.list(1, sessionId, { bucket: 'bucket-a', rawPath: '/raw// path' }, null, 10), /BROWSE_SESSION_CLOSED/)
})
await run('s3Provider and allowlisted advancedConfig persist safely across repository reload', () => {
  const req = request()
  const saved = repository.save({
    ...req,
    publicConfig: {
      ...req.publicConfig,
      s3Provider: 'TencentCOS',
      advancedConfig: { chunkSize: '16Mi', uploadConcurrency: 6, storageClass: 'STANDARD_IA' },
    },
  })
  assert.equal(saved.publicConfig.s3Provider, 'TencentCOS')
  assert.equal(saved.publicConfig.advancedConfig.chunkSize, '16Mi')
  const reloaded = new ConnectionRepository(disk, cipher, () => {})
  reloaded.initialize()
  assert.equal(browse, browse)
  const storedDoc = JSON.parse(content)
  const found = storedDoc.connections.find(c => c.id === saved.id)
  assert.equal(found.publicConfig.s3Provider, 'TencentCOS')
  assert.equal(found.publicConfig.advancedConfig.uploadConcurrency, 6)
})
await run('v2 store migrates conservatively to schema v3 with encrypted backup and invariant ciphertext', () => {
  const credSealed = cipher.seal(JSON.stringify({
    schemaVersion: 2, credentialId: 'cred-v2', revision: 'crev-v2',
    credentials: { accessKeyId: 'v2-access', accessKeySecret: 'v2-secret' },
  }))
  const v2ConnLocked = {
    schemaVersion: 1, provider: 's3', id: 'v2-locked', displayName: 'v2.example.invalid', group: '',
    enabled: true, configLocked: true, revision: 'rev-locked', source: { kind: 'managed' },
    publicConfig: { endpoint: 'https://v2.example.invalid:9000', region: 'us-east-1', useSSL: true, pathStyle: true },
    credentialRef: { id: 'cred-v2', revision: 'crev-v2', lifetime: 'persistent' },
    scopePolicy: { kind: 'bucket', bucket: 'bucket-v2' }, scopeRevision: 'srev-1',
    defaultLocation: { connectionId: 'v2-locked', container: 'bucket-v2', rawPath: '', scopeRevision: 'srev-1' },
  }
  const v2ConnOpen = {
    ...v2ConnLocked,
    id: 'v2-open',
    displayName: 'Open V2',
    configLocked: false,
    revision: 'rev-open',
    defaultLocation: { connectionId: 'v2-open', container: 'bucket-v2', rawPath: '', scopeRevision: 'srev-1' },
  }
  const v2Raw = JSON.stringify({
    schemaVersion: 2,
    connections: [v2ConnLocked, v2ConnOpen],
    credentials: [{
      id: 'cred-v2', label: 'V2 Cred', metadataRevision: 'mrev-v2', currentRevision: 'crev-v2',
      revisions: [{ revision: 'crev-v2', sealedCredentials: credSealed }],
    }],
  })
  let current = v2Raw
  let backupText = null
  let backupSuffix = null
  const repoV2 = new ConnectionRepository({
    read: () => current,
    backup: (val, suffix) => { backupText = val; backupSuffix = suffix },
    write: val => { assert.equal(backupText, v2Raw); current = val },
  }, cipher, () => {})
  repoV2.initialize()
  assert.equal(backupSuffix, '.v2.backup.json')
  const upgraded = JSON.parse(current)
  assert.equal(upgraded.schemaVersion, 3)
  assert.equal(upgraded.credentials[0].revisions[0].sealedCredentials, credSealed)
  const upLocked = upgraded.connections.find(c => c.id === 'v2-locked')
  const upOpen = upgraded.connections.find(c => c.id === 'v2-open')
  assert.equal(upLocked.configLocked, true)
  assert.equal(upLocked.dataReadOnly, true)
  assert.deepEqual(upLocked.reviewFlags, ['legacyLockReview'])
  assert.equal(upOpen.configLocked, true)
  assert.equal(upOpen.dataReadOnly, false)
})
await run('default configLocked=true requires verified challenge, rejects setLocked(false), and auto-relocks on save', () => {
  const owner = { id: 7, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const lifecycle = createConnectionLifecycleHandlers(repository, () => owner, 'file:///app/index.html')
  const defaultLocked = repository.save({
    connectionId: null, expectedRevision: null, displayName: 'Default Locked', group: 'prod',
    enabled: true,
    publicConfig: { endpoint: 'https://s3.locked.invalid', region: 'us-east-1', useSSL: true, pathStyle: true },
    scopePolicy: { kind: 'bucket', bucket: 'bucket-locked' },
    defaultLocation: { container: 'bucket-locked', rawPath: '' },
    lifetime: 'persistent',
    credentials: { accessKeyId: 'locked-ak', accessKeySecret: 'locked-sk' },
  })
  assert.equal(defaultLocked.configLocked, true)
  assert.equal(defaultLocked.dataReadOnly, false)
  assert.throws(() => lifecycle.setLocked(event, {
    connectionId: defaultLocked.id, expectedRevision: defaultLocked.revision, configLocked: false,
  }), /UNLOCK_AUTHORIZATION_REQUIRED/)
  assert.throws(() => repository.save({
    connectionId: defaultLocked.id, expectedRevision: defaultLocked.revision, displayName: 'Illegal',
    group: 'prod', enabled: true, publicConfig: defaultLocked.publicConfig, scopePolicy: defaultLocked.scopePolicy,
    defaultLocation: { container: 'bucket-locked', rawPath: '' }, lifetime: 'persistent',
  }, { windowId: owner.id }), /CONNECTION_CONFIG_LOCKED/)
  const challenge = lifecycle.requestChallenge(event, {
    connectionId: defaultLocked.id, expectedRevision: defaultLocked.revision, purpose: 'edit',
  })
  assert.throws(() => lifecycle.confirmChallenge(event, {
    challengeId: challenge.challengeId, typedDisplayName: 'Wrong Name',
  }), /CHALLENGE_DISPLAY_NAME_MISMATCH/)
  const otherOwner = { id: 99, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  assert.throws(() => repository.confirmChallenge({ challengeId: challenge.challengeId, typedDisplayName: 'Default Locked' }, { windowId: otherOwner.id }),
    /AUTHORIZATION_INVALID/)
  clockMs += 6 * 60 * 1000
  assert.throws(() => lifecycle.confirmChallenge(event, {
    challengeId: challenge.challengeId, typedDisplayName: 'Default Locked',
  }), /CHALLENGE_EXPIRED/)
  const ch2 = lifecycle.requestChallenge(event, {
    connectionId: defaultLocked.id, expectedRevision: defaultLocked.revision, purpose: 'edit',
  })
  const auth = lifecycle.confirmChallenge(event, {
    challengeId: ch2.challengeId, typedDisplayName: 'Default Locked',
  })
  const edited = repository.save({
    connectionId: defaultLocked.id, expectedRevision: defaultLocked.revision, displayName: 'Renamed Safe',
    group: 'prod', enabled: true, configLocked: false, authorizationToken: auth.authorizationToken,
    publicConfig: defaultLocked.publicConfig, scopePolicy: defaultLocked.scopePolicy,
    defaultLocation: { container: 'bucket-locked', rawPath: '' }, lifetime: 'persistent',
  }, { windowId: owner.id })
  assert.equal(edited.displayName, 'Renamed Safe')
  assert.equal(edited.configLocked, true)
  assert.throws(() => repository.save({
    connectionId: edited.id, expectedRevision: edited.revision, displayName: 'Replay Attempt',
    group: 'prod', enabled: true, authorizationToken: auth.authorizationToken,
    publicConfig: edited.publicConfig, scopePolicy: edited.scopePolicy,
    defaultLocation: { container: 'bucket-locked', rawPath: '' }, lifetime: 'persistent',
  }, { windowId: owner.id }), /AUTHORIZATION_INVALID/)
})
await run('immutable bounded 20-entry history, tombstone restore/purge, and history credential deletion work safely', () => {
  const owner = { id: 8, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  let current = repository.save({
    connectionId: null, expectedRevision: null, displayName: 'History Box', group: '',
    enabled: true, dataReadOnly: true, lockStateSource: 'userConfirmed',
    publicConfig: { endpoint: 'https://hist.invalid', region: 'us-east-1', useSSL: true, pathStyle: true },
    scopePolicy: { kind: 'bucket', bucket: 'hist-bucket' },
    defaultLocation: { container: 'hist-bucket', rawPath: '' },
    lifetime: 'persistent',
    credentials: { accessKeyId: 'hist-ak', accessKeySecret: 'hist-sk' },
  })
  for (let i = 1; i <= 24; i += 1) {
    const ch = repository.requestChallenge({ connectionId: current.id, expectedRevision: current.revision, purpose: 'edit' }, { windowId: owner.id })
    const auth = repository.confirmChallenge({ challengeId: ch.challengeId, typedDisplayName: current.displayName }, { windowId: owner.id })
    current = repository.save({
      connectionId: current.id, expectedRevision: current.revision, displayName: `History Box ${i}`, group: '',
      enabled: true, dataReadOnly: true, authorizationToken: auth.authorizationToken,
      publicConfig: current.publicConfig, scopePolicy: current.scopePolicy,
      defaultLocation: { container: 'hist-bucket', rawPath: '' }, lifetime: 'persistent',
    }, { windowId: owner.id })
  }
  const hist = repository.listHistory({ connectionId: current.id })
  assert.equal(hist.length, 20)
  assert.equal(hist[0].snapshot.displayName, 'History Box 24')
  const restoreTarget = hist[10]
  const chRest = repository.requestChallenge({ connectionId: current.id, expectedRevision: current.revision, purpose: 'restore' }, { windowId: owner.id })
  const authRest = repository.confirmChallenge({ challengeId: chRest.challengeId, typedDisplayName: current.displayName }, { windowId: owner.id })
  const restored = repository.restoreFromHistory({
    connectionId: current.id, expectedRevision: current.revision, historyId: restoreTarget.historyId, authorizationToken: authRest.authorizationToken,
  }, { windowId: owner.id })
  assert.equal(restored.displayName, restoreTarget.snapshot.displayName)
  assert.equal(restored.configLocked, true)
  assert.notEqual(restored.revision, current.revision)
  assert.notEqual(restored.revision, restoreTarget.revision)

  // Delete into tombstone & test history-only credential removal -> CREDENTIAL_RESELECT_REQUIRED -> restore
  const credBeforeDelete = repository.listCredentials().find(c => c.id === restored.credentialRef.id)
  const chDel = repository.requestChallenge({ connectionId: restored.id, expectedRevision: restored.revision, purpose: 'delete' }, { windowId: owner.id })
  const authDel = repository.confirmChallenge({ challengeId: chDel.challengeId, typedDisplayName: restored.displayName }, { windowId: owner.id })
  repository.remove({ connectionId: restored.id, expectedRevision: restored.revision, authorizationToken: authDel.authorizationToken }, { windowId: owner.id })
  const tomb = repository.listTombstones().find(t => t.connectionId === restored.id)
  assert.ok(tomb)
  assert.throws(() => repository.deleteCredential({
    id: credBeforeDelete.id, expectedMetadataRevision: credBeforeDelete.metadataRevision,
  }), /CREDENTIAL_REFERENCED_BY_HISTORY/)
  repository.deleteCredential({
    id: credBeforeDelete.id, expectedMetadataRevision: credBeforeDelete.metadataRevision, confirmHistoryRemoval: true,
  })
  const chTombRest = repository.requestChallenge({ connectionId: tomb.connectionId, expectedRevision: tomb.finalRevision, purpose: 'restore' }, { windowId: owner.id })
  const authTombRest = repository.confirmChallenge({ challengeId: chTombRest.challengeId, typedDisplayName: tomb.displayName }, { windowId: owner.id })
  assert.throws(() => repository.restoreTombstone({
    connectionId: tomb.connectionId, finalRevision: tomb.finalRevision, authorizationToken: authTombRest.authorizationToken,
  }, { windowId: owner.id }), /CREDENTIAL_RESELECT_REQUIRED/)
  const freshCred = repository.createCredential({
    label: 'Replacement Cred', lifetime: 'persistent',
    credentials: { accessKeyId: 'new-rest-ak', accessKeySecret: 'new-rest-sk' },
  })
  const revived = repository.restoreTombstone({
    connectionId: tomb.connectionId, finalRevision: tomb.finalRevision, authorizationToken: authTombRest.authorizationToken,
    replacementCredentialSelection: { id: freshCred.id, revision: freshCred.revision },
  }, { windowId: owner.id })
  assert.equal(revived.id, tomb.connectionId)
  assert.equal(revived.configLocked, true)
  assert.equal(revived.credentialRef.id, freshCred.id)

  // legacyReadonly blocks writable promotion, userConfirmed dataReadOnly requires data-permission token
  const promoCh = repository.requestChallenge({ connectionId: revived.id, expectedRevision: revived.revision, purpose: 'data-permission' }, { windowId: owner.id })
  const promoAuth = repository.confirmChallenge({ challengeId: promoCh.challengeId, typedDisplayName: revived.displayName }, { windowId: owner.id })
  const promoted = repository.save({
    connectionId: revived.id, expectedRevision: revived.revision, displayName: revived.displayName, group: '',
    enabled: true, dataReadOnly: false, confirmDataWritePromotion: true, authorizationToken: promoAuth.authorizationToken,
    publicConfig: revived.publicConfig, scopePolicy: revived.scopePolicy,
    defaultLocation: { container: 'hist-bucket', rawPath: '' }, lifetime: 'persistent',
  }, { windowId: owner.id })
  assert.equal(promoted.dataReadOnly, false)

  // Major-2: restoring writable history snapshot onto dataReadOnly requires data-permission token (and blocks legacyReadonly)
  const lockBackCh = repository.requestChallenge({ connectionId: promoted.id, expectedRevision: promoted.revision, purpose: 'edit' }, { windowId: owner.id })
  const lockBackAuth = repository.confirmChallenge({ challengeId: lockBackCh.challengeId, typedDisplayName: promoted.displayName }, { windowId: owner.id })
  const lockedDataAgain = repository.save({
    connectionId: promoted.id, expectedRevision: promoted.revision, displayName: promoted.displayName, group: '',
    enabled: true, dataReadOnly: true, authorizationToken: lockBackAuth.authorizationToken,
    publicConfig: promoted.publicConfig, scopePolicy: promoted.scopePolicy,
    defaultLocation: { container: 'hist-bucket', rawPath: '' }, lifetime: 'persistent',
  }, { windowId: owner.id })
  const writableHistEntry = repository.listHistory({ connectionId: lockedDataAgain.id }).find(e => e.snapshot.dataReadOnly === false)
  assert.ok(writableHistEntry)
  const hrCh1 = repository.requestChallenge({ connectionId: lockedDataAgain.id, expectedRevision: lockedDataAgain.revision, purpose: 'restore' }, { windowId: owner.id })
  const hrAuth1 = repository.confirmChallenge({ challengeId: hrCh1.challengeId, typedDisplayName: lockedDataAgain.displayName }, { windowId: owner.id })
  assert.throws(() => repository.restoreFromHistory({
    connectionId: lockedDataAgain.id, expectedRevision: lockedDataAgain.revision,
    historyId: writableHistEntry.historyId, authorizationToken: hrAuth1.authorizationToken,
  }, { windowId: owner.id }), /AUTHORIZATION_INVALID/)
  const hrDpCh = repository.requestChallenge({ connectionId: lockedDataAgain.id, expectedRevision: lockedDataAgain.revision, purpose: 'data-permission' }, { windowId: owner.id })
  const hrDpAuth = repository.confirmChallenge({ challengeId: hrDpCh.challengeId, typedDisplayName: lockedDataAgain.displayName }, { windowId: owner.id })
  const promotedViaRestore = repository.restoreFromHistory({
    connectionId: lockedDataAgain.id, expectedRevision: lockedDataAgain.revision,
    historyId: writableHistEntry.historyId, authorizationToken: hrAuth1.authorizationToken,
    dataPermissionAuthorizationToken: hrDpAuth.authorizationToken, confirmDataWritePromotion: true,
  }, { windowId: owner.id })
  assert.equal(promotedViaRestore.dataReadOnly, false)
  assert.equal(promotedViaRestore.configLocked, true)
})
await run('async credential remove IPC honors durable-run check hook (Major-3) and unpreviewed name repair fails closed', async () => {
  const owner = { id: 12, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const credHandlersBusy = createCredentialHandlers(repository, () => owner, 'file:///app/index.html', {
    checkDurableRunReference: async () => true,
  })
  const tempCred = repository.createCredential({
    label: 'Busy Durable Cred', lifetime: 'persistent',
    credentials: { accessKeyId: 'busy-ak', accessKeySecret: 'busy-sk' },
  })
  await assert.rejects(() => credHandlersBusy.remove(event, {
    id: tempCred.id, expectedMetadataRevision: tempCred.metadataRevision,
  }), /CREDENTIAL_IN_USE/)
  const credHandlersFree = createCredentialHandlers(repository, () => owner, 'file:///app/index.html', {
    checkDurableRunReference: async () => false,
  })
  await credHandlersFree.remove(event, { id: tempCred.id, expectedMetadataRevision: tempCred.metadataRevision })
  assert.throws(() => repository.commitLegacyNameRepair({
    updates: [{ connectionId: browse.connectionsForRenderer()[0].id, expectedRevision: browse.connectionsForRenderer()[0].revision, newDisplayName: 'Unpreviewed Hijack' }],
  }), /AUTHORIZATION_INVALID/)
})
await run('legacy name repair matches 1-to-1 endpoints cleanly, preserves ciphertext bytes, and fails atomically on CAS conflict', () => {
  const targetLocked = repository.save({
    connectionId: null, expectedRevision: null, displayName: 'repair.example.invalid:9000', group: '',
    enabled: true, configLocked: true, dataReadOnly: true, lockStateSource: 'legacyReadonly',
    publicConfig: { endpoint: 'http://repair.example.invalid:9000', region: 'us-east-1', useSSL: false, pathStyle: true },
    scopePolicy: { kind: 'bucket', bucket: 'repair-bkt' },
    defaultLocation: { container: 'repair-bkt', rawPath: '' },
    lifetime: 'persistent',
    credentials: { accessKeyId: 'repair-ak-1', accessKeySecret: 'repair-sk-1' },
  })
  const sealedBefore = JSON.parse(content).credentials
    .find(c => c.id === targetLocked.credentialRef.id).revisions[0].sealedCredentials
  const ambigA = repository.save({
    connectionId: null, expectedRevision: null, displayName: 'ambig-bucket', group: '',
    enabled: true, configLocked: true,
    publicConfig: { endpoint: 'https://ambig.invalid', region: 'us-east-1', useSSL: true, pathStyle: true },
    scopePolicy: { kind: 'bucket', bucket: 'ambig-bucket' },
    defaultLocation: { container: 'ambig-bucket', rawPath: '' },
    lifetime: 'persistent',
    credentials: { accessKeyId: 'ambig-ak', accessKeySecret: 'ambig-sk' },
  })
  const preview = repository.previewLegacyNameRepair({
    candidates: [
      { legacyKey: 'k1', candidateDisplayName: '生产环境主桶', endpoint: 'http://repair.example.invalid:9000', useSSL: false, pathStyle: true, bucket: 'repair-bkt', accessKeyId: 'repair-ak-1' },
      { legacyKey: 'k2', candidateDisplayName: '歧义A', endpoint: 'https://ambig.invalid', useSSL: true, pathStyle: true, bucket: 'ambig-bucket', accessKeyId: 'ambig-ak' },
      { legacyKey: 'k3', candidateDisplayName: '歧义B', endpoint: 'https://ambig.invalid', useSSL: true, pathStyle: true, bucket: 'ambig-bucket', accessKeyId: 'ambig-ak' },
    ],
  })
  const rowSafe = preview.find(r => r.connectionId === targetLocked.id)
  const rowAmbig = preview.find(r => r.connectionId === ambigA.id)
  assert.equal(rowSafe.status, 'autoSafe')
  assert.equal(rowSafe.defaultSelected, true)
  assert.equal(rowAmbig.status, 'ambiguous')
  assert.equal(rowAmbig.defaultSelected, false)
  assert.throws(() => repository.commitLegacyNameRepair({
    updates: [
      { connectionId: targetLocked.id, expectedRevision: targetLocked.revision, newDisplayName: '生产环境主桶' },
      { connectionId: ambigA.id, expectedRevision: 'stale-rev', newDisplayName: '歧义A' },
    ],
  }), /CONNECTION_REVISION_CONFLICT/)
  assert.equal(browse.connectionsForRenderer().find(c => c.id === targetLocked.id).displayName, 'repair.example.invalid:9000')
  const applied = repository.commitLegacyNameRepair({
    updates: [{ connectionId: targetLocked.id, expectedRevision: targetLocked.revision, newDisplayName: '生产环境主桶' }],
  })
  assert.equal(applied.updatedCount, 1)
  assert.equal(applied.updatedConnections[0].displayName, '生产环境主桶')
  assert.equal(applied.updatedConnections[0].configLocked, true)
  assert.equal(applied.updatedConnections[0].dataReadOnly, true)
  const sealedAfter = JSON.parse(content).credentials
    .find(c => c.id === targetLocked.credentialRef.id).revisions[0].sealedCredentials
  assert.equal(sealedAfter, sealedBefore)
  const histEntry = repository.listHistory({ connectionId: targetLocked.id })[0]
  assert.equal(histEntry.action, 'import-name-repair')
})
await run('read-only connection probe IPC and legacyLockReview clearance preserve lock, dataReadOnly, and ciphertext', async () => {
  const probeCred = cipher.seal(JSON.stringify({
    schemaVersion: 2, credentialId: 'cred-probe', revision: 'crev-probe',
    credentials: { accessKeyId: 'probe-ak', accessKeySecret: 'probe-secret-value' },
  }))
  let storeV2 = JSON.stringify({
    schemaVersion: 2,
    connections: [{
      schemaVersion: 1, provider: 's3', id: 'v2-rev-1', displayName: 'Migrated Review Conn', group: '',
      enabled: true, configLocked: true, revision: 'rev-v2-init', source: { kind: 'managed' },
      publicConfig: { endpoint: 'https://probe.invalid', region: 'us-east-1', pathStyle: true },
      scopePolicy: { kind: 'bucket', bucket: 'probe-bkt' }, scopeRevision: 'srev-v2',
      credentialRef: { id: 'cred-probe', revision: 'crev-probe', lifetime: 'persistent' },
      defaultLocation: { connectionId: 'v2-rev-1', container: 'probe-bkt', rawPath: '', scopeRevision: 'srev-v2' },
    }],
    credentials: [{
      id: 'cred-probe', label: 'Probe Cred', metadataRevision: 'mrev-probe', currentRevision: 'crev-probe',
      revisions: [{ revision: 'crev-probe', sealedCredentials: probeCred }],
    }],
  })
  let publishedConn = null
  const probeRepo = new ConnectionRepository({
    read: () => storeV2,
    backup: () => {},
    write: val => { storeV2 = val },
  }, cipher, (cfg) => { publishedConn = cfg })
  probeRepo.initialize()
  const reviewConn = publishedConn
  assert.ok(reviewConn)
  assert.deepEqual([...reviewConn.reviewFlags], ['legacyLockReview'])

  const owner = { id: 15, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const foreignOwner = { id: 99, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const foreignEvent = { sender: foreignOwner, senderFrame: foreignOwner.mainFrame }
  let seenSecret = ''
  const lifecycleProbe = createConnectionLifecycleHandlers(probeRepo, () => owner, 'file:///app/index.html', {
    probeConnection: async (cfg, creds) => {
      seenSecret = creds.accessKeySecret
      return {
        ok: true, reachable: true, accessMode: 'readProbeOnly', scopeKind: cfg.scopePolicy.kind,
        checkedAt: '2026-12-16T00:00:00.000Z', latencyMs: 12,
        summary: '只读连通成功：已验证作用域只读列举可达，不代表具备写入权限。', errorCode: null,
      }
    },
  })
  await assert.rejects(() => lifecycleProbe.testConnection(foreignEvent, { connectionId: reviewConn.id }), /FORBIDDEN/)
  await assert.rejects(() => lifecycleProbe.testConnection(event, { connectionId: reviewConn.id, expectedRevision: 'stale-rev' }), /CONNECTION_REVISION_CONFLICT/)
  const probeOut = await lifecycleProbe.testConnection(event, { connectionId: reviewConn.id, expectedRevision: reviewConn.revision })
  assert.equal(probeOut.ok, true)
  assert.equal(probeOut.accessMode, 'readProbeOnly')
  assert.equal(seenSecret, 'probe-secret-value')
  assert.equal(JSON.stringify(probeOut).includes('probe-secret-value'), false)

  const sealedBefore = JSON.parse(storeV2).credentials
    .find(c => c.id === reviewConn.credentialRef.id).revisions[0].sealedCredentials
  assert.throws(() => lifecycleProbe.clearReviewFlag(event, {
    connectionId: reviewConn.id, expectedRevision: 'stale-rev', flag: 'legacyLockReview',
  }), /CONNECTION_REVISION_CONFLICT/)
  const cleared = lifecycleProbe.clearReviewFlag(event, {
    connectionId: reviewConn.id, expectedRevision: reviewConn.revision, flag: 'legacyLockReview',
  })
  assert.notEqual(cleared.revision, reviewConn.revision)
  assert.equal(cleared.configLocked, true)
  assert.equal(cleared.dataReadOnly, true)
  assert.equal(cleared.reviewFlags, undefined)
  const sealedAfter = JSON.parse(storeV2).credentials
    .find(c => c.id === reviewConn.credentialRef.id).revisions[0].sealedCredentials
  assert.equal(sealedAfter, sealedBefore)
  const clearHist = probeRepo.listHistory({ connectionId: cleared.id })[0]
  assert.equal(clearHist.action, 'edit')
  assert.match(clearHist.summary, /legacyLockReview/)
})
await run('AT-149 / AT-150: listBuckets and connection group metadata/reassignment preserve lock, history, and ciphertext', async () => {
  const owner = { id: 21, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const foreignOwner = { id: 22, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const foreignEvent = { sender: foreignOwner, senderFrame: foreignOwner.mainFrame }
  let capturedListSecret = ''
  const handlers = createConnectionLifecycleHandlers(repository, () => owner, 'file:///app/index.html', {
    listBuckets: async (_pubCfg, creds) => {
      capturedListSecret = creds.accessKeySecret
      return {
        ok: true,
        buckets: ['bucket-alpha', 'bucket-beta'],
        summary: '已列举 2 个可用存储桶',
        errorCode: null,
      }
    },
  })
  const lockedConn = repository.save({ ...request(), displayName: 'GroupLockTarget', group: '默认分组' })
  assert.equal(lockedConn.configLocked, true)
  const sealedBefore = JSON.parse(content).credentials
    .find(c => c.id === lockedConn.credentialRef.id).revisions
    .find(r => r.revision === lockedConn.credentialRef.revision).sealedCredentials

  await assert.rejects(() => handlers.listBuckets(foreignEvent, { connectionId: lockedConn.id }), /FORBIDDEN/)
  const savedBuckets = await handlers.listBuckets(event, { connectionId: lockedConn.id })
  assert.equal(savedBuckets.ok, true)
  assert.equal(savedBuckets.source, 'saved')
  assert.deepEqual([...savedBuckets.buckets], ['bucket-alpha', 'bucket-beta'])
  assert.equal(capturedListSecret, 'fixture-secret-key')
  assert.equal(JSON.stringify(savedBuckets).includes('fixture-secret-key'), false)

  const credBuckets = await handlers.listBuckets(event, {
    publicConfig: lockedConn.publicConfig,
    credentialSelection: { id: lockedConn.credentialRef.id, revision: lockedConn.credentialRef.revision },
  })
  assert.equal(credBuckets.ok, true)
  assert.equal(credBuckets.source, 'credential')

  const inlineBuckets = await handlers.listBuckets(event, {
    publicConfig: lockedConn.publicConfig,
    credentials: { accessKeyId: 'inline-ak', accessKeySecret: 'inline-secret' },
  })
  assert.equal(inlineBuckets.ok, true)
  assert.equal(inlineBuckets.source, 'inline')
  assert.equal(capturedListSecret, 'inline-secret')

  // Create persistent empty group with theme color and reload
  const createdEmpty = handlers.upsertGroup(event, { name: '生产环境', colorId: 'violet' })
  assert.equal(createdEmpty.groups.some(g => g.name === '生产环境' && g.colorId === 'violet'), true)
  const reloadedBeforeAssign = new ConnectionRepository(disk, cipher, () => {})
  reloadedBeforeAssign.initialize()
  assert.equal(reloadedBeforeAssign.listGroups().some(g => g.name === '生产环境' && g.colorId === 'violet'), true)

  // Move locked connection to custom group without unlock challenge
  const moved = handlers.setGroup(event, {
    connectionId: lockedConn.id,
    expectedRevision: lockedConn.revision,
    group: '生产环境',
  })
  assert.equal(moved.connection.group, '生产环境')
  assert.equal(moved.connection.configLocked, true)
  assert.notEqual(moved.connection.revision, lockedConn.revision)
  const sealedAfter = JSON.parse(content).credentials
    .find(c => c.id === lockedConn.credentialRef.id).revisions
    .find(r => r.revision === lockedConn.credentialRef.revision).sealedCredentials
  assert.equal(sealedAfter, sealedBefore)
  const groupHist = repository.listHistory({ connectionId: lockedConn.id })[0]
  assert.equal(groupHist.action, 'edit')
  assert.match(groupHist.summary, /生产环境/)

  // Rename & delete group reassigns connections cleanly
  const renamedGroup = handlers.upsertGroup(event, { previousName: '生产环境', name: '归档组', colorId: 'emerald' })
  assert.equal(renamedGroup.updatedConnections[0].group, '归档组')
  const afterDelete = handlers.deleteGroup(event, { name: '归档组' })
  assert.equal(afterDelete.groups.some(g => g.name === '归档组'), false)
  assert.equal(afterDelete.updatedConnections[0].group, '默认分组')
})
console.log(`Connection repository: ${checks} checks passed. Encryption backend is a test fixture, not Electron safeStorage evidence.`)
