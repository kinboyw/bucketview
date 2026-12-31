export const S3_OPS_IPC = Object.freeze({
  createDirectory: 'storage-workbench:s3-create-directory',
  previewDelete: 'storage-workbench:s3-preview-delete',
  executeDelete: 'storage-workbench:s3-execute-delete',
  signReadUrl: 'storage-workbench:s3-sign-read-url',
  headObject: 'storage-workbench:s3-head-object',
  renameObject: 'storage-workbench:s3-rename-object',
  updateObjectMetadata: 'storage-workbench:s3-update-object-metadata',
  putTextObject: 'storage-workbench:s3-put-text-object',
})

export interface S3DeleteTargetItem {
  readonly name: string
  readonly kind: 'file' | 'directory'
}

export interface S3CreateDirectoryRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly parentPrefix: string
  readonly folderName: string
}

export interface S3CreateDirectoryResponse {
  readonly key: string
  readonly prefix: string
}

export interface S3DeletePreviewRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly parentPrefix: string
  readonly targets: readonly S3DeleteTargetItem[]
}

export interface S3DeletePreviewItemView {
  readonly key: string
  readonly size: number
}

export interface S3DeletePreviewResponse {
  readonly deletePreviewId: string
  readonly bucket: string
  readonly totalCount: number
  readonly totalBytes: number
  readonly items: readonly S3DeletePreviewItemView[]
  readonly truncated: boolean
  readonly expiresAt: number
}

export interface S3ExecuteDeleteRequest {
  readonly deletePreviewId: string
  readonly requestId: string
}

export interface S3DeleteFailureView {
  readonly key: string
  readonly code: string
}

export interface S3ExecuteDeleteResponse {
  readonly status: 'succeeded' | 'partial' | 'failed'
  readonly totalCount: number
  readonly deletedCount: number
  readonly failedCount: number
  readonly failures: readonly S3DeleteFailureView[]
  readonly truncatedFailures: boolean
}

export type S3SignDisposition = 'inline' | 'attachment'

export interface S3SignReadUrlRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly key: string
  readonly expiresInSeconds?: number
  readonly disposition?: S3SignDisposition
  readonly responseContentType?: 'auto' | 'omit'
}

export interface S3SignReadUrlResponse {
  readonly url: string
  readonly expiresAt: number
  readonly expiresInSeconds: number
  readonly disposition: S3SignDisposition
}

export interface S3HeadObjectRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly key: string
}

export interface S3HeadObjectResponse {
  readonly bucket: string
  readonly key: string
  readonly size: number
  readonly lastModified: string
  readonly contentType: string
  readonly cacheControl?: string
  readonly eTag: string
  readonly storageClass: string
  readonly metadata: Readonly<Record<string, string>>
  readonly parentPrefix?: string
}

export interface S3UpdateObjectMetadataRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly key: string
  readonly expectedETag?: string
  readonly contentType?: string
  readonly cacheControl?: string
  readonly metadata?: Readonly<Record<string, string>>
}

export interface S3PutTextObjectRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly key: string
  readonly content: string
  readonly expectedETag: string
  readonly contentType?: string
}

export interface S3PutTextObjectResponse {
  readonly bucket: string
  readonly key: string
  readonly size: number
  readonly eTag: string
  readonly parentPrefix: string
}

export interface S3RenameObjectRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly bucket: string
  readonly sourceKey: string
  readonly newName: string
}

export interface S3RenameObjectResponse {
  readonly bucket: string
  readonly sourceKey: string
  readonly targetKey: string
  readonly parentPrefix: string
}

export type S3OpsResult<Value> =
  | { readonly success: true; readonly value: Value }
  | { readonly success: false; readonly error: string }

export interface S3OpsBridge {
  createDirectory(request: S3CreateDirectoryRequest): Promise<S3OpsResult<S3CreateDirectoryResponse>>
  previewDelete(request: S3DeletePreviewRequest): Promise<S3OpsResult<S3DeletePreviewResponse>>
  executeDelete(request: S3ExecuteDeleteRequest): Promise<S3OpsResult<S3ExecuteDeleteResponse>>
  signReadUrl(request: S3SignReadUrlRequest): Promise<S3OpsResult<S3SignReadUrlResponse>>
  headObject(request: S3HeadObjectRequest): Promise<S3OpsResult<S3HeadObjectResponse>>
  renameObject(request: S3RenameObjectRequest): Promise<S3OpsResult<S3RenameObjectResponse>>
  updateObjectMetadata(request: S3UpdateObjectMetadataRequest): Promise<S3OpsResult<S3HeadObjectResponse>>
  putTextObject(request: S3PutTextObjectRequest): Promise<S3OpsResult<S3PutTextObjectResponse>>
}

declare global {
  interface Window { workbenchS3Ops: S3OpsBridge }
}
