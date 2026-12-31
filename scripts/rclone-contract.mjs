import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const repositoryRoot = fileURLToPath(new URL('../', import.meta.url))
const expectedVersion = '1.74.1'
const children = new Set()
const servers = new Set()
const secrets = []
const cancellation = new AbortController()
const results = []
const options = { binary: undefined, output: undefined }

for (let index = 2; index < process.argv.length; index += 2) {
  const argument = process.argv[index]
  assert(['--binary', '--output'].includes(argument), 'Use --binary PATH or --output DIRECTORY')
  assert(process.argv[index + 1], `Missing value for ${argument}`)
  options[argument.slice(2)] = path.resolve(process.argv[index + 1])
}

process.once('SIGINT', () => cancellation.abort(new Error('Interrupted')))
process.once('SIGTERM', () => cancellation.abort(new Error('Interrupted')))

function redact(value) {
  let text = String(value)
  for (const secret of secrets) text = text.split(secret).join('[REDACTED]')
  return text.slice(0, 8000)
}

function cleanEnvironment(extra = {}) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('RCLONE_'))
  )
  return { ...environment, ...extra }
}

function token() {
  const value = randomBytes(24).toString('hex')
  secrets.push(value)
  return value
}

async function pause(milliseconds) {
  await new Promise((resolve) => setTimeout(resolve, milliseconds))
  cancellation.signal.throwIfAborted()
}

async function check(id, acceptance, evidence, action) {
  cancellation.signal.throwIfAborted()
  const started = performance.now()
  try {
    const details = await action()
    results.push({ id, acceptance, evidence, status: 'passed', durationMs: Math.round(performance.now() - started), details })
    console.log(`PASS ${id}`)
  } catch (error) {
    results.push({ id, acceptance, evidence, status: 'failed', durationMs: Math.round(performance.now() - started), error: redact(error.message) })
    console.log(`FAIL ${id}: ${redact(error.message)}`)
  }
}

async function startProcess(binary, argumentsList, environment) {
  const child = spawn(binary, argumentsList, {
    env: cleanEnvironment(environment), windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe']
  })
  children.add(child)
  let output = ''
  let launchError
  child.on('error', (error) => { launchError = error })
  const collect = (data) => { output = (output + data.toString()).slice(-65536) }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const match = output.match(/http:\/\/127\.0\.0\.1:\d+\//)
    if (match) return { child, endpoint: match[0] }
    if (launchError) throw launchError
    if (child.exitCode !== null) throw new Error(`Fixture process stopped: ${redact(output)}`)
    await pause(50)
  }
  throw new Error(`Fixture startup timed out: ${redact(output)}`)
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const stopped = once(child, 'exit').catch(() => undefined)
  child.kill()
  await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 3000))])
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 3000))])
  }
}

async function listen(server) {
  servers.add(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}/`
}

async function call(node, method, payload = {}, authenticated = true) {
  const response = await fetch(new URL(method, node.endpoint), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authenticated ? { Authorization: `Basic ${Buffer.from(`${node.user}:${node.password}`).toString('base64')}` } : {})
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(15000)])
  })
  const text = await response.text()
  let data
  try { data = JSON.parse(text) } catch { data = { error: 'Non-JSON response' } }
  return { status: response.status, data }
}

async function successful(node, method, payload = {}) {
  const response = await call(node, method, payload)
  assert.equal(response.status, 200, `${method}: ${redact(response.data.error || `HTTP ${response.status}`)}`)
  return response.data
}

async function finished(node, jobid, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const status = await successful(node, 'job/status', { jobid })
    if (status.finished) return status
    await pause(50)
  }
  throw new Error('Async job did not finish within fixture deadline')
}

async function submit(node, method, payload, group) {
  return successful(node, method, { ...payload, _group: group, _async: true })
}

async function copy(node, source, destination, group, extra = {}) {
  const accepted = await submit(node, 'sync/copy', { srcFs: source, dstFs: destination, ...extra }, group)
  assert.equal(typeof accepted.jobid, 'number')
  const result = await finished(node, accepted.jobid)
  assert.equal(result.success, true, redact(result.error || 'Copy did not succeed'))
  return { jobid: accepted.jobid, result }
}

function local(directory) {
  return { type: 'local', _root: directory }
}

async function manifest(directory) {
  const entries = []
  async function visit(current, prefix) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) await visit(fullPath, relative)
      else {
        assert(entry.isFile(), 'Fixture contains an unexpected non-regular file')
        const bytes = await readFile(fullPath)
        entries.push({ path: relative, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
      }
    }
  }
  await visit(directory, '')
  return entries.sort((left, right) => left.path.localeCompare(right.path, 'en'))
}

function slowSource() {
  const bytes = Buffer.alloc(4 * 1024 * 1024, 37)
  return createServer((request, response) => {
    if (request.url !== '/large.bin') { response.writeHead(404).end(); return }
    const offset = Number(request.headers.range?.match(/^bytes=(\d+)-/)?.[1] || 0)
    response.writeHead(offset ? 206 : 200, {
      'Content-Length': bytes.length - offset, 'Content-Type': 'application/octet-stream',
      'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT', 'Accept-Ranges': 'bytes',
      ...(offset ? { 'Content-Range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}` } : {})
    })
    if (request.method === 'HEAD') { response.end(); return }
    let cursor = offset
    const timer = setInterval(() => {
      if (cursor >= bytes.length) { clearInterval(timer); response.end(); return }
      const end = Math.min(cursor + 65536, bytes.length)
      response.write(bytes.subarray(cursor, end))
      cursor = end
    }, 30)
    response.once('close', () => clearInterval(timer))
  })
}

function interruptingProxy(endpoint) {
  const observed = { interrupted: false, rangeRequests: 0 }
  const server = createServer((request, response) => {
    if (request.headers.range && !request.headers.range.startsWith('bytes=0-')) observed.rangeRequests += 1
    const upstream = httpRequest(new URL(request.url, endpoint), {
      method: request.method, headers: request.headers
    }, (incoming) => {
      response.writeHead(incoming.statusCode, incoming.headers)
      const interrupt = !observed.interrupted && request.method === 'GET' &&
        new URL(request.url, 'http://fixture.invalid').pathname.endsWith('/nested/payload.bin') && incoming.statusCode === 200
      let delivered = 0
      incoming.on('data', (chunk) => {
        delivered += chunk.length
        if (interrupt && delivered >= 131072) {
          observed.interrupted = true
          incoming.destroy()
          response.destroy()
          return
        }
        if (!response.write(chunk)) { incoming.pause(); response.once('drain', () => incoming.resume()) }
      })
      incoming.on('end', () => response.end())
      incoming.on('error', () => response.destroy())
    })
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end() })
    response.once('close', () => upstream.destroy())
    request.pipe(upstream)
  })
  return { server, observed }
}

async function main() {
  const output = options.output || await mkdtemp(path.join(os.tmpdir(), 'bucketview-rclone-contract-'))
  await mkdir(output, { recursive: true })
  const scratch = await mkdtemp(path.join(output, 'fixture-'))
  const configFile = path.join(scratch, 'empty.conf')
  await writeFile(configFile, '', { mode: 0o600 })
  const bundled = path.join(repositoryRoot, 'bin', `rclone-${process.platform}-${process.arch}${process.platform === 'win32' ? '.exe' : ''}`)
  let binary = options.binary
  if (!binary) {
    try { await readFile(bundled); binary = bundled } catch { binary = 'rclone' }
  }
  const common = ['--config', configFile, '--cache-dir', path.join(scratch, 'cache'), '--log-level', 'INFO']
  let version = 'unknown'
  let commit = 'unknown'
  try {
    commit = (await execute('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, windowsHide: true })).stdout.trim()
  } catch {}
  const report = {
    schemaVersion: 1, specVersion: '0.2', startedAt: new Date().toISOString(), codeCommit: commit,
    harnessSha256: createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex'),
    applicationVersion: JSON.parse(await readFile(path.join(repositoryRoot, 'package.json'), 'utf8')).version,
    environment: { platform: process.platform, release: os.release(), arch: process.arch, node: process.version, cpu: os.cpus()[0]?.model, memoryBytes: os.totalmem() },
    scope: 'Disposable loopback engine contracts only. No production connections or application task service.',
    results, releaseGatesPassed: false
  }
  try {
    report.workingTreeDirty = Boolean((await execute('git', ['status', '--porcelain'], { cwd: repositoryRoot, windowsHide: true })).stdout.trim())
  } catch { report.workingTreeDirty = 'unknown' }
  try {
    const engine = await execute(binary, ['version'], { windowsHide: true, env: cleanEnvironment(), timeout: 15000 })
    version = engine.stdout.match(/^rclone v([^\s]+)/)?.[1] || 'unknown'
    report.engineVersion = version
    try { report.engineSha256 = createHash('sha256').update(await readFile(binary)).digest('hex') } catch {}
    assert.equal(version, expectedVersion, 'This contract suite requires rclone v1.74.1')
    async function startRc(expiration = '30s') {
      const user = 'contract'
      const password = token()
      const started = await startProcess(binary, [...common, 'rcd', '--rc-addr', '127.0.0.1:0', '--rc-job-expire-duration', expiration, '--rc-job-expire-interval', '1s'], {
        RCLONE_RC_USER: user, RCLONE_RC_PASS: password
      })
      return { ...started, user, password }
    }
    const node = await startRc()
    const source = path.join(scratch, 'source')
    const destination = path.join(scratch, 'destination')
    await mkdir(path.join(source, 'nested'), { recursive: true })
    await mkdir(destination)
    await writeFile(path.join(source, '中文 space.txt'), 'fixture content\n')
    await writeFile(path.join(source, 'empty.txt'), '')
    await writeFile(path.join(source, 'nested', 'payload.bin'), Buffer.alloc(1024 * 1024, 71))
    const expected = await manifest(source)

    await check('RC-VERSION', ['AT-006', 'AT-055'], 'L', async () => {
      const data = await successful(node, 'core/version')
      assert.equal(data.version, `v${expectedVersion}`)
      return { version: data.version, os: data.os, arch: data.arch }
    })
    await check('RC-AUTH', ['AT-009'], 'L', async () => {
      assert.equal((await call(node, 'operations/list', { fs: local(source) }, false)).status, 401)
      return { unauthenticatedStatus: 401 }
    })
    await check('BACKEND-INVENTORY', ['AT-032'], 'S/L', async () => {
      const data = await successful(node, 'config/providers')
      const names = data.providers.map((provider) => provider.Name)
      for (const required of ['s3', 'smb', 'local']) assert(names.includes(required), `Missing ${required}`)
      assert(!names.includes('nfs'), 'Review NFS access design: backend inventory changed')
      return { required: ['s3', 'smb', 'local'], nativeNfsPresent: false, note: 'Inventory does not prove real backend behavior.' }
    })
    await check('INLINE-LOCAL-COPY', ['AT-007', 'AT-018'], 'L', async () => {
      const accepted = await copy(node, local(source), local(destination), 'local-copy')
      assert.deepEqual(await manifest(destination), expected)
      return { jobid: accepted.jobid, files: expected, inlineConfiguration: true }
    })
    await check('DRY-RUN-NO-WRITES', ['AT-013'], 'L', async () => {
      const dry = path.join(scratch, 'dry')
      await mkdir(dry)
      const accepted = await copy(node, local(source), local(dry), 'dry-run', { _config: { DryRun: true } })
      assert.deepEqual(await manifest(dry), [])
      assert.deepEqual(await manifest(source), expected)
      return { jobid: accepted.jobid, jobOutputKeys: Object.keys(accepted.result.output || {}), completePerItemPlanProven: false }
    })
    await check('PER-CALL-CONFIG-FILTER', ['AT-013', 'AT-018'], 'L', async () => {
      const dry = path.join(scratch, 'isolated-dry')
      const real = path.join(scratch, 'isolated-real')
      await mkdir(dry)
      await mkdir(real)
      await Promise.all([
        copy(node, local(source), local(dry), 'isolation-dry', { _config: { DryRun: true }, _filter: { IncludeRule: ['*.txt'] } }),
        copy(node, local(source), local(real), 'isolation-real', { _config: { DryRun: false }, _filter: { IncludeRule: ['*.bin'] } })
      ])
      assert.deepEqual(await manifest(dry), [])
      assert.deepEqual(await manifest(real), expected.filter((entry) => entry.path.endsWith('.bin')))
      const defaults = await successful(node, 'options/get', { blocks: 'main' })
      assert.equal(defaults.main.DryRun, false)
      const groups = await successful(node, 'core/group-list')
      assert(groups.groups.includes('isolation-real'))
      assert(groups.groups.includes('isolation-dry'))
      return { dryFiles: 0, realFiles: 1, globalDryRun: false, distinctStatsGroups: true }
    })
    await check('MISSING-SOURCE-FAILS', ['AT-018', 'AT-034'], 'L', async () => {
      const accepted = await submit(node, 'sync/copy', { srcFs: local(path.join(scratch, 'missing')), dstFs: local(destination) }, 'missing-source')
      const result = await finished(node, accepted.jobid)
      assert.equal(result.success, false)
      assert(result.error)
      return { finished: true, success: false, hasError: true }
    })
    await check('CANCEL-ISOLATED-JOB', ['AT-019'], 'M/L', async () => {
      const endpoint = await listen(slowSource())
      const accepted = await submit(node, 'operations/copyfile', {
        srcFs: { type: 'http', url: endpoint }, srcRemote: 'large.bin', dstFs: local(destination), dstRemote: 'cancelled.bin'
      }, 'cancel-target')
      await pause(150)
      const running = await successful(node, 'job/status', { jobid: accepted.jobid })
      assert.equal(running.finished, false, 'Cancellation fixture finished before stop')
      await successful(node, 'job/stop', { jobid: accepted.jobid })
      const result = await finished(node, accepted.jobid)
      assert.equal(result.success, false)
      await copy(node, local(source), local(path.join(scratch, 'after-cancel')), 'unrelated-copy')
      assert.deepEqual(await manifest(path.join(scratch, 'after-cancel')), expected)
      assert(!(await manifest(destination)).some((entry) => entry.path === 'cancelled.bin'))
      return { cancelledJobSuccess: false, unrelatedCopySucceeded: true, incompleteFinalNameAbsent: true }
    })

    const accessKey = token()
    const secretKey = token()
    const s3Root = path.join(scratch, 's3-server')
    await mkdir(path.join(s3Root, 'contract-bucket'), { recursive: true })
    const simulator = await startProcess(binary, [...common, 'serve', 's3', s3Root, '--addr', '127.0.0.1:0'], {
      RCLONE_AUTH_KEY: `"${accessKey},${secretKey}"`
    })
    const remote = (prefix, endpoint = simulator.endpoint) => ({
      type: 's3', provider: 'Rclone', endpoint, access_key_id: accessKey, secret_access_key: secretKey,
      force_path_style: 'true', use_multipart_uploads: 'false', _root: `contract-bucket/${prefix}`
    })
    await check('S3-INLINE-ROUNDTRIP', ['AT-007', 'AT-028', 'AT-064'], 'M/L', async () => {
      await copy(node, local(source), remote('upload'), 's3-upload')
      const downloaded = path.join(scratch, 's3-downloaded')
      await copy(node, remote('upload'), local(downloaded), 's3-download')
      assert.deepEqual(await manifest(downloaded), expected)
      const remotes = await successful(node, 'config/listremotes')
      assert.deepEqual(remotes.remotes, [])
      return { sha256VerifiedFiles: expected.length, precreatedRemotes: 0, backend: 'rclone serve s3 simulator, not production S3' }
    })
    await check('S3-READ-INTERRUPTION-R2', ['AT-058'], 'M/L', async () => {
      const proxy = interruptingProxy(simulator.endpoint)
      const endpoint = await listen(proxy.server)
      const recovered = path.join(scratch, 'recovered-download')
      await copy(node, remote('upload', endpoint), local(recovered), 's3-r2', { _config: { MultiThreadStreams: 0, LowLevelRetries: 3 } })
      assert.deepEqual(await manifest(recovered), expected)
      assert.equal(proxy.observed.interrupted, true, 'Proxy did not inject a GET interruption')
      assert(proxy.observed.rangeRequests > 0, 'No non-zero Range request observed; R2 not proven')
      return { ...proxy.observed, allFileHashesMatch: true, multiThreaded: false, scope: 'One controlled GET failure only; not R3 or source-mutation proof.' }
    })
    await check('R1-SKIP-COMPLETED', ['AT-057'], 'M/L', async () => {
      await copy(node, remote('upload'), local(path.join(scratch, 's3-downloaded')), 'r1-retry', { _config: { CheckSum: true } })
      const stats = await successful(node, 'core/stats', { group: 'r1-retry' })
      assert.equal(stats.bytes, 0)
      assert.equal(stats.transfers, 0)
      assert(stats.checks >= expected.length)
      return { bytes: stats.bytes, transfers: stats.transfers, checks: stats.checks, note: 'Engine skip behavior only, not application retry lineage.' }
    })
    await check('S3-COPY-CONTENT', ['AT-011'], 'M/L', async () => {
      await copy(node, remote('upload'), remote('copied'), 's3-copy')
      const downloaded = path.join(scratch, 's3-copy-downloaded')
      await copy(node, remote('copied'), local(downloaded), 's3-copy-readback')
      assert.deepEqual(await manifest(downloaded), expected)
      return { allFileHashesMatch: true, actualServerSideRouteProven: false }
    })
    await check('RC-JOB-EXPIRY', ['AT-021'], 'L', async () => {
      const expiring = await startRc('1s')
      const accepted = await copy(expiring, local(source), local(path.join(scratch, 'expire')), 'expire')
      await pause(2500)
      const result = await call(expiring, 'job/status', { jobid: accepted.jobid })
      assert.notEqual(result.status, 200)
      return { expiredJobQueryable: false, durableHistoryProven: false }
    })
    await check('RC-INSTANCE-JOB-ID-REUSE', ['AT-006', 'AT-021'], 'L', async () => {
      const [first, second] = await Promise.all([startRc(), startRc()])
      const [oldJob, freshJob] = await Promise.all([
        copy(first, local(source), local(path.join(scratch, 'old-instance')), 'old-instance'),
        copy(second, local(source), local(path.join(scratch, 'new-instance')), 'new-instance')
      ])
      assert.equal(oldJob.jobid, freshJob.jobid)
      return { oldInstanceJobId: oldJob.jobid, newInstanceFirstJobId: freshJob.jobid, idsAreProcessLocal: true, note: 'Second local process, not a remote server or application recovery test.' }
    })
    await check('REPORT-SECRET-SCAN', ['AT-053'], 'S/L', async () => {
      const serialized = JSON.stringify(results)
      for (const secret of secrets) assert(!serialized.includes(secret), 'Report contains a fixture secret')
      return { scanned: 'Structured contract result only', applicationLogsOrDatabaseScanned: false }
    })
  } catch (error) {
    results.push({ id: 'HARNESS', status: 'failed', evidence: 'L', error: redact(error.message) })
  } finally {
    for (const server of servers) { server.closeAllConnections(); server.close() }
    await Promise.all([...children].map(stopProcess))
    const deferred = [
      ['REAL-S3', ['AT-028', 'AT-029', 'AT-060'], 'R', 'Needs isolated real S3 endpoint and credentials. Simulator excludes multipart/KMS and provider correctness.'],
      ['LINUX-POSIX', ['AT-061'], 'L/R', 'Needs Linux execution node; Windows local does not prove POSIX semantics.'],
      ['REAL-SAMBA', ['AT-062'], 'R', 'Needs isolated Samba share, identity, protocol and security policy.'],
      ['REAL-NFS', ['AT-063'], 'R', 'Needs Linux NFS mount/export and controlled unmount/stale-handle injection.'],
      ['REAL-REMOTE-ROUTES', ['AT-010', 'AT-011', 'AT-012', 'AT-064'], 'R', 'Needs remote execution and network/backend route evidence.'],
      ['DURABLE-RECOVERY', ['AT-021', 'AT-039', 'AT-054'], 'M/R', 'Application and managed task services are not implemented by this harness.'],
      ['R3-AND-SOURCE-MUTATION', ['AT-058', 'AT-059', 'AT-060'], 'M/R', 'No claim of cross-process byte resume, wrong Range handling, or source mutation safety.'],
      ['COMPLETE-PREVIEW', ['AT-014', 'AT-015', 'AT-016'], 'M/R', 'Dry-run non-mutation alone does not prove complete per-item approval or dangerous-operation protection.']
    ]
    for (const [id, acceptance, evidence, reason] of deferred) results.push({ id, acceptance, evidence, status: 'notRun', reason })
    report.completedAt = new Date().toISOString()
    report.summary = Object.fromEntries(['passed', 'failed', 'notRun'].map((status) => [status, results.filter((result) => result.status === status).length]))
    report.status = report.summary.failed ? 'failed' : 'partial'
    const serialized = JSON.stringify(report, null, 2)
    for (const secret of secrets) assert(!serialized.includes(secret), 'Refusing to persist fixture secrets')
    await writeFile(path.join(scratch, 'manifest.json'), JSON.stringify({ version, files: results.find((result) => result.id === 'INLINE-LOCAL-COPY')?.details?.files || [] }, null, 2))
    await writeFile(path.join(output, 'report.json'), serialized + '\n')
    console.log(`Report: ${path.join(output, 'report.json')}`)
    console.log(`Executed subset: ${report.summary.passed} passed, ${report.summary.failed} failed. ${report.summary.notRun} environment groups not run. Release gates NOT passed.`)
    if (report.summary.failed || cancellation.signal.aborted) process.exitCode = 1
  }
}

main().catch((error) => { console.error(redact(error.message)); process.exitCode = 1 })
