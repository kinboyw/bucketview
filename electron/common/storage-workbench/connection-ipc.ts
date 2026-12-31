import type {
  ConnectionLockStateSource,
  ConnectionReviewFlag,
  CredentialReference,
  S3LocationReference,
  S3ScopePolicy,
  S3StorageConnection,
} from '../../../src/common/storage-connection'

export const CONNECTION_IPC = Object.freeze({
  save: 'storage-workbench:save-connection',
  remove: 'storage-workbench:delete-connection',
  lock: 'storage-workbench:lock-connection',
  setLocked: 'storage-workbench:set-connection-locked',
  requestChallenge: 'storage-workbench:request-connection-challenge',
  confirmChallenge: 'storage-workbench:confirm-connection-challenge',
  cancelChallenge: 'storage-workbench:cancel-connection-challenge',
  history: 'storage-workbench:list-connection-history',
  restoreHistory: 'storage-workbench:restore-connection-history',
  tombstones: 'storage-workbench:list-connection-tombstones',
  restoreTombstone: 'storage-workbench:restore-connection-tombstone',
  purgeTombstone: 'storage-workbench:purge-connection-tombstone',
  previewNameRepair: 'storage-workbench:preview-legacy-name-repair',
  applyNameRepair: 'storage-workbench:apply-legacy-name-repair',
  testConnection: 'storage-workbench:test-connection',
  clearReviewFlag: 'storage-workbench:clear-connection-review-flag',
  listBuckets: 'storage-workbench:list-connection-buckets',
  listGroups: 'storage-workbench:list-connection-groups',
  upsertGroup: 'storage-workbench:upsert-connection-group',
  deleteGroup: 'storage-workbench:delete-connection-group',
  setGroup: 'storage-workbench:set-connection-group',
})
export const CREDENTIAL_IPC = Object.freeze({ list: 'storage-workbench:list-credentials',
  create: 'storage-workbench:create-credential', rename: 'storage-workbench:rename-credential',
  rotate: 'storage-workbench:rotate-credential', remove: 'storage-workbench:delete-credential' })

export type ConnectionUnlockPurpose = 'edit' | 'delete' | 'restore' | 'data-permission' | 'credential-change'

export type ConnectionHistoryAction =
  | 'create'
  | 'edit'
  | 'import-name-repair'
  | 'provider-change'
  | 'advanced-change'
  | 'credential-rotate'
  | 'data-permission-change'
  | 'restore'
  | 'delete'
  | 'migrate'

export interface CredentialSummary {
  readonly id: string
  readonly label: string
  readonly revision: string
  readonly metadataRevision: string
  readonly lifetime: 'session' | 'persistent'
  readonly maskedIdentity: string
  readonly connectionIds: readonly string[]
  readonly historyReferenceCount?: number
  readonly tombstoneReferenceCount?: number
}

export interface ConnectionHistorySnapshot {
  readonly id: string
  readonly displayName: string
  readonly group: string
  readonly enabled: boolean
  readonly configLocked: boolean
  readonly dataReadOnly: boolean
  readonly lockStateSource: ConnectionLockStateSource
  readonly reviewFlags?: readonly ConnectionReviewFlag[]
  readonly publicConfig: S3StorageConnection['publicConfig']
  readonly credentialRef: CredentialReference
  readonly scopePolicy: S3ScopePolicy
  readonly scopeRevision: string
  readonly defaultLocation: S3LocationReference | null
}

export interface ConnectionHistoryEntry {
  readonly historyId: string
  readonly connectionId: string
  readonly revision: string
  readonly timestamp: string
  readonly action: ConnectionHistoryAction
  readonly summary: string
  readonly snapshot: ConnectionHistorySnapshot
  readonly credentialStatus?: 'active' | 'deleted'
  readonly unrecoverableReason?: string
}

export interface ConnectionTombstoneEntry {
  readonly connectionId: string
  readonly displayName: string
  readonly group: string
  readonly deletedAt: string
  readonly finalRevision: string
  readonly snapshot: ConnectionHistorySnapshot
  readonly history: readonly ConnectionHistoryEntry[]
  readonly credentialStatus?: 'active' | 'deleted'
  readonly unrecoverableReason?: string
}

export interface ConnectionUnlockChallenge {
  readonly challengeId: string
  readonly connectionId: string
  readonly expectedRevision: string
  readonly purpose: ConnectionUnlockPurpose
  readonly expiresAt: number
}

export interface ConnectionEditAuthorization {
  readonly authorizationToken: string
  readonly connectionId: string
  readonly expectedRevision: string
  readonly purpose: ConnectionUnlockPurpose
  readonly expiresAt: number
}

export interface LegacyNameCandidate {
  readonly legacyKey: string
  readonly candidateDisplayName: string
  readonly endpoint: string
  readonly useSSL?: boolean
  readonly pathStyle?: boolean
  readonly bucket?: string
  readonly pathPrefix?: string
  readonly accessKeyId: string
  readonly readonly?: boolean
}

export type LegacyNameRepairMatchStatus = 'autoSafe' | 'alreadyNamed' | 'ambiguous' | 'userRenamed' | 'unmatched'

export interface LegacyNameRepairPreviewItem {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly currentDisplayName: string
  readonly proposedDisplayName: string | null
  readonly configLocked: boolean
  readonly dataReadOnly: boolean
  readonly endpointLabel: string
  readonly scopeLabel: string
  readonly status: LegacyNameRepairMatchStatus
  readonly defaultSelected: boolean
  readonly reason: string
}

export interface CommitNameRepairRequest {
  readonly updates: readonly {
    readonly connectionId: string
    readonly expectedRevision: string
    readonly newDisplayName: string
  }[]
}

export interface CommitNameRepairResult {
  readonly updatedConnections: readonly S3StorageConnection[]
  readonly updatedCount: number
}

export interface ConnectionTestRequest {
  readonly connectionId: string
  readonly expectedRevision?: string
}

export interface ConnectionTestResult {
  readonly ok: boolean
  readonly reachable: boolean
  readonly accessMode: 'readProbeOnly'
  readonly scopeKind: S3ScopePolicy['kind']
  readonly checkedAt: string
  readonly latencyMs: number
  readonly summary: string
  readonly errorCode: string | null
}

export interface ClearReviewFlagRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly flag: ConnectionReviewFlag
}

export const CONNECTION_GROUP_COLOR_IDS = [
  'slate', 'blue', 'emerald', 'amber', 'rose', 'violet', 'cyan', 'orange',
] as const

export type ConnectionGroupColorId = typeof CONNECTION_GROUP_COLOR_IDS[number]

export interface ConnectionGroupEntry {
  readonly name: string
  readonly colorId: ConnectionGroupColorId
  readonly order: number
}

export interface UpsertConnectionGroupRequest {
  readonly name: string
  readonly previousName?: string
  readonly colorId?: ConnectionGroupColorId
  readonly order?: number
}

export interface DeleteConnectionGroupRequest {
  readonly name: string
  readonly reassignTo?: string
}

export interface SetConnectionGroupRequest {
  readonly connectionId: string
  readonly expectedRevision: string
  readonly group: string
  readonly colorId?: ConnectionGroupColorId
}

export interface ListBucketsRequest {
  readonly connectionId?: string
  readonly expectedRevision?: string
  readonly publicConfig?: S3StorageConnection['publicConfig']
  readonly credentialSelection?: { readonly id: string; readonly revision: string }
  readonly credentials?: { readonly accessKeyId: string; readonly accessKeySecret: string }
}

export interface ListBucketsResult {
  readonly ok: boolean
  readonly buckets: readonly string[]
  readonly source: 'saved' | 'credential' | 'inline'
  readonly summary: string
  readonly errorCode: string | null
}

export interface SaveConnectionRequest {
  readonly connectionId: string | null
  readonly expectedRevision: string | null
  readonly displayName: string
  readonly group: string
  readonly enabled: boolean
  readonly configLocked?: boolean
  readonly dataReadOnly?: boolean
  readonly lockStateSource?: ConnectionLockStateSource
  readonly authorizationToken?: string
  readonly confirmDataWritePromotion?: boolean
  readonly publicConfig: S3StorageConnection['publicConfig']
  readonly scopePolicy: S3ScopePolicy
  readonly defaultLocation: { readonly container: string; readonly rawPath: string } | null
  readonly lifetime: 'session' | 'persistent'
  readonly credentials?: { readonly accessKeyId: string; readonly accessKeySecret: string }
  readonly credentialSelection?: { readonly id: string; readonly revision: string }
}

export interface ConnectionBridge {
  save(request: SaveConnectionRequest): Promise<S3StorageConnection>
  remove(request: { readonly connectionId: string; readonly expectedRevision: string; readonly authorizationToken?: string }): Promise<void>
  lock(request: { readonly connectionId: string; readonly expectedRevision: string }): Promise<S3StorageConnection>
  setLocked(request: { readonly connectionId: string; readonly expectedRevision: string; readonly configLocked: boolean; readonly authorizationToken?: string }): Promise<S3StorageConnection>
  requestChallenge(request: { readonly connectionId: string; readonly expectedRevision: string; readonly purpose: ConnectionUnlockPurpose }): Promise<ConnectionUnlockChallenge>
  confirmChallenge(request: { readonly challengeId: string; readonly typedDisplayName: string }): Promise<ConnectionEditAuthorization>
  cancelChallenge(request: { readonly challengeId?: string; readonly authorizationToken?: string }): Promise<void>
  history(request: { readonly connectionId: string }): Promise<readonly ConnectionHistoryEntry[]>
  restoreHistory(request: {
    readonly connectionId: string
    readonly expectedRevision: string
    readonly historyId: string
    readonly authorizationToken: string
    readonly dataPermissionAuthorizationToken?: string
    readonly confirmDataWritePromotion?: boolean
    readonly replacementCredentialSelection?: { readonly id: string; readonly revision: string }
  }): Promise<S3StorageConnection>
  tombstones(): Promise<readonly ConnectionTombstoneEntry[]>
  restoreTombstone(request: {
    readonly connectionId: string
    readonly finalRevision: string
    readonly authorizationToken: string
    readonly replacementCredentialSelection?: { readonly id: string; readonly revision: string }
  }): Promise<S3StorageConnection>
  purgeTombstone(request: { readonly connectionId: string; readonly finalRevision: string; readonly authorizationToken: string }): Promise<void>
  previewNameRepair(request: { readonly candidates: readonly LegacyNameCandidate[] }): Promise<readonly LegacyNameRepairPreviewItem[]>
  applyNameRepair(request: CommitNameRepairRequest): Promise<CommitNameRepairResult>
  testConnection(request: ConnectionTestRequest): Promise<ConnectionTestResult>
  clearReviewFlag(request: ClearReviewFlagRequest): Promise<S3StorageConnection>
  listBuckets(request: ListBucketsRequest): Promise<ListBucketsResult>
  listGroups(): Promise<readonly ConnectionGroupEntry[]>
  upsertGroup(request: UpsertConnectionGroupRequest): Promise<{ readonly groups: readonly ConnectionGroupEntry[]; readonly updatedConnections: readonly S3StorageConnection[] }>
  deleteGroup(request: DeleteConnectionGroupRequest): Promise<{ readonly groups: readonly ConnectionGroupEntry[]; readonly updatedConnections: readonly S3StorageConnection[] }>
  setGroup(request: SetConnectionGroupRequest): Promise<{ readonly connection: S3StorageConnection; readonly groups: readonly ConnectionGroupEntry[] }>
}

export interface CredentialBridge {
  list(): Promise<readonly CredentialSummary[]>
  create(request: { label: string; lifetime: 'session' | 'persistent'; credentials: {
    accessKeyId: string; accessKeySecret: string } }): Promise<CredentialSummary>
  rename(request: { id: string; expectedMetadataRevision: string; label: string }): Promise<CredentialSummary>
  rotate(request: { id: string; expectedRevision: string; credentials: { accessKeyId: string; accessKeySecret: string };
    connections: readonly { id: string; expectedRevision: string; authorizationToken?: string }[] }): Promise<CredentialSummary>
  remove(request: { id: string; expectedMetadataRevision: string; confirmHistoryRemoval?: boolean }): Promise<void>
}

declare global {
  interface Window { workbenchConnections: ConnectionBridge; workbenchCredentials: CredentialBridge }
}
