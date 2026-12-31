# Quick Transfer, Sync/Move Safety, Task Definitions, and S3 Advanced Config Specification

Version: 0.1
Date: 2026-12-13
Status: Proposed for user review before implementation

This document uses ASD-STE100 structural rules.
All sentences use active voice, simple tenses, and one instruction per sentence.
This document does not use semicolons.
Code identifiers keep their exact repository names.
This document does not claim official ASD dictionary compliance.

Related identifiers: REQ-080, REQ-081, REQ-082, REQ-083, DS-11, DS-16, WP-26, AT-131, AT-132, AT-133, AT-134, AT-135.

## DS-19 Quick Transfer, Task Reuse, and S3 Catalog Wiring Contract

### 1. Quick Upload, Download, and Session Local Grants

1. The main process extends `LocalRootRegistry` with an in-memory `SessionLocalGrant` store.
2. When a user picks files, picks a folder, or drops local paths in `StorageView`, the renderer passes the selection to a guarded main-process IPC handler.
3. The main process resolves `realpath` for each selected path and rejects UNC paths, missing targets, and system root drives.
4. For upload actions, the main process issues a read-only `SessionLocalGrant` bound to the selected files or directory.
5. For download actions, the main process issues a write-enabled `SessionLocalGrant` bound to the selected destination directory.
6. A `SessionLocalGrant` applies only to the active desktop session and clears when the application exits.
7. A `SessionLocalGrant` does not modify the persisted `LocalRootRegistry` whitelist in `local-roots.json`.
8. All quick upload and quick download actions route into `runHandlers.preview` and `runHandlers.start` through the same SQLite run store.
9. The new workbench never calls legacy `window.storage` upload or download queues.

### 2. Move, Sync Safety Gates, and Transfer Options

1. `CopyExecutionSpec` evolves to `TransferExecutionSpec` (`schemaVersion: 2`) supporting `operation` values `'copy'`, `'move'`, and `'sync'`.
2. Each `TransferExecutionSpec` adds validated `options` (`transfers`, `bwlimitKbps`, `conflictPolicy`, and `emptySourceSyncBlocked`).
3. `transfers` accepts integers from `1` to `16`.
4. `bwlimitKbps` accepts `null` or integers from `64` to `1048576`.
5. `conflictPolicy` accepts `'overwrite'`, `'skipExisting'`, or `'updateNewer'`.
6. When `operation` is `'sync'` or `'move'`, `createCopyExecutionSpec` rejects `local <-> local` requests and identical or overlapping prefixes.
7. `buildPreview` runs rclone dry-run and item classification to label added, updated, skipped, and deleted items inside `PreviewPlan`.
8. If `operation` is `'sync'` and the resolved source file count is `0`, `buildPreview` flags `emptySourceBlocked: true` and blocks approval submission.
9. `CopyWorkbenchView` displays separate counts and warning rows for items that `'move'` or `'sync'` will delete.
10. Requiring delete or source-removal consent prevents silent destructive execution.

### 3. Durable Task Definitions and Policy Presets

1. `DurableCopyStore` upgrades its SQLite schema (`SCHEMA_VERSION = 4`) to store `task_definitions` and `policy_presets`.
2. Each `TaskDefinition` stores `definitionId`, `actorId`, `name`, `operation`, endpoint descriptors (`connectionId` or `localRootId`), `selection`, `verification`, `options`, and `revision`.
3. `DurableCopyStore` rejects any `TaskDefinition` or preset payload that contains credentials, tokens, or `SessionLocalGrant` paths.
4. Saving or editing a `TaskDefinition` never starts a transfer automatically.
5. When a user runs a saved `TaskDefinition`, the main process resolves live connections, live credentials, and live scope grants before building a fresh `PreviewPlan`.
6. The main process records `origin: 'savedDefinition'`, `definitionId`, and `definitionRevision` on the accepted `JobRun` inside `job_runs`.
7. `TransferDrawer` and the task center let users inspect saved definitions, rerun historical specs as fresh drafts, and manage policy presets.

### 4. Capability-Gated S3 Catalog and Credential Rotation Wiring

1. `ConnectionRepository` upgrades connection records to store optional `s3Provider` and allowlisted `advancedConfig` fields alongside `publicConfig`.
2. Only allowlisted fields verified against fixed `rclone v1.74.1` rules pass into AWS SDK clients and `SpecCompiler` inline S3 configurations.
3. Unverified network, proxy, custom TLS, and external IAM fields stay locked with explicit capability labels in `SettingsDialog`.
4. Selecting a provider template in `SettingsDialog` updates only unset fields and preserves explicit user values.
5. `SettingsDialog` exposes real `workbenchCredentials` create, rename, selective-connection `rotate`, and delete actions with active-run validation.
6. Every credential rotation revokes stale browse sessions and requires a fresh copy preview before starting new transfers.
