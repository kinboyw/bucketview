const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { Worker } = require('node:worker_threads')

const [temporary, root] = process.argv.slice(2)
const Database = createRequire(path.join(root, 'package.json'))('better-sqlite3')
const { createCopyExecutionSpec } = require(path.join(temporary, 'common/storage-workbench/copy-spec.js'))
const workerFile = path.join(temporary, 'main/storage-workbench/durable-copy-worker.js')
const workers = new Set()
const children = new Set()
const checks = []
const context = {
  node: {
    id: 'desktop', mode: 'local', platform: 'win32', ready: true, engineVersion: '1.74.1',
    capabilityRevision: 'cap-1', supportedBackends: ['s3', 'local'], localRoots: ['C:\\fixture']
  },
  connections: [
    { id: 'source', revision: 'rev-1', credentialRevision: 'cred-1', storageIdentity: 'endpoint-a', grants: [{ bucket: 'bucket-a', prefix: 'allowed/', read: true, write: false }] },
    { id: 'destination', revision: 'rev-2', credentialRevision: 'cred-2', storageIdentity: 'endpoint-b', grants: [{ bucket: 'bucket-b', prefix: 'target/', read: false, write: true }] }
  ]
}
const request = {
  operation: 'copy', nodeId: 'desktop', selection: { kind: 'directory' },
  source: { type: 's3', connectionId: 'source', connectionRevision: 'rev-1', bucket: 'bucket-a', prefix: 'allowed/' },
  destination: { type: 's3', connectionId: 'destination', connectionRevision: 'rev-2', bucket: 'bucket-b', prefix: 'target/' }
}

function connect(databasePath) {
  const worker = new Worker(workerFile, { workerData: { databasePath } })
  workers.add(worker)
  let sequence = 0
  const pending = new Map()
  let readyResolve
  let readyReject
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject })
  ready.catch(() => {})
  const exited = new Promise((resolve) => worker.once('exit', resolve))
  const timeout = setTimeout(() => { readyReject(new Error('START_TIMEOUT')); worker.terminate() }, 10000)
  const stop = () => {
    clearTimeout(timeout)
    readyReject(new Error('WORKER_UNAVAILABLE'))
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('WORKER_UNAVAILABLE')) }
    pending.clear()
  }
  worker.on('error', stop)
  worker.on('exit', () => { workers.delete(worker); stop() })
  worker.on('message', (message) => {
    if (message.type === 'ready') { clearTimeout(timeout); readyResolve(); return }
    if (message.type === 'unavailable') { clearTimeout(timeout); readyReject(new Error(message.error)); return }
    const entry = pending.get(message.id)
    if (!entry) return
    clearTimeout(entry.timer)
    pending.delete(message.id)
    if (message.success) entry.resolve(message.result)
    else entry.reject(new Error(message.error))
  })
  return {
    worker, ready, exited,
    async call(action, input) {
      await ready
      const id = ++sequence
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('REQUEST_TIMEOUT')); worker.terminate() }, 10000)
        pending.set(id, { resolve, reject, timer })
        worker.postMessage(input === undefined ? { id, action } : { id, action, input })
      })
    },
    async close() { await this.call('close'); await exited }
  }
}

function approval(approvalId, overrides = {}) {
  const input = {
    actorId: 'operator', approvalId, previewId: `preview-${approvalId}`, expiresAt: Date.now() + 60000,
    request, context, ...overrides
  }
  return { ...input, specDigest: createCopyExecutionSpec(input.request, input.context).digest }
}

function acceptance(record, requestId) {
  return { actorId: record.actorId, requestId, approvalId: record.approvalId, specDigest: record.specDigest }
}

async function run(name, action) {
  await action()
  checks.push({ name, status: 'passed' })
  console.log(`PASS ${name}`)
}

async function denied(promise, code) {
  await assert.rejects(promise, (error) => error.message === code)
}

function inspect(filename, action) {
  const database = new Database(filename)
  try { return action(database) } finally { database.close() }
}

async function main() {
  assert(process.versions.electron, 'Use the installed Electron runtime')
  const filename = path.join(temporary, 'runs.sqlite')
  let connection = connect(filename)
  await run('native SQLite loads in an Electron worker thread', async () => {
    await connection.ready
    assert.equal(process.versions.electron, '30.5.1')
    inspect(filename, (database) => {
      assert.equal(database.pragma('application_id', { simple: true }), 0x42565742)
      assert.equal(database.pragma('user_version', { simple: true }), 6)
      assert.equal(database.pragma('journal_mode', { simple: true }), 'wal')
    })
  })
  await run('relative and memory database paths are rejected', async () => {
    for (const candidate of ['runs.sqlite', ':memory:']) {
      const invalid = connect(candidate)
      await denied(invalid.ready, 'INVALID_REQUEST')
      await invalid.exited
    }
  })
  await run('missing data directory has no cwd fallback', async () => {
    const invalid = connect(path.join(temporary, 'missing', 'runs.sqlite'))
    await denied(invalid.ready, 'DATABASE_UNAVAILABLE')
    await invalid.exited
    assert.equal(fs.existsSync(path.join(temporary, 'missing')), false)
  })
  await run('foreign SQLite databases remain unchanged', async () => {
    const foreign = path.join(temporary, 'legacy.sqlite')
    inspect(foreign, (database) => database.exec("CREATE TABLE queue(job TEXT); INSERT INTO queue VALUES ('legacy')"))
    const before = createHash('sha256').update(fs.readFileSync(foreign)).digest('hex')
    const invalid = connect(foreign)
    await denied(invalid.ready, 'DATABASE_INCOMPATIBLE')
    await invalid.exited
    assert.equal(createHash('sha256').update(fs.readFileSync(foreign)).digest('hex'), before)
  })
  await run('future schema is rejected without downgrade', async () => {
    const future = path.join(temporary, 'future.sqlite')
    inspect(future, (database) => { database.pragma('application_id = 1112954690'); database.pragma('user_version = 99') })
    const invalid = connect(future)
    await denied(invalid.ready, 'DATABASE_INCOMPATIBLE')
    await invalid.exited
    inspect(future, (database) => assert.equal(database.pragma('user_version', { simple: true }), 99))
  })
  await run('a view-only foreign database is not treated as empty', async () => {
    const foreign = path.join(temporary, 'view-only.sqlite')
    inspect(foreign, (database) => database.exec('CREATE VIEW foreign_view AS SELECT 1 AS value'))
    const invalid = connect(foreign)
    await denied(invalid.ready, 'DATABASE_INCOMPATIBLE')
    await invalid.exited
    inspect(foreign, (database) => {
      assert.equal(database.pragma('application_id', { simple: true }), 0)
      assert.equal(database.prepare('SELECT value FROM foreign_view').get().value, 1)
    })
  })
  await run('non-database errors do not echo paths or contents', async () => {
    const invalidFile = path.join(temporary, 'private-file.sqlite')
    fs.writeFileSync(invalidFile, 'sentinel-private-data')
    const invalid = connect(invalidFile)
    await denied(invalid.ready, 'DATABASE_UNAVAILABLE')
    await invalid.exited
    assert.equal(fs.readFileSync(invalidFile, 'utf8'), 'sentinel-private-data')
  })
  const approved = approval('approval-main')
  await run('trusted approval storage does not enqueue a run', async () => {
    await connection.call('recordApproval', approved)
    inspect(filename, (database) => {
      assert.equal(database.prepare('SELECT count(*) AS count FROM job_runs').get().count, 0)
      assert.equal(database.prepare("SELECT count(*) AS count FROM audit_events WHERE action = 'approved'").get().count, 1)
    })
  })
  await run('approval registration is idempotent', async () => {
    await connection.call('recordApproval', approved)
    inspect(filename, (database) => assert.equal(database.prepare('SELECT count(*) AS count FROM approval_records').get().count, 1))
  })
  await run('approval ID cannot be rebound or extended', async () => {
    await denied(connection.call('recordApproval', { ...approved, expiresAt: approved.expiresAt + 1 }), 'APPROVAL_CONFLICT')
  })
  await run('request secrets and unsupported options are rejected', async () => {
    await denied(connection.call('recordApproval', { ...approval('bad-request'), request: { ...request, secret: 'sentinel-secret' } }), 'INVALID_SPEC')
    await denied(connection.call('recordApproval', { ...approval('bad-policy'), request: { ...request, ledger: 'full' } }), 'INVALID_SPEC')
  })
  await run('malformed context does not poison the database', async () => {
    await denied(connection.call('recordApproval', { ...approval('bad-context'), context: null }), 'INVALID_SPEC')
    assert.equal((await connection.call('listRuns', { actorId: 'operator' })).items.length, 0)
  })
  await run('approval digest must match the compiled specification', async () => {
    await denied(connection.call('recordApproval', { ...approval('bad-digest'), specDigest: '0'.repeat(64) }), 'APPROVAL_MISMATCH')
  })
  await run('expired approvals cannot be recorded', async () => {
    await denied(connection.call('recordApproval', approval('expired', { expiresAt: Date.now() - 1 })), 'APPROVAL_EXPIRED')
  })
  const submission = acceptance(approved, 'submission-main')
  let accepted
  await run('acceptance persists run stage intent audit and approval atomically', async () => {
    accepted = await connection.call('acceptCopy', submission)
    assert.equal(accepted.status, 'queued')
    assert.equal(accepted.submissionPhase, 'notSubmitted')
    assert.equal(accepted.origin, 'adHoc')
    assert.deepEqual(accepted.spec, createCopyExecutionSpec(request, context).spec)
    assert.notEqual(accepted.stageRequestId, accepted.requestId)
    inspect(filename, (database) => {
      for (const table of ['job_runs', 'run_stages', 'submission_intents']) assert.equal(database.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 1)
      assert.equal(database.prepare('SELECT consumed_run_id FROM approval_records WHERE approval_id = ?').get(approved.approvalId).consumed_run_id, accepted.runId)
      assert.equal(database.prepare("SELECT count(*) AS count FROM audit_events WHERE action = 'accepted'").get().count, 1)
      assert.deepEqual(database.pragma('foreign_key_check'), [])
    })
  })
  await run('repeated request returns the original run', async () => {
    assert.deepEqual(await connection.call('acceptCopy', submission), accepted)
  })
  await run('request reuse with a different digest is rejected', async () => {
    await denied(connection.call('acceptCopy', { ...submission, specDigest: '0'.repeat(64) }), 'REQUEST_CONFLICT')
  })
  await run('approval consumption prevents another request', async () => {
    await denied(connection.call('acceptCopy', { ...submission, requestId: 'different-request' }), 'APPROVAL_CONSUMED')
  })
  await run('approval and history lookups are actor-scoped', async () => {
    await denied(connection.call('acceptCopy', { ...submission, actorId: 'other' }), 'APPROVAL_UNAVAILABLE')
    assert.equal(await connection.call('getRun', { actorId: 'other', runId: accepted.runId }), null)
    assert.equal((await connection.call('listRuns', { actorId: 'other' })).items.length, 0)
  })
  await run('unknown approval does not create a run', async () => {
    await denied(connection.call('acceptCopy', { ...submission, requestId: 'unknown', approvalId: 'missing' }), 'APPROVAL_UNAVAILABLE')
  })
  await run('approval expiration is rechecked during acceptance', async () => {
    const expiring = approval('expiring')
    await connection.call('recordApproval', expiring)
    inspect(filename, (database) => database.prepare('UPDATE approval_records SET expires_at = 0 WHERE approval_id = ?').run(expiring.approvalId))
    await denied(connection.call('acceptCopy', acceptance(expiring, 'expired-request')), 'APPROVAL_EXPIRED')
  })
  await run('graceful worker restart preserves immutable run facts', async () => {
    await connection.close()
    connection = connect(filename)
    await connection.ready
    assert.deepEqual(await connection.call('getRun', { actorId: 'operator', runId: accepted.runId }), accepted)
    assert.deepEqual(await connection.call('acceptCopy', submission), accepted)
  })
  await run('forced worker restart preserves the not-submitted phase', async () => {
    await connection.worker.terminate()
    connection = connect(filename)
    await connection.ready
    assert.deepEqual(await connection.call('getRun', { actorId: 'operator', runId: accepted.runId }), accepted)
    inspect(filename, (database) => assert.equal(database.prepare('SELECT count(*) AS count FROM job_runs').get().count, 1))
  })
  await run('concurrent workers deduplicate the same request', async () => {
    const racing = approval('racing')
    await connection.call('recordApproval', racing)
    const second = connect(filename)
    await second.ready
    const results = await Promise.all([connection.call('acceptCopy', acceptance(racing, 'race-request')), second.call('acceptCopy', acceptance(racing, 'race-request'))])
    assert.equal(results[0].runId, results[1].runId)
    await second.close()
  })
  await run('keyset pages preserve equal-time ordering without duplicates', async () => {
    const ids = []
    for (let index = 0; index < 7; index++) {
      const record = approval(`page-${index}`, { actorId: 'pagination' })
      await connection.call('recordApproval', record)
      ids.push((await connection.call('acceptCopy', acceptance(record, `page-request-${index}`))).runId)
    }
    inspect(filename, (database) => database.prepare('UPDATE job_runs SET accepted_at = 1000 WHERE actor_id = ?').run('pagination'))
    const observed = []
    let cursor
    do {
      const page = await connection.call('listRuns', { actorId: 'pagination', limit: 2, ...(cursor ? { cursor } : {}) })
      assert(page.items.length <= 2)
      assert(page.items.every((item) => !('spec' in item)))
      observed.push(...page.items.map((item) => item.runId))
      cursor = page.nextCursor
    } while (cursor)
    assert.deepEqual(observed, ids.sort().reverse())
    assert.equal(new Set(observed).size, 7)
  })
  await run('keyset pagination uses the history index and bounded pages', async () => {
    inspect(filename, (database) => {
      const plan = database.prepare('EXPLAIN QUERY PLAN SELECT run_id, request_id, spec_digest, node_id, accepted_at FROM job_runs WHERE actor_id = ? AND (accepted_at, run_id) < (?, ?) ORDER BY accepted_at DESC, run_id DESC LIMIT ?').all('pagination', 1000, 'z', 3)
      assert(plan.some((entry) => entry.detail.includes('job_runs_history')))
      assert(plan.every((entry) => !entry.detail.includes('USE TEMP B-TREE')))
    })
    for (const limit of [0, 501, -1, '200', 1.5]) await denied(connection.call('listRuns', { actorId: 'operator', limit }), 'INVALID_REQUEST')
    await denied(connection.call('listRuns', { actorId: 'operator', cursor: { acceptedAt: -1, runId: 'x' } }), 'INVALID_REQUEST')
  })
  await run('raw SQL and unknown metadata have no worker entry', async () => {
    await denied(connection.call('sql', { query: 'DELETE FROM job_runs' }), 'INVALID_REQUEST')
    await denied(connection.call('acceptCopy', { ...submission, result: 'success' }), 'INVALID_REQUEST')
    await denied(connection.call('listRuns', { actorId: 'operator', limit: 1, secret: 'sentinel-secret' }), 'INVALID_REQUEST')
    assert.equal(await connection.call('getRun', { actorId: 'operator', runId: 'missing' }), null)
  })
  await run('transaction failure rolls back every acceptance side effect', async () => {
    const rollbackFile = path.join(temporary, 'rollback.sqlite')
    let failing = connect(rollbackFile)
    await failing.ready
    const record = approval('rollback')
    await failing.call('recordApproval', record)
    inspect(rollbackFile, (database) => database.exec("CREATE TRIGGER reject_accept BEFORE INSERT ON audit_events WHEN NEW.action = 'accepted' BEGIN SELECT RAISE(ABORT, 'sentinel-do-not-echo'); END"))
    await denied(failing.call('acceptCopy', acceptance(record, 'rollback-request')), 'DATABASE_UNAVAILABLE')
    await denied(failing.call('listRuns', { actorId: 'operator' }), 'DATABASE_UNAVAILABLE')
    await failing.close()
    inspect(rollbackFile, (database) => {
      for (const table of ['job_runs', 'run_stages', 'submission_intents']) assert.equal(database.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 0)
      assert.equal(database.prepare('SELECT consumed_run_id FROM approval_records').get().consumed_run_id, null)
      assert.equal(database.prepare("SELECT count(*) AS count FROM audit_events WHERE action = 'accepted'").get().count, 0)
      database.exec('DROP TRIGGER reject_accept')
    })
    failing = connect(rollbackFile)
    await failing.ready
    const recovered = await failing.call('acceptCopy', acceptance(record, 'rollback-request'))
    assert.equal(recovered.status, 'queued')
    await failing.close()
  })
  await run('committed acceptance survives termination before a normal reply', async () => {
    const record = approval('lost-reply')
    await connection.call('recordApproval', record)
    const crashFile = path.join(temporary, 'commit-without-reply.cjs')
    fs.writeFileSync(crashFile, `const {parentPort, workerData}=require('node:worker_threads'); const {DurableCopyStore}=require(workerData.store); const repository=new DurableCopyStore(workerData.databasePath); const result=repository.acceptCopy(workerData.submission); parentPort.postMessage({committed:result.runId}); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);`)
    const crasher = new Worker(crashFile, { workerData: { store: path.join(temporary, 'main/storage-workbench/durable-copy-store.js'), databasePath: filename, submission: acceptance(record, 'lost-response') } })
    workers.add(crasher)
    const [signal] = await once(crasher, 'message')
    await crasher.terminate()
    workers.delete(crasher)
    const recovered = await connection.call('acceptCopy', acceptance(record, 'lost-response'))
    assert.equal(recovered.runId, signal.committed)
    inspect(filename, (database) => assert.equal(database.prepare('SELECT count(*) AS count FROM job_runs WHERE request_id = ?').get('lost-response').count, 1))
  })
  await run('upload and download specifications retain their explicit local node', async () => {
    for (const direction of ['upload', 'download']) {
      const local = { type: 'local', nodeId: 'desktop', path: 'C:\\fixture' }
      const selected = direction === 'upload' ? { ...request, source: local } : { ...request, destination: local }
      const record = approval(direction, { request: selected })
      await connection.call('recordApproval', record)
      const result = await connection.call('acceptCopy', acceptance(record, direction))
      assert.equal((direction === 'upload' ? result.spec.source : result.spec.destination).nodeId, 'desktop')
    }
  })
  await run('accepted records survive termination of an entire Electron process', async () => {
    const record = approval('process-crash')
    await connection.call('recordApproval', record)
    const childFile = path.join(temporary, 'process-crash.cjs')
    fs.writeFileSync(childFile, `const {Worker}=require('node:worker_threads'); const options=JSON.parse(process.argv[2]); const worker=new Worker(options.workerFile,{workerData:{databasePath:options.databasePath}}); worker.on('message',message=>{ if(message.type==='ready') worker.postMessage({id:1,action:'acceptCopy',input:options.submission}); else if(message.type==='result'&&message.success) { process.stdout.write(JSON.stringify({runId:message.result.runId})+'\\n'); } else { process.exitCode=1; worker.terminate(); } }); worker.on('error',()=>{process.exitCode=1});`)
    const child = spawn(process.execPath, [childFile, JSON.stringify({ workerFile, databasePath: filename, submission: acceptance(record, 'process-request') })], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
    children.add(child)
    const exited = once(child, 'exit')
    const committed = await new Promise((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => { child.kill(); reject(new Error('PROCESS_TIMEOUT')) }, 10000)
      child.once('error', () => { clearTimeout(timeout); reject(new Error('PROCESS_UNAVAILABLE')) })
      child.once('exit', () => { clearTimeout(timeout); reject(new Error('PROCESS_EXIT_BEFORE_COMMIT')) })
      child.stdout.on('data', (chunk) => {
        output += chunk.toString('utf8')
        if (output.includes('\n')) { clearTimeout(timeout); resolve(JSON.parse(output.split('\n')[0])) }
      })
    })
    child.kill()
    await exited
    children.delete(child)
    const reopened = connect(filename)
    await reopened.ready
    const recovered = await reopened.call('acceptCopy', acceptance(record, 'process-request'))
    assert.equal(recovered.runId, committed.runId)
    assert.equal(recovered.submissionPhase, 'notSubmitted')
    await reopened.close()
  })
  await run('ordinary history and stored specifications contain no credential payloads', async () => {
    const trusted = structuredClone(context)
    trusted.connections[0].accidentalSecret = 'sentinel-context-secret'
    const record = approval('public-only', { context: trusted })
    await connection.call('recordApproval', record)
    await connection.call('acceptCopy', acceptance(record, 'public-only'))
    inspect(filename, (database) => {
      const snapshot = JSON.stringify({
        specs: database.prepare('SELECT * FROM execution_specs').all(),
        approvals: database.prepare('SELECT * FROM approval_records').all(),
        audit: database.prepare('SELECT * FROM audit_events').all(),
        runs: database.prepare('SELECT * FROM job_runs').all()
      })
      assert.equal(/sentinel|secret_access_key|access_key_id|accidentalSecret/.test(snapshot), false)
    })
  })
  await run('stored specification digest corruption blocks acceptance', async () => {
    const corruptFile = path.join(temporary, 'corrupt.sqlite')
    const corrupt = connect(corruptFile)
    await corrupt.ready
    const record = approval('corrupt')
    await corrupt.call('recordApproval', record)
    inspect(corruptFile, (database) => database.prepare('UPDATE execution_specs SET spec_json = ?').run('{}'))
    await denied(corrupt.call('acceptCopy', acceptance(record, 'corrupt-request')), 'DATABASE_UNAVAILABLE')
    inspect(corruptFile, (database) => assert.equal(database.prepare('SELECT count(*) AS count FROM job_runs').get().count, 0))
    await corrupt.close()
  })
  const lifecycleApproval = approval('lifecycle')
  const lifecycle = acceptance(lifecycleApproval, 'lifecycle-request')
  let lifecycleRun
  await run('claimed run moves through the executor state machine', async () => {
    await connection.call('recordApproval', lifecycleApproval)
    lifecycleRun = await connection.call('acceptCopy', lifecycle)
    assert.equal(lifecycleRun.status, 'queued')
    assert.equal(lifecycleRun.submissionPhase, 'notSubmitted')
    assert.equal(lifecycleRun.submittedAt, null)
    assert.equal(lifecycleRun.stats, null)
  })
  await run('only one worker can claim the same queued run', async () => {
    const claims = await Promise.allSettled([
      connection.call('claimQueued', { actorId: 'operator', runId: lifecycleRun.runId }),
      connection.call('claimQueued', { actorId: 'operator', runId: lifecycleRun.runId }),
    ])
    assert.equal(claims.filter((item) => item.status === 'fulfilled').length, 1)
    assert.equal(claims.filter((item) => item.status === 'rejected').length, 1)
  })
  await run('submitted and running transitions persist engine evidence', async () => {
    const submitted = await connection.call('markSubmitted', { actorId: 'operator', runId: lifecycleRun.runId, engineJobId: 'job-1' })
    assert.equal(submitted.status, 'submitting')
    assert.equal(submitted.engineJobId, 'job-1')
    assert.equal(submitted.submissionPhase, 'notSubmitted')
    const running = await connection.call('markRunning', { actorId: 'operator', runId: lifecycleRun.runId })
    assert.equal(running.status, 'running')
    assert.ok(running.startedAt)
  })
  await run('progress is typed and exposed on the run detail', async () => {
    const stats = { bytes: 4096, transfers: 2, checks: 0, errors: 0, speed: 1024, eta: 12, elapsed: 4 }
    const progress = await connection.call('markProgress', { actorId: 'operator', runId: lifecycleRun.runId, stats })
    assert.deepEqual(progress.stats, stats)
    assert.equal(progress.status, 'running')
    await denied(connection.call('markProgress', { actorId: 'operator', runId: lifecycleRun.runId,
      stats: { ...stats, speed: Number.NaN } }), 'INVALID_REQUEST')
    await denied(connection.call('markProgress', { actorId: 'operator', runId: lifecycleRun.runId,
      stats: { ...stats, eta: -1 } }), 'INVALID_REQUEST')
  })
  await run('finished terminal state is persisted and cannot be reopened', async () => {
    const finished = await connection.call('markFinished', { actorId: 'operator', runId: lifecycleRun.runId,
      status: 'succeeded', errorCode: null })
    assert.equal(finished.status, 'succeeded')
    assert.ok(finished.finishedAt)
    await denied(connection.call('markRunning', { actorId: 'operator', runId: lifecycleRun.runId }), 'APPROVAL_CONFLICT')
    await denied(connection.call('markFinished', { actorId: 'operator', runId: lifecycleRun.runId,
      status: 'failed', errorCode: 'X' }), 'APPROVAL_CONFLICT')
    inspect(filename, (database) => {
      const actions = database.prepare('SELECT action FROM audit_events WHERE run_id = ? ORDER BY sequence').all(lifecycleRun.runId).map((row) => row.action)
      assert.deepEqual(actions, ['accepted', 'claimed', 'submitted', 'running', 'progress', 'succeeded'])
      assert.deepEqual(database.pragma('foreign_key_check'), [])
    })
  })
  await run('interrupted runs are recovered as unknown instead of retried', async () => {
    const interruptedApproval = approval('interrupted')
    const interrupted = acceptance(interruptedApproval, 'interrupted-request')
    await connection.call('recordApproval', interruptedApproval)
    const run = await connection.call('acceptCopy', interrupted)
    await connection.call('claimQueued', { actorId: 'operator', runId: run.runId })
    const recovered = await connection.call('recoverInterrupted', { actorId: 'operator' })
    const target = recovered.find((item) => item.runId === run.runId)
    assert.ok(target)
    assert.equal(target.status, 'unknown')
    assert.equal(target.errorCode, 'INSTANCE_LOST')
    assert.ok(target.finishedAt)
    await denied(connection.call('markFinished', { actorId: 'operator', runId: run.runId, status: 'succeeded', errorCode: null }),
      'APPROVAL_CONFLICT')
  })
  await run('lifecycle mutations are actor scoped', async () => {
    const scopedApproval = approval('scoped')
    const foreign = acceptance(scopedApproval, 'scoped-request')
    await connection.call('recordApproval', scopedApproval)
    const run = await connection.call('acceptCopy', foreign)
    await denied(connection.call('claimQueued', { actorId: 'other', runId: run.runId }), 'APPROVAL_UNAVAILABLE')
    await denied(connection.call('markUnknown', { actorId: 'other', runId: run.runId, errorCode: null }), 'APPROVAL_UNAVAILABLE')
  })
  await run('requestCancel transitions through cancelling to cancelled with audit trail', async () => {
    const cancelApproval = approval('cancel-lifecycle')
    await connection.call('recordApproval', cancelApproval)
    const run = await connection.call('acceptCopy', acceptance(cancelApproval, 'cancel-request'))
    await connection.call('claimQueued', { actorId: 'operator', runId: run.runId })
    await connection.call('markSubmitted', { actorId: 'operator', runId: run.runId, engineJobId: 'job-cancel' })
    await connection.call('markRunning', { actorId: 'operator', runId: run.runId })
    const cancelling = await connection.call('requestCancel', { actorId: 'operator', runId: run.runId })
    assert.equal(cancelling.status, 'cancelling')
    const cancelled = await connection.call('markCancelled', { actorId: 'operator', runId: run.runId })
    assert.equal(cancelled.status, 'cancelled')
    assert.ok(cancelled.finishedAt)
    inspect(filename, (database) => {
      const actions = database.prepare('SELECT action FROM audit_events WHERE run_id = ? ORDER BY sequence').all(run.runId).map((row) => row.action)
      assert.deepEqual(actions, ['accepted', 'claimed', 'submitted', 'running', 'cancelling', 'cancelled'])
      assert.deepEqual(database.pragma('foreign_key_check'), [])
    })
  })
  await run('task definitions and policy presets persist safely and attribute saved runs', async () => {
    const taskInput = {
      actorId: 'operator',
      name: '每日同步任务',
      operation: 'sync',
      nodeId: 'desktop',
      source: { type: 's3', connectionId: 'source', bucket: 'bucket-a', prefix: 'allowed/' },
      destination: { type: 's3', connectionId: 'destination', bucket: 'bucket-b', prefix: 'target/' },
      selection: { kind: 'directory' },
      verification: 'checksum',
      options: { transfers: 8, bwlimitKbps: 2048, conflictPolicy: 'updateNewer' },
    }
    await denied(connection.call('saveTask', { ...taskInput, accessKeySecret: 'leak' }), 'INVALID_REQUEST')
    await denied(connection.call('saveTask', { ...taskInput, source: { ...taskInput.source, localGrantId: 'g-1' } }), 'INVALID_REQUEST')
    await denied(connection.call('saveTask', { ...taskInput, source: { type: 'local', nodeId: 'desktop', path: 'C:\\a' }, destination: { type: 'local', nodeId: 'desktop', path: 'C:\\b' } }), 'INVALID_REQUEST')
    const savedTask = await connection.call('saveTask', taskInput)
    assert.equal(savedTask.revision, 1)
    assert.equal(savedTask.name, '每日同步任务')
    const updatedTask = await connection.call('saveTask', { ...taskInput, taskId: savedTask.taskId, name: '每日同步任务-v2' })
    assert.equal(updatedTask.revision, 2)
    assert.equal(updatedTask.taskId, savedTask.taskId)
    const listedTasks = await connection.call('listTasks', { actorId: 'operator' })
    assert.equal(listedTasks.length, 1)
    assert.equal(listedTasks[0].revision, 2)

    const savedPreset = await connection.call('savePreset', {
      actorId: 'operator',
      name: '稳健限速策略',
      verification: 'checksum',
      options: { transfers: 2, bwlimitKbps: 1024, conflictPolicy: 'skipExisting' },
    })
    assert.equal(savedPreset.name, '稳健限速策略')
    const presets = await connection.call('listPresets', { actorId: 'operator' })
    assert.equal(presets.length, 1)

    const savedApproval = approval('saved-def-run', {
      origin: 'savedDefinition',
      definitionId: updatedTask.taskId,
      definitionRevision: updatedTask.revision,
    })
    await connection.call('recordApproval', savedApproval)
    const attributedRun = await connection.call('acceptCopy', acceptance(savedApproval, 'saved-def-request'))
    assert.equal(attributedRun.origin, 'savedDefinition')
    assert.equal(attributedRun.definitionId, updatedTask.taskId)
    assert.equal(attributedRun.definitionRevision, 2)

    assert.deepEqual(await connection.call('deleteTask', { actorId: 'operator', taskId: updatedTask.taskId }), { deleted: true })
    assert.deepEqual(await connection.call('deletePreset', { actorId: 'operator', presetId: savedPreset.presetId }), { deleted: true })
  })
  await run('schema v3 databases migrate cleanly to v6 with task tables, run origin, parent_run_id, and ledger tables', async () => {
    const v3File = path.join(temporary, 'v3-migrate.sqlite')
    inspect(v3File, (database) => {
      database.exec(`
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        CREATE TABLE execution_specs (digest TEXT PRIMARY KEY, spec_json TEXT NOT NULL);
        CREATE TABLE approval_records (
          approval_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, preview_id TEXT NOT NULL,
          spec_digest TEXT NOT NULL REFERENCES execution_specs(digest),
          expires_at INTEGER NOT NULL, consumed_run_id TEXT REFERENCES job_runs(run_id)
        );
        CREATE TABLE job_runs (
          run_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
          spec_digest TEXT NOT NULL REFERENCES execution_specs(digest),
          approval_id TEXT NOT NULL UNIQUE REFERENCES approval_records(approval_id),
          node_id TEXT NOT NULL, status TEXT NOT NULL,
          accepted_at INTEGER NOT NULL, submitted_at INTEGER, started_at INTEGER, finished_at INTEGER,
          engine_job_id TEXT, error_code TEXT, stats_json TEXT,
          UNIQUE(actor_id, request_id)
        );
        CREATE TABLE run_stages (stage_id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE, request_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL);
        CREATE TABLE submission_intents (stage_id TEXT PRIMARY KEY, phase TEXT NOT NULL);
        CREATE TABLE audit_events (event_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, run_id TEXT, sequence INTEGER, action TEXT NOT NULL, approval_id TEXT NOT NULL, created_at INTEGER NOT NULL);
        INSERT INTO schema_migrations VALUES (3, 1000);
      `)
      const legacySpec = createCopyExecutionSpec({
        ...request,
        selection: { kind: 'file', sourceName: '1C44_3181.mp4', destinationName: '1C44_3181.mp4' },
      }, context)
      database.prepare('INSERT INTO execution_specs VALUES (?, ?)').run(legacySpec.digest, JSON.stringify(legacySpec.spec))
      database.prepare('INSERT INTO approval_records VALUES (?, ?, ?, ?, ?, NULL)').run('app-legacy', 'operator', 'prev-legacy', legacySpec.digest, 9999999999999)
      database.prepare('INSERT INTO job_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)')
        .run('run-legacy-1', 'operator', 'req-legacy-1', legacySpec.digest, 'app-legacy', 'desktop', 'succeeded', 2000)
      database.pragma('application_id = 1112954690')
      database.pragma('user_version = 3')
    })
    const migrated = connect(v3File)
    await migrated.ready
    inspect(v3File, (database) => {
      assert.equal(database.pragma('user_version', { simple: true }), 6)
      const cols = database.prepare("PRAGMA table_info('job_runs')").all().map((c) => c.name)
      assert.ok(cols.includes('origin') && cols.includes('definition_id') && cols.includes('definition_revision') && cols.includes('parent_run_id'))
      assert.ok(cols.includes('ledger_total_count') && cols.includes('ledger_truncated'))
    })
    const page = await migrated.call('listRuns', { actorId: 'operator', limit: 10 })
    assert.equal(page.items.length, 1)
    assert.equal(page.items[0].selectionKind, 'file')
    assert.equal(page.items[0].primaryItemName, '1C44_3181.mp4')
    assert.equal(page.items[0].selectedItemCount, 1)
    assert.equal(page.items[0].sourceEndpoint.bucket, 'bucket-a')
    assert.equal(page.items[0].destinationEndpoint.bucket, 'bucket-b')
    assert.equal(page.items[0].ledgerTotalCount, null)
    const legacyLedger = await migrated.call('listLedger', { actorId: 'operator', runId: 'run-legacy-1' })
    assert.equal(legacyLedger.storedCount, 0)
    assert.equal(legacyLedger.ledgerTotalCount, null)
    await migrated.close()
  })
  await run('per-file ledger enforces 5000-row cap with failed-first eviction and unconfirmed crash recovery', async () => {
    const ledgerFile = path.join(temporary, 'ledger-v6.sqlite')
    const lconn = connect(ledgerFile)
    await lconn.ready

    const seeds = Array.from({ length: 5000 }, (_, idx) => ({
      relPath: `batch/item-${String(idx).padStart(4, '0')}.txt`,
      size: 128,
      plannedAction: idx === 0 ? 'skip' : idx === 1 ? 'update' : 'add',
    }))
    const app1 = approval('ledger-cap')
    await lconn.call('recordApproval', app1)
    const run1 = await lconn.call('acceptCopy', {
      ...acceptance(app1, 'ledger-cap-req'),
      seedItems: seeds,
      ledgerTotalCount: 5000,
      ledgerTruncated: false,
    })
    assert.equal(run1.ledgerTotalCount, 5000)
    assert.equal(run1.ledgerTruncated, false)

    // Overflow beyond 5000 with 1 succeeded item (dropped) and 2 failed items (evicting non-failed rows!)
    const upRes = await lconn.call('upsertLedgerItems', {
      actorId: 'operator',
      runId: run1.runId,
      totalObservedCount: 5003,
      items: [
        { relPath: 'batch/extra-ok.txt', size: 64, outcome: 'succeeded', bytesTransferred: 64 },
        { relPath: 'batch/extra-fail-1.txt', size: 256, outcome: 'failed', bytesTransferred: 0, errorCode: 'ACCESS_DENIED', errorMessage: '存储访问权限不足' },
        { relPath: 'batch/extra-fail-2.txt', size: 512, outcome: 'failed', bytesTransferred: 0, errorCode: 'NETWORK_INTERRUPTED', errorMessage: '网络连接中断' },
      ],
    })
    assert.equal(upRes.truncated, true)
    const failedPage = await lconn.call('listLedger', { actorId: 'operator', runId: run1.runId, filter: 'failed' })
    assert.equal(failedPage.storedCount, 5000)
    assert.equal(failedPage.ledgerTruncated, true)
    assert.equal(failedPage.counts.failed, 2)
    assert.deepEqual(failedPage.items.map((i) => i.relPath), ['batch/extra-fail-1.txt', 'batch/extra-fail-2.txt'])

    // Interrupted crash recovery turns unresolved pending/running items into unconfirmed (never succeeded!)
    await lconn.call('claimQueued', { actorId: 'operator', runId: run1.runId })
    await lconn.call('markSubmitted', { actorId: 'operator', runId: run1.runId, engineJobId: 'job-crash-1' })
    await lconn.call('markRunning', { actorId: 'operator', runId: run1.runId })
    await lconn.call('recoverInterrupted', { actorId: 'operator' })
    const afterCrash = await lconn.call('listLedger', { actorId: 'operator', runId: run1.runId, query: 'item-0005' })
    assert.equal(afterCrash.items.length, 1)
    assert.equal(afterCrash.items[0].outcome, 'unconfirmed')

    // Unknown run cannot be deleted via deleteRun or clearFinishedRuns
    await denied(lconn.call('deleteRun', { actorId: 'operator', runId: run1.runId }), 'RUN_NOT_TERMINAL')

    // Create parent terminal run + child resume run + active queued run; delete parent safely
    const parentApp = approval('del-parent')
    await lconn.call('recordApproval', parentApp)
    const parentRun = await lconn.call('acceptCopy', {
      ...acceptance(parentApp, 'del-parent-req'),
      seedItems: [{ relPath: 'p.bin', size: 10, plannedAction: 'add' }],
    })
    await lconn.call('claimQueued', { actorId: 'operator', runId: parentRun.runId })
    await lconn.call('markFinished', { actorId: 'operator', runId: parentRun.runId, status: 'partial', errorCode: 'ENGINE_FAILED' })

    const childApp = approval('del-child', { parentRunId: parentRun.runId })
    await lconn.call('recordApproval', childApp)
    const childRun = await lconn.call('acceptCopy', acceptance(childApp, 'del-child-req'))
    // Active queued childRun cannot be deleted
    await denied(lconn.call('deleteRun', { actorId: 'operator', runId: childRun.runId }), 'RUN_NOT_TERMINAL')

    // Deleting terminal parentRun clears parent_run_id on childRun atomically with zero FK violation
    const delParent = await lconn.call('deleteRun', { actorId: 'operator', runId: parentRun.runId })
    assert.deepEqual(delParent, { deleted: true })
    const childReloaded = await lconn.call('getRun', { actorId: 'operator', runId: childRun.runId })
    assert.equal(childReloaded.parentRunId, null)

    // Finish childRun, add another terminal run, and verify clearFinishedRuns preserves unknown run1
    await lconn.call('claimQueued', { actorId: 'operator', runId: childRun.runId })
    await lconn.call('finalizeLedger', { actorId: 'operator', runId: childRun.runId, runOutcome: 'succeeded' })
    await lconn.call('markFinished', { actorId: 'operator', runId: childRun.runId, status: 'succeeded', errorCode: null })
    const cleared = await lconn.call('clearFinishedRuns', { actorId: 'operator' })
    assert.deepEqual(cleared, { deletedCount: 1 })
    const remaining = await lconn.call('listRuns', { actorId: 'operator' })
    assert.deepEqual(remaining.items.map((r) => r.runId), [run1.runId])
    inspect(ledgerFile, (database) => assert.deepEqual(database.pragma('foreign_key_check'), []))
    await lconn.close()
  })
  await connection.close()
  const sqliteVersion = inspect(filename, (database) => database.prepare('SELECT sqlite_version() AS version').get().version)
  console.log(`Durable copy store: ${checks.length} passed. No production approval service, IPC, executor, GUI or live S3 transfer is claimed.`)
  console.log('DURABLE_COPY_REPORT=' + JSON.stringify({ passed: checks.length, checks, platform: process.platform, electronVersion: process.versions.electron, nodeVersion: process.version, modulesVersion: process.versions.modules, sqliteVersion }))
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(async () => {
  for (const child of children) child.kill()
  await Promise.all([...workers].map((worker) => worker.terminate()))
})
