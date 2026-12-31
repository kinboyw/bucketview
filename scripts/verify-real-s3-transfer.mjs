import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const argumentsList = process.argv.slice(2)
const usage = 'Usage: node scripts/verify-real-s3-transfer.mjs --endpoint URL --region REGION --bucket BUCKET --prefix PREFIX --mc-profile PROFILE'
const parseValue = (name, fallback = undefined) => {
  const index = argumentsList.indexOf(name)
  if (index < 0) return fallback
  assert.ok(argumentsList[index + 1], `${name} requires a value`)
  return argumentsList[index + 1]
}
const endpoint = parseValue('--endpoint')
const region = parseValue('--region')
const bucket = parseValue('--bucket')
const prefix = parseValue('--prefix')
const profile = parseValue('--mc-profile', 'testmos')
assert.ok(endpoint && region && bucket && prefix, usage)
assert.match(endpoint, /^https?:\/\/[a-z0-9.-]+/i, 'endpoint must be an http or hostname URL')
assert.match(bucket, /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i, 'bucket name is outside S3 naming rules')
assert.match(prefix, /^[a-z0-9][a-z0-9-/._]{0,190}[^/]$/i, 'prefix must be a non-empty path without wildcard or backslash')

const root = fileURLToPath(new URL('../', import.meta.url))
const exe = path.join(root, 'bin', process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`)
assert.ok(spawnSync(exe, ['version'], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).status === 0, 'bundled rclone is not runnable')
const report = spawnSync('wsl.exe', ['-d', 'Ubuntu-20.04', '--', 'python3', '-c',
  "import json;print(json.dumps(json.load(open('/home/kinboy/.mc/config.json'))['aliases']['" + profile + "']))"],
  { encoding: 'utf8', windowsHide: true, timeout: 20000 })
assert.equal(report.status, 0, 'cannot read the MinIO client profile; no credential was printed')
const credential = JSON.parse(report.stdout)
for (const value of Object.values(credential)) assert.ok(value && value.length < 4096, 'credential payload is invalid')
const rcloneEnvironment = { ...process.env, RCLONE_CONFIG: '',
  RCLONE_S3_PROVIDER: 'Other', RCLONE_S3_ENDPOINT: endpoint, RCLONE_S3_REGION: region,
  RCLONE_S3_ACCESS_KEY_ID: credential.accessKey, RCLONE_S3_SECRET_ACCESS_KEY: credential.secretKey,
  RCLONE_S3_FORCE_PATH_STYLE: 'true' }
const run = args => new Promise((resolve, reject) => {
  const child = spawn(exe, args, { env: rcloneEnvironment, windowsHide: true, timeout: 60000, encoding: 'utf8' })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', data => { stdout += data })
  child.stderr.on('data', data => { stderr += data })
  child.on('error', reject)
  child.on('close', code => resolve({ code, stdout, stderr }))
})
const check = async (name, args) => {
  const result = await run(args)
  assert.equal(result.code, 0, `${name}: exit ${result.code}: ${result.stderr.slice(0, 500)}`)
  return result.stdout
}
const remote = relative => `:s3:${bucket}/${relative}`
await mkdir(path.join(root, '.tmp'), { recursive: true })
const temporary = await mkdtemp(path.join(root, '.tmp', 'real-transfer-'))
const localFixture = path.join(temporary, 'fixture')
await mkdir(localFixture, { recursive: true })
await pipeline(Readable.from(['bucketview real transfer probe\n']), createWriteStream(path.join(localFixture, 'probe.txt')))
const remotePrefix = `${prefix}/smoke-${createHash('sha256').update(String(process.pid) + String(Date.now())).digest('hex').slice(0, 12)}`
try {
const localHash = await check('fixture hash', ['hashsum', 'sha256', localFixture])
  await check('upload', ['copy', localFixture, remote(remotePrefix), '--transfers', '2', '--checkers', '2'])
  const remoteHash = await check('remote sha256 fallback', ['hashsum', 'sha256', '--download', remote(remotePrefix)])
  const downloadDirectory = path.join(temporary, 'downloaded')
  await check('download', ['copy', remote(remotePrefix), downloadDirectory, '--transfers', '2'])
  const downloadHash = await check('download hash', ['hashsum', 'sha256', downloadDirectory])
  assert.equal(downloadHash.trim(), localHash.trim(), 'downloaded digest differs from local fixture')
  await check('cleanup', ['purge', remote(remotePrefix)])
  console.log(`Real S3 transfer smoke: ${remote(remotePrefix)} upload, digest compare, download and cleanup passed on ${endpoint} (${region}).`)
  console.log('This validates direct rclone transfer. It is not the application Runner, persisted approval or managed history acceptance.')
} finally {
  try { await run(['purge', remote(remotePrefix)]) } catch {}
  await rm(temporary, { recursive: true, force: true })
}
