import type { S3StorageConnection } from '../common/storage-connection';
import type { WorkbenchPane } from './types';

export interface EndpointCapabilityInput {
  readonly endpointRef: WorkbenchPane['endpointRef'];
  readonly connection?: S3StorageConnection;
  readonly bucket?: string;
}

export interface EndpointCapabilities {
  readonly isConnection: boolean;
  readonly isS3: boolean;
  readonly isLocal: boolean;
  readonly inBucket: boolean;
  readonly isVirtualRoot: boolean;
  readonly canReadObjects: boolean;
  readonly canWriteObjects: boolean;
  readonly canMutateBucket: boolean;
  readonly supportsPresignedShare: boolean;
  readonly supportsObjectKeyCopy: boolean;
  readonly supportsObjectHeadMetadata: boolean;
  readonly supportsObjectRename: boolean;
  readonly supportsBucketMount: boolean;
}

/**
 * Derive protocol-gated workbench capabilities from the active endpoint and
 * connection provider. S3-only actions require `connection.provider === 's3'`
 * so future remote protocols remain isolated by capability rather than endpointRef.
 */
export function resolveEndpointCapabilities(input: EndpointCapabilityInput): EndpointCapabilities {
  const isConnection = input.endpointRef.kind === 'connection';
  const isLocal = input.endpointRef.kind === 'localRoot';
  const isS3 = isConnection && input.connection?.provider === 's3';
  const inBucket = isConnection && Boolean(input.bucket);
  const isVirtualRoot = isConnection && !inBucket;
  const enabled = Boolean(input.connection?.enabled);
  const canReadObjects = isS3 && enabled;
  const canWriteObjects = isS3 && enabled && !input.connection?.dataReadOnly;
  const canMutateBucket = canWriteObjects && inBucket;

  return Object.freeze({
    isConnection,
    isS3,
    isLocal,
    inBucket,
    isVirtualRoot,
    canReadObjects,
    canWriteObjects,
    canMutateBucket,
    supportsPresignedShare: isS3,
    supportsObjectKeyCopy: isS3,
    supportsObjectHeadMetadata: isS3,
    supportsObjectRename: isS3,
    supportsBucketMount: isS3,
  });
}
