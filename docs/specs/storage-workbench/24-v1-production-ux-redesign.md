# Storage Workbench: Production UX Redesign, Quick Transfers, Dual-Pane Compare, Flattened Settings, and S3 Object Editing

Requirements: REQ-101, REQ-102, REQ-103, REQ-104. Modules: MOD-01, MOD-02, MOD-03, MOD-05, MOD-06, MOD-07, MOD-08, MOD-09, MOD-12.
Design: DS-02, DS-03, DS-06, DS-09, DS-16, DS-18, DS-19, DS-20, DS-22, DS-23. Plan: WP-32, WP-33, WP-34, WP-35. Acceptance: AT-155 to AT-158.

## DS-24 Production UX Redesign, Quick Transfer Flow, Dual-Pane Collaboration, Flattened Settings, and S3 Object Editing

## 1. Silent Additive Transfer, Slide-Over Preflight, Default Download Folder, and Plain Copy

The workbench runs safe additive transfers without full-page jumps and replaces internal code terms with plain user text.

1. All quick transfers keep the main-process `RUN_IPC.preview` and single-use `RUN_IPC.start` contract.
2. When a user triggers a `copy` upload, download, or cross-pane drop, the workbench requests a preview in the background.
3. If `overwriteCount` is `0`, `deleteCount` is `0`, and `completeness` is `'complete'`, the workbench starts the run immediately.
4. During active runs, the main window shows a `46px` bottom mini-transfer bar with active count, route, percent, speed, and drawer trigger.
5. If a preview includes overwrites, deletions, incomplete counts, `move`, or `sync`, the workbench opens a `440px` right preflight drawer.
6. The right preflight drawer keeps the file table visible and lets the user choose a conflict rule or open `CopyWorkbenchView`.
7. Main process persists an optional authorized default download folder path under `local-roots` settings after native directory picker approval.
8. A split download control sends files straight to the default download folder on primary click and offers a custom folder picker menu item.
9. User-facing views replace internal labels (`WP-*`, `R1/R2/R3`, `adHoc`, `SQLite`, and raw error codes) with plain Chinese text.
10. User-facing views keep standard S3 domain terms (`ObjectKey`, `s3://`, `ETag`, `Content-Type`, and `Cache-Control`) intact.

## 2. Dual-Pane Compare Mode, Cross-Pane Drop, Bounded Remote Search, and Bookmarks

Dual-pane mode supports visual folder comparison, direct drag-and-drop transfer, bounded remote prefix scan, and saved path bookmarks.

1. When dual-pane mode is active, a `36px` compare bar offers toggleable diff mode with `全部`, `仅源端`, and `内容有差异` filters.
2. Compare mode matches loaded source and target entries by relative name and classifies rows by presence, byte size, and timestamp.
3. Users can select all diff rows with one click and submit them to the quick transfer flow.
4. File and directory rows set `draggable="true"` and write `application/x-bv-entries` payload data without interfering with OS file drops.
5. Dropping rows onto the opposite pane or a target directory row routes the selection into the quick transfer flow.
6. The search box includes an inline toggle between `当前列表` local filtering and `远端检索` remote S3 scanning.
7. In `远端检索` mode, main process scans pages under the active bucket and prefix and matches case-insensitive substrings up to `5000` objects per pass.
8. Users can stop an active remote scan at any moment or request the next `5000`-object batch from the returned cursor.
9. Main process persists path bookmarks bound to `connectionId` or `localRootId` (`bucket`, `prefix`, and `label`) and deletes orphans on endpoint purge.
10. The address bar provides a star toggle for the current path, and the left sidebar lists saved bookmarks for direct tab activation.

## 3. Flattened Four-Section Settings, Vendor Quick Presets, and Sidebar Mount or Lock Badges

The settings dialog uses four flat vertical sections and exposes active mount drives and lock semantics in the main sidebar.

1. `SettingsDialog` replaces nested horizontal tab bars with a `196px` vertical rail containing four sections:
   - `连接与凭据`
   - `磁盘挂载管理`
   - `下载与通用设置`
   - `运行环境与组件`
2. The connection editor shows five quick vendor cards (`阿里云 OSS`, `腾讯云 COS`, `Cloudflare R2`, `MinIO / 私有云`, and `AWS S3`) for non-destructive template fill.
3. The connection editor defaults to inline key entry while keeping a secondary `共享凭据库` sub-view for multi-connection key reuse and atomic rotation.
4. The connection editor collapses the 11 verified S3 advanced fields and the 20-entry revision history table by default.
5. Legacy name repair moves into `连接与凭据` as a secondary tool drawer or collapsible card without adding a permanent top tab.
6. Active mounts appear on matching left-sidebar connection rows as green drive badges (such as `Z:`) with open-folder and unmount actions.
7. Left-sidebar rows distinguish `configLocked` (neutral lock icon explaining config protection) from `dataReadOnly` (amber `只读` pill).

## 4. S3 Object Header Editing, Text Preview Save-Back, Batch Sharing, and Filter Presets

Writable S3 panes support header updates, optimistic-concurrency text edits, batch presigned link export, and transfer filter rules.

1. `S3_OPS_IPC.updateObjectMetadata` updates `Content-Type`, `Cache-Control`, and sanitized `x-amz-meta-*` keys via `CopyObject` (`MetadataDirective: 'REPLACE'`).
2. `updateObjectMetadata` enforces `createMainFrameGuard`, `expectedRevision`, `dataReadOnly === false`, `scopePolicy`, and optional `If-Match` `ETag` preconditions.
3. `S3_OPS_IPC.putTextObject` writes UTF-8 text payloads up to `2 MiB` (`2097152` bytes) to writable S3 keys inside `scopePolicy`.
4. `putTextObject` verifies the current remote `ETag` against `expectedETag` before overwrite and rejects mismatched versions with `ETAG_CONFLICT`.
5. On writable S3 text files up to `2 MiB`, `PreviewApp` enables text editing and `Ctrl+S` save-back through `putTextObject` and refreshes matching mounts.
6. Selecting multiple S3 file rows enables batch presigned URL generation (`1..100` files) with newline-joined copy output in the share dialog.
7. `TransferExecutionSpec` and `SpecCompiler` accept validated `includePatterns` and `excludePatterns` lists (including `.DS_Store`, `*.tmp`, and `.git/**` presets) mapped to rclone `_filter`.
