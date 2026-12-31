export type ConnectionModelErrorCode = 'INVALID_CONNECTION' | 'UNEXPECTED_CONNECTION_FIELD' | 'INVALID_ENDPOINT' | 'DEFAULT_LOCATION_OUTSIDE_SCOPE';

export class ConnectionModelError extends Error {
  constructor(readonly code: ConnectionModelErrorCode) {
    super(code);
    this.name = 'ConnectionModelError';
  }
}

export interface CredentialReference {
  readonly id: string;
  readonly revision: string;
  readonly lifetime: 'persistent' | 'session';
}

export type S3ScopePolicy = Readonly<{ kind: 'allAuthorizedBuckets' }>
  | Readonly<{ kind: 'bucket'; bucket: string }>
  | Readonly<{ kind: 'prefix'; bucket: string; prefix: string }>;

export interface S3LocationReference {
  readonly connectionId: string;
  readonly container: string;
  readonly rawPath: string;
  readonly scopeRevision: string;
}

export interface S3AdvancedConfig {
  readonly chunkSize?: string;
  readonly uploadCutoff?: string;
  readonly copyCutoff?: string;
  readonly uploadConcurrency?: number;
  readonly listChunk?: number;
  readonly acl?: string;
  readonly storageClass?: string;
  readonly serverSideEncryption?: 'AES256' | 'aws:kms';
  readonly disableChecksum?: boolean;
  readonly requesterPays?: boolean;
  readonly noCheckBucket?: boolean;
}

export type ConnectionLockStateSource = 'default' | 'legacyReadonly' | 'userConfirmed' | 'legacyUnknown';
export type ConnectionReviewFlag = 'legacyLockReview';

export interface S3StorageConnection {
  readonly schemaVersion: 1;
  readonly provider: 's3';
  readonly id: string;
  readonly displayName: string;
  readonly group: string;
  readonly enabled: boolean;
  readonly configLocked: boolean;
  readonly dataReadOnly?: boolean;
  readonly lockStateSource?: ConnectionLockStateSource;
  readonly reviewFlags?: readonly ConnectionReviewFlag[];
  readonly revision: string;
  readonly source: Readonly<{ kind: 'managed' }>;
  readonly publicConfig: Readonly<{
    endpoint: string;
    region: string;
    useSSL?: boolean;
    pathStyle?: boolean;
    s3Provider?: string;
    advancedConfig?: S3AdvancedConfig;
  }>;
  readonly credentialRef: CredentialReference;
  readonly scopePolicy: S3ScopePolicy;
  readonly scopeRevision: string;
  readonly defaultLocation: S3LocationReference | null;
}

const VALID_S3_PROVIDERS = new Set([
  'AWS', 'Alibaba', 'ArvanCloud', 'BizflyCloud', 'Ceph', 'ChinaMobile', 'Cloudflare', 'Cubbit',
  'DigitalOcean', 'Dreamhost', 'Exaba', 'Fastly', 'FileLu', 'FlashBlade', 'GCS', 'HCP', 'Hetzner', 'HuaweiOBS', 'IBMCOS',
  'IDrive', 'ImpossibleCloud', 'Intercolo', 'IONOS', 'Leviia', 'Liara', 'Linode', 'LyveCloud', 'Magalu', 'Mega', 'Minio',
  'Netease', 'Outscale', 'OVHcloud', 'Petabox', 'Qiniu', 'Rabata', 'RackCorp', 'Rclone', 'Scaleway', 'SeaweedFS', 'Selectel',
  'Servercore', 'SpectraLogic', 'Storj', 'Synology', 'TencentCOS', 'US3', 'Wasabi', 'Zadara', 'Zata', 'Other',
]);

const VALID_ACLS = new Set([
  'private', 'public-read', 'public-read-write', 'authenticated-read', 'bucket-owner-read', 'bucket-owner-full-control',
]);

const VALID_STORAGE_CLASSES = new Set([
  'STANDARD', 'STANDARD_IA', 'ONEZONE_IA', 'INTELLIGENT_TIERING', 'GLACIER_IR', 'GLACIER', 'DEEP_ARCHIVE', 'REDUCED_REDUNDANCY',
]);

function parseSizeSuffixBytes(raw: string): number {
  const match = /^(\d+)(B|K|Ki|M|Mi|G|Gi)$/i.exec(raw.trim());
  if (!match) throw new ConnectionModelError('INVALID_CONNECTION');
  const qty = Number(match[1]);
  const unit = match[2].toLowerCase();
  const mult: Record<string, number> = {
    b: 1,
    k: 1000,
    ki: 1024,
    m: 1000 * 1000,
    mi: 1024 * 1024,
    g: 1000 * 1000 * 1000,
    gi: 1024 * 1024 * 1024,
  };
  return qty * mult[unit];
}

function normalizeAdvancedConfig(raw: unknown): S3AdvancedConfig | undefined {
  if (raw === undefined) return undefined;
  const obj = record(raw, [
    'chunkSize', 'uploadCutoff', 'copyCutoff', 'uploadConcurrency', 'listChunk',
    'acl', 'storageClass', 'serverSideEncryption', 'disableChecksum', 'requesterPays', 'noCheckBucket',
  ]);
  const out: Record<string, unknown> = {};
  if (obj.chunkSize !== undefined && obj.chunkSize !== '') {
    const val = text(obj.chunkSize);
    const bytes = parseSizeSuffixBytes(val);
    if (bytes < 5 * 1000 * 1000 || bytes > 5 * 1024 * 1024 * 1024) throw new ConnectionModelError('INVALID_CONNECTION');
    out.chunkSize = val.trim();
  }
  if (obj.uploadCutoff !== undefined && obj.uploadCutoff !== '') {
    const val = text(obj.uploadCutoff);
    const bytes = parseSizeSuffixBytes(val);
    if (bytes < 0 || bytes > 5 * 1024 * 1024 * 1024) throw new ConnectionModelError('INVALID_CONNECTION');
    out.uploadCutoff = val.trim();
  }
  if (obj.copyCutoff !== undefined && obj.copyCutoff !== '') {
    const val = text(obj.copyCutoff);
    const bytes = parseSizeSuffixBytes(val);
    if (bytes < 5 * 1000 * 1000 || bytes > 5 * 1024 * 1024 * 1024) throw new ConnectionModelError('INVALID_CONNECTION');
    out.copyCutoff = val.trim();
  }
  if (obj.uploadConcurrency !== undefined) {
    if (typeof obj.uploadConcurrency !== 'number' || !Number.isSafeInteger(obj.uploadConcurrency) || obj.uploadConcurrency < 1 || obj.uploadConcurrency > 32) {
      throw new ConnectionModelError('INVALID_CONNECTION');
    }
    out.uploadConcurrency = obj.uploadConcurrency;
  }
  if (obj.listChunk !== undefined) {
    if (typeof obj.listChunk !== 'number' || !Number.isSafeInteger(obj.listChunk) || obj.listChunk < 1 || obj.listChunk > 1000) {
      throw new ConnectionModelError('INVALID_CONNECTION');
    }
    out.listChunk = obj.listChunk;
  }
  if (obj.acl !== undefined && obj.acl !== '') {
    const val = text(obj.acl);
    if (!VALID_ACLS.has(val)) throw new ConnectionModelError('INVALID_CONNECTION');
    out.acl = val;
  }
  if (obj.storageClass !== undefined && obj.storageClass !== '') {
    const val = text(obj.storageClass);
    if (!VALID_STORAGE_CLASSES.has(val)) throw new ConnectionModelError('INVALID_CONNECTION');
    out.storageClass = val;
  }
  if (obj.serverSideEncryption !== undefined && obj.serverSideEncryption !== '') {
    if (obj.serverSideEncryption !== 'AES256' && obj.serverSideEncryption !== 'aws:kms') {
      throw new ConnectionModelError('INVALID_CONNECTION');
    }
    out.serverSideEncryption = obj.serverSideEncryption;
  }
  if (obj.disableChecksum !== undefined) out.disableChecksum = flag(obj.disableChecksum);
  if (obj.requesterPays !== undefined) out.requesterPays = flag(obj.requesterPays);
  if (obj.noCheckBucket !== undefined) out.noCheckBucket = flag(obj.noCheckBucket);
  return Object.keys(out).length ? Object.freeze(out as S3AdvancedConfig) : undefined;
}

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConnectionModelError('INVALID_CONNECTION');
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new ConnectionModelError('UNEXPECTED_CONNECTION_FIELD');
  return value as Record<string, unknown>;
}

function text(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string' || value.includes('\0') || (!allowEmpty && !value.trim())) {
    throw new ConnectionModelError('INVALID_CONNECTION');
  }
  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ConnectionModelError('INVALID_CONNECTION');
  return value;
}

function endpoint(value: unknown): string {
  const result = text(value);
  try {
    const parsed = new URL(result.includes('://') ? result : 'https://' + result);
    if (!['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password
      || /[?#\s\\]/.test(result)) throw new Error();
  } catch {
    throw new ConnectionModelError('INVALID_ENDPOINT');
  }
  return result;
}

export function isS3LocationAllowed(connection: S3StorageConnection, location: unknown): location is S3LocationReference {
  if (!location || typeof location !== 'object' || Array.isArray(location)) return false;
  const candidate = location as Record<string, unknown>;
  if (Object.keys(candidate).some(key => !['connectionId', 'container', 'rawPath', 'scopeRevision'].includes(key))) return false;
  if (candidate.connectionId !== connection.id || candidate.scopeRevision !== connection.scopeRevision
    || typeof candidate.container !== 'string' || !candidate.container.trim() || candidate.container.includes('\0')
    || typeof candidate.rawPath !== 'string' || candidate.rawPath.includes('\0')) return false;
  const scope = connection.scopePolicy;
  if (scope.kind === 'allAuthorizedBuckets') return true;
  if (candidate.container !== scope.bucket) return false;
  if (scope.kind === 'bucket') return true;
  const boundary = scope.prefix.endsWith('/') ? scope.prefix : scope.prefix + '/';
  return candidate.rawPath === scope.prefix || candidate.rawPath.startsWith(boundary);
}

export function createS3StorageConnection(input: unknown): S3StorageConnection {
  const value = record(input, ['schemaVersion', 'provider', 'id', 'displayName', 'group', 'enabled', 'configLocked',
    'dataReadOnly', 'lockStateSource', 'reviewFlags',
    'revision', 'source', 'publicConfig', 'credentialRef', 'scopePolicy', 'scopeRevision', 'defaultLocation']);
  if (value.schemaVersion !== 1 || value.provider !== 's3') throw new ConnectionModelError('INVALID_CONNECTION');
  const source = record(value.source, ['kind']);
  if (source.kind !== 'managed') throw new ConnectionModelError('INVALID_CONNECTION');
  const publicConfig = record(value.publicConfig, ['endpoint', 'region', 'useSSL', 'pathStyle', 's3Provider', 'advancedConfig']);
  let s3Provider: string | undefined;
  if (publicConfig.s3Provider !== undefined && publicConfig.s3Provider !== '') {
    const chosen = text(publicConfig.s3Provider);
    if (!VALID_S3_PROVIDERS.has(chosen)) throw new ConnectionModelError('INVALID_CONNECTION');
    s3Provider = chosen;
  }
  const advancedConfig = normalizeAdvancedConfig(publicConfig.advancedConfig);
  const credential = record(value.credentialRef, ['id', 'revision', 'lifetime']);
  if (credential.lifetime !== 'persistent' && credential.lifetime !== 'session') throw new ConnectionModelError('INVALID_CONNECTION');
  const scope = record(value.scopePolicy, ['kind', 'bucket', 'prefix']);
  let scopePolicy: S3ScopePolicy;
  if (scope.kind === 'allAuthorizedBuckets' && scope.bucket === undefined && scope.prefix === undefined) {
    scopePolicy = { kind: 'allAuthorizedBuckets' };
  } else if (scope.kind === 'bucket' && scope.prefix === undefined) {
    scopePolicy = { kind: 'bucket', bucket: text(scope.bucket) };
  } else if (scope.kind === 'prefix') {
    const prefix = text(scope.prefix, true);
    if (!prefix.length) throw new ConnectionModelError('INVALID_CONNECTION');
    scopePolicy = { kind: 'prefix', bucket: text(scope.bucket), prefix };
  } else throw new ConnectionModelError('INVALID_CONNECTION');
  let lockStateSource: ConnectionLockStateSource | undefined;
  if (value.lockStateSource !== undefined) {
    if (value.lockStateSource !== 'default' && value.lockStateSource !== 'legacyReadonly'
      && value.lockStateSource !== 'userConfirmed' && value.lockStateSource !== 'legacyUnknown') {
      throw new ConnectionModelError('INVALID_CONNECTION');
    }
    lockStateSource = value.lockStateSource;
  }
  let reviewFlags: readonly ConnectionReviewFlag[] | undefined;
  if (value.reviewFlags !== undefined) {
    if (!Array.isArray(value.reviewFlags)) throw new ConnectionModelError('INVALID_CONNECTION');
    const seenFlags = new Set<ConnectionReviewFlag>();
    for (const item of value.reviewFlags) {
      if (item !== 'legacyLockReview') throw new ConnectionModelError('INVALID_CONNECTION');
      seenFlags.add(item);
    }
    if (seenFlags.size) reviewFlags = Object.freeze([...seenFlags]);
  }
  const connection: S3StorageConnection = {
    schemaVersion: 1, provider: 's3', id: text(value.id), displayName: text(value.displayName), group: text(value.group, true),
    enabled: flag(value.enabled), configLocked: flag(value.configLocked),
    dataReadOnly: value.dataReadOnly === undefined ? false : flag(value.dataReadOnly),
    ...(lockStateSource === undefined ? {} : { lockStateSource }),
    ...(reviewFlags === undefined ? {} : { reviewFlags }),
    revision: text(value.revision),
    source: Object.freeze({ kind: 'managed' }),
    publicConfig: Object.freeze({ endpoint: endpoint(publicConfig.endpoint), region: text(publicConfig.region, true),
      ...(publicConfig.useSSL === undefined ? {} : { useSSL: flag(publicConfig.useSSL) }),
      ...(publicConfig.pathStyle === undefined ? {} : { pathStyle: flag(publicConfig.pathStyle) }),
      ...(s3Provider === undefined ? {} : { s3Provider }),
      ...(advancedConfig === undefined ? {} : { advancedConfig }),
    }),
    credentialRef: Object.freeze({ id: text(credential.id), revision: text(credential.revision), lifetime: credential.lifetime as CredentialReference['lifetime'] }),
    scopePolicy: Object.freeze(scopePolicy), scopeRevision: text(value.scopeRevision), defaultLocation: null,
  };
  if (value.defaultLocation === null) {
    if (scopePolicy.kind !== 'allAuthorizedBuckets') throw new ConnectionModelError('DEFAULT_LOCATION_OUTSIDE_SCOPE');
  } else if (!isS3LocationAllowed(connection, value.defaultLocation)) {
    throw new ConnectionModelError('DEFAULT_LOCATION_OUTSIDE_SCOPE');
  } else {
    const location = value.defaultLocation;
    return Object.freeze({ ...connection, defaultLocation: Object.freeze({ connectionId: location.connectionId,
      container: location.container, rawPath: location.rawPath, scopeRevision: location.scopeRevision }) });
  }
  return Object.freeze(connection);
}
