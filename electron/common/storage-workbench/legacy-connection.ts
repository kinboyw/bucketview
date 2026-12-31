import { ConnectionModelError, createS3StorageConnection } from '../../../src/common/storage-connection';
import type { CredentialReference, S3StorageConnection } from '../../../src/common/storage-connection';

export interface LegacyConnectionBinding {
  readonly connectionId: string;
  readonly credentialRef: CredentialReference;
  readonly connectionRevision: string;
  readonly scopeRevision: string;
}

export type LegacyConnectionAdaptation = Readonly<{ status: 'adapted'; connection: S3StorageConnection }>
  | Readonly<{ status: 'review-required'; code: string }>;

export function adaptLegacyS3Connection(input: unknown, binding?: LegacyConnectionBinding): LegacyConnectionAdaptation {
  const review = (code: string): LegacyConnectionAdaptation => Object.freeze({ status: 'review-required', code });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return review('INVALID_LEGACY_CONNECTION');
  const legacy = input as Record<string, unknown>;
  if (typeof legacy.id !== 'string' || !legacy.id.trim()) return review('INVALID_LEGACY_CONNECTION');
  if (!binding) return review('CREDENTIAL_BINDING_REQUIRED');
  if (binding.connectionId !== legacy.id) return review('CREDENTIAL_BINDING_MISMATCH');
  for (const key of ['bucket', 'pathPrefix', 'group']) {
    if (legacy[key] !== undefined && typeof legacy[key] !== 'string') return review('INVALID_LEGACY_CONNECTION');
  }
  for (const key of ['enabled', 'readonly', 'temporary', 'useSSL', 'pathStyle']) {
    if (legacy[key] !== undefined && typeof legacy[key] !== 'boolean') return review('INVALID_LEGACY_CONNECTION');
  }
  if (legacy.pathPrefix && !legacy.bucket) return review('PREFIX_WITHOUT_BUCKET');
  if (typeof legacy.pathPrefix === 'string' && /^\/|\/$/.test(legacy.pathPrefix)) return review('LEGACY_PREFIX_REQUIRES_REVIEW');
  const lifetime = legacy.temporary === true ? 'session' : 'persistent';
  if (!binding.credentialRef || binding.credentialRef.lifetime !== lifetime) return review('CREDENTIAL_LIFETIME_MISMATCH');
  try {
    const bucket = typeof legacy.bucket === 'string' ? legacy.bucket : '';
    const prefix = typeof legacy.pathPrefix === 'string' ? legacy.pathPrefix : '';
    const isLegacyReadonly = legacy.readonly === true;
    const connection = createS3StorageConnection({
      schemaVersion: 1, provider: 's3', id: legacy.id, displayName: legacy.id, group: legacy.group ?? '',
      enabled: legacy.enabled ?? true, configLocked: true,
      dataReadOnly: isLegacyReadonly,
      lockStateSource: isLegacyReadonly ? 'legacyReadonly' : 'default',
      revision: binding.connectionRevision, source: { kind: 'managed' },
      publicConfig: { endpoint: legacy.endpoint, region: legacy.region, useSSL: legacy.useSSL, pathStyle: legacy.pathStyle },
      credentialRef: binding.credentialRef, scopeRevision: binding.scopeRevision,
      scopePolicy: !bucket ? { kind: 'allAuthorizedBuckets' }
        : !prefix ? { kind: 'bucket', bucket } : { kind: 'prefix', bucket, prefix },
      defaultLocation: bucket ? { connectionId: legacy.id, container: bucket, rawPath: prefix, scopeRevision: binding.scopeRevision } : null,
    });
    return Object.freeze({ status: 'adapted', connection });
  } catch (error) {
    return review(error instanceof ConnectionModelError ? error.code : 'INVALID_LEGACY_CONNECTION');
  }
}
