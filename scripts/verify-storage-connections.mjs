import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const argumentsList = process.argv.slice(2);
assert(argumentsList.length === 0 || (argumentsList.length === 2 && argumentsList[0] === '--report' && argumentsList[1]), 'Use --report FILE to save successful contract evidence');
const startedAt = new Date().toISOString();
const modelFile = fileURLToPath(new URL('../src/common/storage-connection.ts', import.meta.url));
const adapterFile = fileURLToPath(new URL('../electron/common/storage-workbench/legacy-connection.ts', import.meta.url));
const program = ts.createProgram([modelFile, adapterFile], {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Node10,
  strict: true, skipLibCheck: true, noEmit: true,
});
const diagnostics = ts.getPreEmitDiagnostics(program);
assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => process.cwd(), getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
const modelSource = await readFile(modelFile, 'utf8');
const adapterSource = await readFile(adapterFile, 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText).toString('base64');
const modelUrl = moduleUrl(modelSource);
const { createS3StorageConnection, isS3LocationAllowed, ConnectionModelError } = await import(modelUrl);
const { adaptLegacyS3Connection } = await import(moduleUrl(adapterSource.replace(
  "from '../../../src/common/storage-connection'", 'from ' + JSON.stringify(modelUrl))));
const checks = [];
function check(description, run) {
  run();
  checks.push(description);
  console.log('PASS ' + description);
}
const input = () => ({
  schemaVersion: 1, provider: 's3', id: 'connection-a', displayName: '生产存储', group: '生产环境',
  enabled: true, configLocked: false, revision: 'connection-1', source: { kind: 'managed' },
  publicConfig: { endpoint: 'https://s3.example.invalid:9443', region: '', useSSL: true, pathStyle: true },
  credentialRef: { id: 'credential-a', revision: 'credential-1', lifetime: 'persistent' },
  scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: 'allowed' }, scopeRevision: 'scope-1',
  defaultLocation: { connectionId: 'connection-a', container: 'bucket-a', rawPath: 'allowed', scopeRevision: 'scope-1' },
});
const legacy = () => ({
  id: 'connection-a', endpoint: 's3.example.invalid:9443', region: '', useSSL: true, pathStyle: false,
  accessKeyId: 'SENTINEL_ACCESS_ID', accessKeySecret: 'SENTINEL_SECRET', bucket: 'bucket-a', pathPrefix: 'allowed',
  readonly: true, temporary: false, enabled: false, group: '生产环境',
});
const binding = () => ({ connectionId: 'connection-a', connectionRevision: 'connection-1', scopeRevision: 'scope-1',
  credentialRef: { id: 'credential-a', revision: 'credential-1', lifetime: 'persistent' } });
const location = rawPath => ({ connectionId: 'connection-a', container: 'bucket-a', rawPath, scopeRevision: 'scope-1' });
function rejects(value, code) {
  assert.throws(() => createS3StorageConnection(value), error => error instanceof ConnectionModelError && error.code === code);
}
function adapted(value = legacy(), reference = binding()) {
  const result = adaptLegacyS3Connection(value, reference);
  assert.equal(result.status, 'adapted');
  return result.connection;
}

check('managed S3 profile separates credentials, scope and default location', () => {
  const profile = createS3StorageConnection(input());
  assert.equal(profile.provider, 's3');
  assert.equal(profile.credentialRef.id, 'credential-a');
  assert.equal(profile.defaultLocation.rawPath, 'allowed');
  assert.equal(profile.publicConfig.pathStyle, true);
});
check('profile and nested snapshots are immutable and detached from their input', () => {
  const original = input();
  const profile = createS3StorageConnection(original);
  original.publicConfig.region = 'changed';
  original.scopePolicy.prefix = 'changed';
  original.defaultLocation.rawPath = 'changed';
  assert.equal(profile.publicConfig.region, '');
  assert.equal(profile.scopePolicy.prefix, 'allowed');
  assert.equal(profile.defaultLocation.rawPath, 'allowed');
  for (const value of [profile, profile.source, profile.publicConfig, profile.scopePolicy, profile.defaultLocation, profile.credentialRef]) assert.equal(Object.isFrozen(value), true);
});
check('scope permits its exact root and descendants but rejects similarly named siblings', () => {
  const profile = createS3StorageConnection(input());
  for (const rawPath of ['allowed', 'allowed/', 'allowed/2026/file.json']) assert.equal(isS3LocationAllowed(profile, location(rawPath)), true);
  for (const rawPath of ['', 'allow', 'allowed-other/file', 'allowedness/file', 'Allowed/file', 'allowed%2Ffile']) assert.equal(isS3LocationAllowed(profile, location(rawPath)), false);
});
check('location rejects stale scope revisions, other connections and other buckets', () => {
  const profile = createS3StorageConnection(input());
  for (const replacement of [{ connectionId: 'other' }, { container: 'other' }, { scopeRevision: 'old' }, { rawPath: null }, { extra: true }]) {
    assert.equal(isS3LocationAllowed(profile, { ...location('allowed/file'), ...replacement }), false);
  }
});
check('S3 object paths preserve repeated slashes, dot segments, backslashes and wildcard characters', () => {
  const original = input();
  original.scopePolicy.prefix = 'allowed//../literal*?\\';
  original.defaultLocation.rawPath = original.scopePolicy.prefix;
  const profile = createS3StorageConnection(original);
  assert.equal(profile.defaultLocation.rawPath, original.defaultLocation.rawPath);
  assert.equal(isS3LocationAllowed(profile, location(original.scopePolicy.prefix + '/file')), true);
  assert.equal(isS3LocationAllowed(profile, location('literal/file')), false);
});
check('trailing slash scope does not silently include its slashless sibling', () => {
  const original = input();
  original.scopePolicy.prefix = 'allowed/';
  original.defaultLocation.rawPath = 'allowed/';
  const profile = createS3StorageConnection(original);
  assert.equal(isS3LocationAllowed(profile, location('allowed')), false);
  assert.equal(isS3LocationAllowed(profile, location('allowed//file')), true);
});
check('whitespace object prefixes are preserved instead of normalized to an unrestricted scope', () => {
  const original = input();
  original.scopePolicy.prefix = ' ';
  original.defaultLocation.rawPath = ' ';
  assert.equal(createS3StorageConnection(original).scopePolicy.prefix, ' ');
});
check('default position can differ from the allowed root without changing scope', () => {
  const original = input();
  original.defaultLocation.rawPath = 'allowed/2026';
  const profile = createS3StorageConnection(original);
  assert.equal(profile.scopePolicy.prefix, 'allowed');
  assert.equal(profile.defaultLocation.rawPath, 'allowed/2026');
  assert.equal(isS3LocationAllowed(profile, location('allowed/2025')), true);
});
check('default position cannot escape its scope, bucket, connection or scope revision', () => {
  for (const replacement of [{ rawPath: 'outside' }, { container: 'other' }, { connectionId: 'other' }, { scopeRevision: 'old' }]) {
    const original = input();
    Object.assign(original.defaultLocation, replacement);
    rejects(original, 'DEFAULT_LOCATION_OUTSIDE_SCOPE');
  }
});
check('all-authorized-buckets profile supports a virtual initial root without claiming IAM permissions', () => {
  const original = input();
  original.scopePolicy = { kind: 'allAuthorizedBuckets' };
  original.defaultLocation = null;
  const profile = createS3StorageConnection(original);
  assert.equal(profile.defaultLocation, null);
  assert.equal(isS3LocationAllowed(profile, { ...location(''), container: 'another-bucket' }), true);
});
check('bucket-scoped profile allows different directories in that bucket only', () => {
  const original = input();
  original.scopePolicy = { kind: 'bucket', bucket: 'bucket-a' };
  const profile = createS3StorageConnection(original);
  assert.equal(isS3LocationAllowed(profile, location('')), true);
  assert.equal(isS3LocationAllowed(profile, location('different/folder')), true);
  assert.equal(isS3LocationAllowed(profile, { ...location(''), container: 'other' }), false);
});
check('unsupported provider, remote source, schema and malformed lifetimes fail closed', () => {
  for (const replacement of [{ provider: 'sftp' }, { schemaVersion: 2 }, { source: { kind: 'remote' } },
    { credentialRef: { ...input().credentialRef, lifetime: { toString: () => 'persistent' } } }]) rejects({ ...input(), ...replacement }, 'INVALID_CONNECTION');
});
check('secret-bearing fields and undeclared configuration fields are rejected', () => {
  rejects({ ...input(), accessKeySecret: 'SENTINEL_SECRET' }, 'UNEXPECTED_CONNECTION_FIELD');
  rejects({ ...input(), currentPath: 'allowed/2026' }, 'UNEXPECTED_CONNECTION_FIELD');
  const original = input();
  original.publicConfig.accessKeyId = 'SENTINEL_ACCESS_ID';
  rejects(original, 'UNEXPECTED_CONNECTION_FIELD');
});
check('endpoint rejects credentials, queries, fragments and unsupported schemes without echoing input', () => {
  for (const endpoint of ['https://user:fixture-password@s3.example.invalid', 'https://s3.example.invalid?token=SENTINEL_SECRET',
    'https://s3.example.invalid#SENTINEL_SECRET', 'ftp://s3.example.invalid', ' https://s3.example.invalid', 'https://']) {
    const original = input();
    original.publicConfig.endpoint = endpoint;
    rejects(original, 'INVALID_ENDPOINT');
  }
});
check('empty prefix scope, mixed scope variants and missing required flags are rejected', () => {
  rejects({ ...input(), scopePolicy: { kind: 'prefix', bucket: 'bucket-a', prefix: '' } }, 'INVALID_CONNECTION');
  rejects({ ...input(), scopePolicy: { kind: 'allAuthorizedBuckets', bucket: 'bucket-a' } }, 'INVALID_CONNECTION');
  rejects({ ...input(), enabled: undefined }, 'INVALID_CONNECTION');
});
check('legacy adapter preserves identity, endpoint, region, addressing flags, group and disabled state', () => {
  const profile = adapted();
  assert.equal(profile.id, legacy().id);
  assert.equal(profile.displayName, legacy().id);
  assert.deepEqual(profile.publicConfig, { endpoint: legacy().endpoint, region: '', useSSL: true, pathStyle: false });
  assert.equal(profile.group, '生产环境');
  assert.equal(profile.enabled, false);
});
check('legacy bucket and prefix remain restrictions as well as initial position', () => {
  const profile = adapted();
  assert.deepEqual(profile.scopePolicy, { kind: 'prefix', bucket: 'bucket-a', prefix: 'allowed' });
  assert.equal(profile.defaultLocation.rawPath, 'allowed');
  assert.equal(isS3LocationAllowed(profile, location('outside')), false);
  assert.equal(profile.scopeRevision, binding().scopeRevision);
});
check('legacy readonly maps to configuration lock and data read-only without inventing read or write grants', () => {
  const profile = adapted();
  assert.equal(profile.configLocked, true);
  assert.equal(profile.dataReadOnly, true);
  assert.equal(profile.lockStateSource, 'legacyReadonly');
  const unlockedLegacy = adapted({ ...legacy(), readonly: false });
  assert.equal(unlockedLegacy.configLocked, true);
  assert.equal(unlockedLegacy.dataReadOnly, false);
  assert.equal(unlockedLegacy.lockStateSource, 'default');
  assert.equal('read' in profile.scopePolicy, false);
  assert.equal('write' in profile.scopePolicy, false);
});
check('legacy credentials, share material and unrelated UI state never enter adaptation output', () => {
  const result = adaptLegacyS3Connection({ ...legacy(), shareUrl: 'SENTINEL_SHARE', currentPath: 'SENTINEL_PATH' }, binding());
  const serialized = JSON.stringify(result);
  for (const sentinel of ['SENTINEL_ACCESS_ID', 'SENTINEL_SECRET', 'SENTINEL_SHARE', 'SENTINEL_PATH']) assert.equal(serialized.includes(sentinel), false);
  assert.equal(result.status, 'adapted');
});
check('missing or mismatched credential binding cannot produce an adapted profile', () => {
  assert.deepEqual(adaptLegacyS3Connection(legacy()), { status: 'review-required', code: 'CREDENTIAL_BINDING_REQUIRED' });
  assert.deepEqual(adaptLegacyS3Connection(legacy(), { ...binding(), connectionId: 'other' }), { status: 'review-required', code: 'CREDENTIAL_BINDING_MISMATCH' });
});
check('temporary legacy connection requires a session credential and remains session-only', () => {
  const original = { ...legacy(), temporary: true };
  assert.equal(adaptLegacyS3Connection(original, binding()).code, 'CREDENTIAL_LIFETIME_MISMATCH');
  const reference = binding();
  reference.credentialRef.lifetime = 'session';
  assert.equal(adapted(original, reference).credentialRef.lifetime, 'session');
  assert.equal(adaptLegacyS3Connection(legacy(), reference).code, 'CREDENTIAL_LIFETIME_MISMATCH');
});
check('prefix without a bucket requests review rather than silently broadening scope', () => {
  assert.deepEqual(adaptLegacyS3Connection({ ...legacy(), bucket: '' }, binding()), { status: 'review-required', code: 'PREFIX_WITHOUT_BUCKET' });
});
check('legacy bucket-only and all-buckets variants do not invent fixed buckets', () => {
  const restricted = adapted({ ...legacy(), pathPrefix: '' });
  assert.deepEqual(restricted.scopePolicy, { kind: 'bucket', bucket: 'bucket-a' });
  assert.equal(restricted.defaultLocation.rawPath, '');
  const unrestricted = adapted({ ...legacy(), bucket: '', pathPrefix: '' });
  assert.deepEqual(unrestricted.scopePolicy, { kind: 'allAuthorizedBuckets' });
  assert.equal(unrestricted.defaultLocation, null);
});
check('unambiguous legacy raw prefixes retain their original characters without double concatenation', () => {
  for (const prefix of ['dir//child', 'dir/../literal*?', 'dir\\child', ' ']) {
    const profile = adapted({ ...legacy(), pathPrefix: prefix });
    assert.equal(profile.scopePolicy.prefix, prefix);
    assert.equal(profile.defaultLocation.rawPath, prefix);
  }
});
check('legacy leading or trailing slash prefixes require review because old read paths disagree on normalization', () => {
  for (const prefix of ['/leading', 'trailing/', 'dir//', '/']) {
    assert.deepEqual(adaptLegacyS3Connection({ ...legacy(), pathPrefix: prefix }, binding()),
      { status: 'review-required', code: 'LEGACY_PREFIX_REQUIRES_REVIEW' });
  }
});
check('legacy adaptation is deterministic and never mutates source configuration or credential binding', () => {
  const original = legacy();
  const reference = binding();
  const before = structuredClone({ original, reference });
  assert.deepEqual(adaptLegacyS3Connection(original, reference), adaptLegacyS3Connection(original, reference));
  assert.deepEqual({ original, reference }, before);
});
check('malformed legacy options request review instead of coercing types or echoing secrets', () => {
  for (const replacement of [{ bucket: 1 }, { pathPrefix: false }, { group: null }, { readonly: 'true' }, { temporary: 'false' },
    { enabled: 1 }, { useSSL: 'true' }, { pathStyle: null }, { endpoint: 'https://user:fixture-password@s3.example.invalid' }]) {
    const result = adaptLegacyS3Connection({ ...legacy(), ...replacement }, binding());
    assert.equal(result.status, 'review-required');
    assert.equal(JSON.stringify(result).includes('SENTINEL'), false);
  }
});
check('s3Provider and allowlisted advancedConfig validate strictly while unverified fields fail closed', () => {
  const valid = input();
  valid.publicConfig.s3Provider = 'Minio';
  valid.publicConfig.advancedConfig = {
    chunkSize: '16Mi', uploadConcurrency: 8, acl: 'private', storageClass: 'STANDARD_IA', disableChecksum: true,
  };
  const created = createS3StorageConnection(valid);
  assert.equal(created.publicConfig.s3Provider, 'Minio');
  assert.equal(created.publicConfig.advancedConfig.chunkSize, '16Mi');
  assert.equal(created.publicConfig.advancedConfig.uploadConcurrency, 8);
  const badProvider = input();
  badProvider.publicConfig.s3Provider = 'UnknownVendorX';
  rejects(badProvider, 'INVALID_CONNECTION');
  const badChunk = input();
  badChunk.publicConfig.advancedConfig = { chunkSize: '1Mi' };
  rejects(badChunk, 'INVALID_CONNECTION');
  const unverifiedField = input();
  unverifiedField.publicConfig.advancedConfig = { noCheckCertificate: true };
  rejects(unverifiedField, 'UNEXPECTED_CONNECTION_FIELD');
});
const report = { status: 'passed', startedAt, completedAt: new Date().toISOString(), checks,
  sources: { modelSha256: createHash('sha256').update(modelSource).digest('hex'), adapterSha256: createHash('sha256').update(adapterSource).digest('hex') },
  scope: 'Pure model and explicit legacy format adaptation only. No credentials are migrated, no persistent configuration is written, no trusted IPC, real storage, node reachability or backend permissions are tested.' };
if (argumentsList.length) await writeFile(argumentsList[1], JSON.stringify(report, null, 2) + '\n');
console.log('Storage connections: ' + checks.length + ' checks passed. No persistent migration or real storage acceptance was performed.');
