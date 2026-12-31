# Storage Workbench: Windows Mount Fix, Folder Drop Upload, Bucket Autocomplete, and Sidebar Connection Groups

Links: REQ-093, REQ-094, REQ-095, REQ-096, MOD-01, MOD-02, MOD-03, MOD-05, MOD-08, DS-03, DS-09, DS-11, DS-16, DS-19, DS-20, DS-21, WP-29. Acceptance: AT-147 to AT-150.

## DS-22 Controlled Windows Mount Fix, Folder Drop Upload, Bucket Fuzzy Selector, and Group Metadata

## 1. Controlled Windows Mount Config Isolation and Failure Diagnostics

`MountService` must start `rclone mount` without writing secrets or passing invalid Windows null paths, and must report explicit startup failures.

1. `MountService` does not pass `os.devNull` (`\\.\nul` on Windows) to `rclone --config`.
2. Before starting `rclone mount`, `MountService` creates an empty private placeholder file in `workbench-mount-runtime`. It sets `--config` and `RCLONE_CONFIG` to that file.
3. `MountService` passes S3 credentials, endpoints, regions, and addressing flags strictly through `RCLONE_CONFIG_BVMOUNT_*` environment variables.
4. `MountService` monitors process exit synchronously during the startup probe window.
5. If `rclone mount` exits early or fails readiness checks, `MountService` stops polling immediately. It extracts redacted `ERROR` and `CRITICAL` lines from the runtime log into `statusNote` and the IPC error.
6. The log summary never includes secrets, access keys, or inline credentials.

## 2. Drag-and-Drop Folder Upload and Target Row Highlighting

Users can drop folders, files, or mixed items onto the S3 file view, folder rows, or virtual bucket rows. The workbench keeps dropped folder names under the target prefix.

1. `FileContentView` binds `dragenter`, `dragover`, `dragleave`, and `drop` handlers across the entire list viewport and empty state.
2. When a user drags local items over an S3 pane, the UI highlights the hovered directory row, bucket row, or current directory container.
3. If the user drops onto a virtual S3 root outside any bucket row, the UI keeps the target unchanged. It shows a message asking the user to select or drop onto a bucket.
4. If the user drops onto a directory row or bucket row, `FileContentView` resolves the exact bucket and prefix for that row before requesting authorization.
5. `LocalRootRegistry.authorizeSessionPaths` accepts single folders, multiple folders, files, and mixed items under one parent directory. This includes direct children of a drive root such as `D:\FolderA`.
6. When `authorizeSessionPaths` authorizes one folder such as `D:\Work\Assets`, it sets `basePath` to `D:\Work`. It stores `selection: { kind: 'items', items: [{ name: 'Assets', kind: 'directory' }] }`.
7. When compiling that session grant, `SpecCompiler` preserves the outer folder name (`Assets/...`) inside the target S3 prefix instead of flattening files into the directory.
8. If `webUtils.getPathForFile` yields no paths, the UI notifies the user cleanly and creates no empty session grants.

## 3. Auto-Listed Bucket Fuzzy ComboBox Selector

All S3 bucket inputs across connection settings, mount setup, and copy drafts list buckets automatically when readable. Users can filter by substring or enter a bucket manually when listing fails.

1. The main process exposes `CONNECTION_IPC.listBuckets` guarded by `createMainFrameGuard` and strict request validation.
2. For an existing saved `connectionId`, `listBuckets` loads decrypted credentials inside the main process. It requires no configuration unlock and exposes no plaintext secrets to the renderer.
3. For a new or unlocked connection edit form, `listBuckets` accepts endpoint, region, path style, `s3Provider`, and form credentials only from the main frame. It runs bounded `ListBuckets` and redacts secrets from errors and logs.
4. A shared UI `BucketComboInput` component replaces plain bucket inputs in `SettingsDialog` (connection scope and mount target) and `CopyWorkbenchView` (source and destination S3 sides).
5. `BucketComboInput` triggers read-only listing automatically when initialized with valid connection parameters. It caches results per connection revision and endpoint signature and provides a refresh button.
6. Typing inside `BucketComboInput` filters listed buckets case-insensitively by substring match. Users can select a match or submit any custom typed bucket name.
7. If `ListBuckets` fails, times out, or returns an access error, `BucketComboInput` keeps manual input active and shows inline retry status.

## 4. Left Sidebar Connection Grouping and Group Theme Colors

Users can organize connections directly in the left sidebar by context menu or drag-and-drop and distinguish groups visually with persistent theme colors.

1. Connection group metadata persists independently in `workbench-connections.json` under `groups[]`, storing `name`, `order`, and `colorId` from a bounded palette of 8 adaptive light/dark theme tokens.
2. Empty custom groups created from the sidebar or context menu persist even when zero connections reference them.
3. Right-click menu actions (`移动到分组` and `新建分组...`) and sidebar drag-and-drop invoke `CONNECTION_IPC.setGroup` and `upsertGroup` guarded by `createMainFrameGuard` and `expectedRevision`.
4. Updating only `group` succeeds on `configLocked: true` connections without `displayName` unlock. It preserves credentials, ciphertext, `scopePolicy`, `dataReadOnly`, and `configLocked`, increments `revision`, and appends an `'edit'` history snapshot.
5. Dragging a connection item over a group header or group container highlights the target drop zone and updates the connection's `group` atomically on drop.
6. Group headers and right-click menus provide color swatch selection (`默认分组` included) from the 8 preset theme tokens.
7. Each group header and its connection items show the assigned theme color with a left accent bar and dot. The tint adapts cleanly in both light and dark themes.
8. Restoring a connection from history or tombstone preserves valid `group` names and ensures the referenced group exists in `groups[]`.
