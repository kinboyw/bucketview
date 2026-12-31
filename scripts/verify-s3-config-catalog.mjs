import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const argumentsList = process.argv.slice(2)
assert(argumentsList.length === 0 || (argumentsList.length === 2 && argumentsList[0] === '--binary' && argumentsList[1]),
  'Use no arguments, or --binary PATH')
import fs from 'node:fs'
const bundledCandidates = process.platform === 'win32'
  ? ['rclone-win32-x64.exe']
  : process.platform === 'darwin'
    ? [`rclone-darwin-${process.arch}`, 'rclone-darwin-x64']
    : [`rclone-${process.platform}-${process.arch}`]
const bundledPath = bundledCandidates
  .map(name => fileURLToPath(new URL(`../bin/${name}`, import.meta.url)))
  .find(candidate => fs.existsSync(candidate))
const binary = argumentsList.length ? path.resolve(argumentsList[1]) : (bundledPath || 'rclone')
const execute = promisify(execFile)
const options = { encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
const version = (await execute(binary, ['version'], options)).stdout
assert.match(version, /^rclone v1\.74\.1(?:\r?\n|$)/, 'Review the catalog before changing the rclone version')
const providers = JSON.parse((await execute(binary, ['config', 'providers'], options)).stdout)
const s3Providers = providers.filter(provider => provider.Name === 's3')
assert.equal(s3Providers.length, 1, 'Expected one S3 backend')
const backend = s3Providers[0]
const document = await readFile(new URL('../docs/specs/storage-workbench/16-s3-configuration-and-credentials.md', import.meta.url), 'utf8')
const rowPattern = /^\| `([a-z][a-z_0-9]*)` \| ([^|]+) \| `([^`]+)` \| ([a-z]+) \| (public|vault|node) \| ([ABRTDM]) \|$/gm
const rows = [...document.matchAll(rowPattern)].map(([, name, type, defaultText, group, storage, route]) =>
  ({ name, type, defaultValue: JSON.parse(defaultText), group, storage, route }))
assert.equal(rows.length, 78, 'Expected 78 documented S3 options')
assert.equal(new Set(rows.map(row => row.name)).size, rows.length, 'Duplicate S3 option')
assert.deepEqual(rows.map(row => row.name).sort(), backend.Options.map(option => option.Name).sort(), 'S3 field coverage changed')
const groups = new Set(['endpoint', 'auth', 'encryption', 'transfer', 'listing', 'compatibility', 'versioning', 'retention', 'diagnostics', 'metadata'])
const secretFields = new Set(['access_key_id', 'secret_access_key', 'session_token', 'sse_customer_key',
  'sse_customer_key_base64', 'sse_customer_key_md5', 'role_external_id', 'ibm_api_key'])
const nodeFields = new Set(['shared_credentials_file', 'profile'])
for (const row of rows) {
  const option = backend.Options.find(candidate => candidate.Name === row.name)
  assert.equal(row.type, option.Type, `${row.name}: type changed`)
  assert.deepEqual(row.defaultValue, option.Default, `${row.name}: default changed`)
  assert(groups.has(row.group), `${row.name}: unknown group`)
  const storage = secretFields.has(row.name) || option.IsPassword ? 'vault' : nodeFields.has(row.name) ? 'node' : 'public'
  assert.equal(row.storage, storage, `${row.name}: unsafe storage classification`)
  if (row.group === 'diagnostics') assert.equal(row.route, 'D', `${row.name}: diagnostic restriction missing`)
}
const providerNames = backend.Options.find(option => option.Name === 'provider').Examples.map(example => example.Value)
const expectedProviders = ['AWS', 'Alibaba', 'ArvanCloud', 'BizflyCloud', 'Ceph', 'ChinaMobile', 'Cloudflare', 'Cubbit',
  'DigitalOcean', 'Dreamhost', 'Exaba', 'Fastly', 'FileLu', 'FlashBlade', 'GCS', 'HCP', 'Hetzner', 'HuaweiOBS', 'IBMCOS',
  'IDrive', 'ImpossibleCloud', 'Intercolo', 'IONOS', 'Leviia', 'Liara', 'Linode', 'LyveCloud', 'Magalu', 'Mega', 'Minio',
  'Netease', 'Outscale', 'OVHcloud', 'Petabox', 'Qiniu', 'Rabata', 'RackCorp', 'Rclone', 'Scaleway', 'SeaweedFS', 'Selectel',
  'Servercore', 'SpectraLogic', 'Storj', 'Synology', 'TencentCOS', 'US3', 'Wasabi', 'Zadara', 'Zata', 'Other']
assert.deepEqual([...providerNames].sort(), expectedProviders.sort(), 'S3 provider examples changed')
console.log(`S3 config catalog: rclone v1.74.1, ${rows.length} fields, ${providerNames.length} provider examples passed.`)
console.log('Checked field coverage, types, defaults, groups and sensitive storage classification. No backend access or runtime support is verified.')
