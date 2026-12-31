# Storage Workbench: Default Lock, Controlled Unlock, History, Legacy Repair, and Bulk Validation

Links: REQ-084, REQ-085, REQ-086, REQ-087, REQ-088, MOD-02, MOD-03, MOD-06, MOD-07, MOD-12, DS-16, DS-18, DS-19, WP-27. Acceptance: AT-136 to AT-142.

## DS-20 Permission Lock, Controlled Unlock, History, Legacy Repair, and Bulk Contract

## 1. Permission Separation: Config Lock and Data Read-Only

This specification splits configuration protection from object data permissions on every `StorageConnection`.

1. New connections and saved connections set `configLocked` to `true` by default.
2. `configLocked` prevents accidental edits to connection metadata, `credentialRef` bindings, deletion, and history restore.
3. `configLocked` does not block S3 browsing, read preview, file upload, folder creation, object deletion, `copy`, `move`, or `sync`.
4. A separate boolean field `dataReadOnly` controls object writes on that connection in the main process and UI.
5. Main-process services enforce the same permission rule in `trustedCopyContext`, `S3ObjectOperationService`, `run-handler`, `task-handler`, and `copy-spec`.
6. Effective write access requires `enabled === true`, `dataReadOnly !== true`, a writable `scopePolicy` grant, and cloud IAM permission.
7. A connection with `dataReadOnly: true` permits reading, listing, signed read URLs, and source `copy` operations.
8. A connection with `dataReadOnly: true` rejects uploads, directory creation, object deletion, `move` as source, and write targets.
9. Unlocking `configLocked` never clears `dataReadOnly`, changes `scopePolicy`, changes `enabled`, or grants cloud IAM permissions.
10. Renderer IPC payloads cannot override `dataReadOnly`, `configLocked`, or `scopePolicy` decisions.
11. Changing `dataReadOnly` from `true` to `false` requires an active `'data-permission'` authorization and explicit UI confirmation.
12. Read-only sources with non-removable upstream contracts retain `lockStateSource: 'legacyReadonly'` and block writable promotion.

### Migration Mapping for Existing Connections

| Source State | Resulting configLocked | Resulting dataReadOnly | Review State |
| --- | --- | --- | --- |
| Legacy `readonly: true` import | `true` | `true` | `legacyReadonly` source |
| Schema v2 `configLocked: true` (unknown origin) | `true` | `true` | Tagged `legacyLockReview` |
| Schema v2 `configLocked: false` | `true` | `false` | Cleared |
| Newly created connection (default save) | `true` | `false` | Cleared |

## 2. Controlled Configuration Unlock

Configuration unlock prevents accidental edits and uses user intent confirmation, not OS identity authentication.

1. The system does not treat typing a connection name, `accessKeyId` digits, or `safeStorage` calls as identity proof.
2. Future OS user authentication requires a dedicated platform prompt feature that is separate from this intent confirmation gate.
3. Before creating a challenge, the main process enforces `createMainFrameGuard` on the active main window.
4. `requestChallenge` creates a memory-only `EditChallenge` bound to `connectionId`, `expectedRevision`, `windowId`, `purpose`, and random `nonce`.
5. Valid `purpose` values are `'edit'`, `'delete'`, `'restore'`, `'data-permission'`, and `'credential-change'`.
6. Challenges and tokens never persist to disk, `localStorage`, diagnostic files, or `ConnectionHistory`.
7. Canceling the prompt, closing the window, or restarting the application deletes all active challenges and authorizations.
8. To pass the challenge, the user types the trimmed current `displayName` of the target connection.
9. `confirmChallenge` issues an unforgeable `EditAuthorization` token with a 5-minute TTL for `'edit'` (consumed on save) and single-use consumption for other purposes.
10. Direct `setLocked(false)` calls without a valid main-process `EditAuthorization` fail with `UNLOCK_AUTHORIZATION_REQUIRED`.
11. Stale `expectedRevision`, wrong window, wrong `connectionId`, wrong `purpose`, expired TTL, or token replay fail closed.
12. Opening an edit dialog never writes `configLocked: false` to disk before the user submits changes.
13. Saving connection edits checks both `EditAuthorization` and `expectedRevision`, writes `configLocked: true`, and consumes the token.
14. Successful configuration commits increment `revision`, revoke active S3 browse sessions, and invalidate stale preview or delete tokens.
15. Failed commits or failed persistence writes leave disk state, revision numbers, browse sessions, and preview tokens unchanged.
16. Active running `JobRun` jobs continue with their accepted snapshot or abort contract, while saved `TaskDefinition` reruns reload current connections.

## 3. Schema v3 Atomic History and Tombstones

`workbench-connections.json` upgrades from `schemaVersion: 2` to `schemaVersion: 3` inside one atomic temp-file rename transaction.

1. Before migrating `v1` or `v2` store files, the main process writes an encrypted `.v1.backup.json` or `.v2.backup.json` file.
2. Backup files contain only encrypted envelopes and public metadata, never plaintext secrets.
3. Persistence raises the store size limit from 1 MiB to 4 MiB so bounded history fits inside one atomic commit.
4. `connectionHistory` keeps an immutable list capped at the latest 20 entries per `connectionId`.
5. Initial `v1` or `v2` migration appends one baseline `HistoryEntry` with `action: 'migrate'` for each connection.
6. Every committed mutation records `historyId`, `connectionId`, `revision`, `timestamp`, `action`, and a sanitized public snapshot.
7. Recorded actions are `'create'`, `'edit'`, `'import-name-repair'`, `'provider-change'`, `'advanced-change'`, `'credential-rotate'`, `'data-permission-change'`, `'restore'`, `'delete'`, and `'migrate'`.
8. Snapshot payloads include `displayName`, `group`, `enabled`, `configLocked`, `dataReadOnly`, `lockStateSource`, `s3`, `s3Provider`, `advancedConfig`, `scopePolicy`, `defaultLocation`, `credentialRef`, and `encryptionCredentialRef`.
9. Snapshot payloads exclude plaintext credentials, `SessionLocalGrant` paths, raw `rclone` config text, challenges, and authorization tokens.
10. Restoring a history snapshot (`action: 'restore'`) requires a `'restore'` authorization and the live `expectedRevision`.
11. History restore applies the chosen snapshot values onto the current entry, creates a new incremented `revision`, and sets `configLocked: true`.
12. Deleting a connection moves its snapshot and history into `tombstones`, capped at the latest 20 deleted connections.
13. Tombstone restore (`action: 'restore'`) preserves the original `connectionId`, generates a new `revision`, and sets `configLocked: true`.
14. Users can permanently purge any entry from `tombstones` with a `'delete'` authorization.
15. Live connection and active lease credential references still block credential deletion with `CREDENTIAL_IN_USE` or `CREDENTIAL_LEASE_ACTIVE`.
16. If only `connectionHistory` or `tombstones` reference a credential, deletion requires explicit confirmation and marks affected entries `unrecoverable`.
17. Restoring a history or tombstone entry marked `unrecoverable` fails until the user picks an active valid credential.
18. Selective credential rotation updates target connections, increments revisions, appends `credential-rotate` history, and rotates credentials in one atomic commit.

## 4. Legacy Display Name Import Repair and Controlled Repair

Legacy connections stored user-given labels inside `item.id` (`electron/preload/types.d.ts`).

1. `scanLegacyCandidates` resolves legacy names by picking the first non-empty trimmed value from `displayName`, `name`, `id`, `bucket`, and `endpoint`.
2. Legacy `item.id` informs only `displayName` selection and never overwrites the new stable `connectionId`.
3. Startup does not silently mutate already migrated `displayName` fields.
4. Settings provides a **Migration and Repair** entry (`扫描 -> 预览 -> 确认 -> 原子提交`) inside the main process.
5. Candidate matching compares normalized `endpoint` (retaining host, port, scheme, path, and `forcePathStyle`), `scopePolicy`, and `accessKeyId`.
6. Match diagnostics mask `accessKeyId` and never write secrets or raw Local Storage files to logs.
7. Only unique 1-to-1 matches whose current `displayName` equals a known fallback pattern become pre-selected `autoSafe` candidates.
8. Ambiguous matches, user-edited names, unverified entries, or stale revisions report clear reasons and stay unselected by default.
9. Batch commit checks `expectedRevision` for every selected item before writing any change.
10. Batch commit updates only `displayName`, `revision`, and a `HistoryEntry` (`action: 'import-name-repair'`).
11. `import-name-repair` leaves sealed credential ciphertext envelopes, `credentialRef`, `scopePolicy`, `enabled`, `configLocked`, and `dataReadOnly` unchanged.
12. If one selected connection fails revision validation, the entire batch fails cleanly with zero partial writes.

## 5. WP-27-C: Isolated Bulk Migration, 10k/1k Boundedness, and Diagnostic Export

1. Bulk S3 verification runs in WSL Docker (`Ubuntu-20.04`) using a unique `runUuid` for container, network, and temp directories.
2. MinIO test containers use a pinned release tag and image digest (recorded in evidence), never `latest`.
3. Test MinIO containers bind only to `127.0.0.1` free high ports with per-run random credentials and never touch `10.200.20.120:9000`.
4. The isolated test fixture includes at least two buckets on one instance plus a second MinIO container for cross-endpoint S3 copy.
5. The test dataset contains at least 1,000 objects, including 0-byte files, multipart objects above threshold, Unicode names, nested prefixes, collisions, and out-of-scope canary objects.
6. Content validation compares file sizes and independent SHA-256 manifests because multipart ETags are not MD5 hashes.
7. `copy` keeps unchanged source objects. `move` deletes source objects only after target writes finish. `sync` deletes extra target objects inside scope after preview approval.
8. Fault tests cover conflict modes (`overwrite`, `skipExisting`, `updateNewer`), `transfers`, `bwlimitKbps`, mid-flight cancel plus restart, container restart recovery, `SessionLocalGrant` expiry, revision updates, partial failures, and symlink or root-escape rejection.
9. Cleanup deletes only containers, volumes, networks, and temp folders owned by `runUuid` after saving the redacted report. A `--keep-on-fail` flag preserves failed runs, and scripts never call `docker system prune`.
10. Listing views and `TransferDrawer` keep bounded renderer memory across 10,000+ S3 objects and 1,000+ `JobRun` records through paginated queries.
11. Verification records `listMs`, `previewMs`, `executeMs`, and `verifyMs` timings. Paginated list and run queries target 100 ms or less per page.
12. Minimal WP-22 diagnostic export writes a redacted JSON summary (`runId`, versions, status, error class, counts, and timings). Exports include zero secrets, zero raw `rclone` configuration, and zero unmasked paths.
