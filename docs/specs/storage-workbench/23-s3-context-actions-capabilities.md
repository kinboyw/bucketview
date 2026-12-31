# Storage Workbench: Protocol-Gated S3 Context Actions, Presigned Sharing, and Non-Blocking Feedback

Links: REQ-097, REQ-098, REQ-099, REQ-100, MOD-01, MOD-02, MOD-08, MOD-09, DS-02, DS-09, DS-18, DS-19, DS-22, WP-30. Acceptance: AT-151 to AT-154.

## DS-23 Protocol Capability Gating, S3 Context Polish, Safe Rename, and Toast Feedback

## 1. Explicit Storage Protocol Capability Gating

The workbench gates S3-only UI actions by storage protocol capabilities rather than treating all connections as S3.

1. A shared resolver computes protocol capabilities from each pane `endpointRef` and connected profile (`connection.provider`).
2. `resolveEndpointCapabilities` marks `supportsPresignedShare`, `supportsObjectKeyCopy`, `supportsObjectHeadMetadata`, `supportsObjectRename`, and `supportsBucketMount` true only when `provider === 's3'`.
3. Local root panes and non-S3 protocol stubs set all S3-specific capabilities to `false`.
4. `FileContentView` and `WorkbenchActions` read these capability flags before showing any S3 menu item, share modal, rename action, or key copy format.
5. Main-process IPC handlers also validate connection availability, `expectedRevision`, `scopePolicy`, and `dataReadOnly` before accessing any object.

## 2. Presigned Share Modal and Configurable Expiry

Users can create and copy time-limited S3 presigned URLs from the file context menu with explicit expiration and disposition options.

1. Right-clicking an S3 file row shows `分享（生成预签名链接）…` when `supportsPresignedShare` is `true` and selection count is 1.
2. `S3SignReadUrlRequest` accepts `expiresInSeconds` and `disposition` (`'inline'` or `'attachment'`).
3. `S3ObjectOperationService.signReadUrl` validates that `expiresInSeconds` is an integer between `60` and `604800` seconds (the SigV4 7-day cap).
4. When `disposition` is `'attachment'`, main process attaches a sanitized `ResponseContentDisposition` header to force download with the object filename.
5. Main process signs the `GetObjectCommand` inside main memory, never logs signed URL query tokens, and returns `{ url, expiresAt, expiresInSeconds, disposition }`.
6. The share dialog shows the active link, formatted expiration timestamp, expiration selector (`15m`, `1h`, `24h`, `7d`), disposition toggle, and a copy button.

## 3. Structured Copy Formats and Virtual Bucket Shortcuts

Users can copy consistent S3 keys, paths, and bucket names across single selections, directories, multi-selections, and virtual bucket rows.

1. On S3 file or directory rows, the context menu provides a `复制` submenu enabled for both single and multiple selections.
2. For multiple selected items, each format joins all selected items with newline characters in list order.
3. The submenu exposes three distinct actions: `复制完整 ObjectKey` (prefix with trailing `/` for directories), `复制 Bucket / ObjectKey`, and `复制 s3:// 完整 URI`.
4. On virtual bucket rows, the context menu exposes `打开 Bucket`, `上传到此 Bucket…`, `复制 Bucket 名称`, and `配置挂载此 Bucket…`.
5. Selecting `配置挂载此 Bucket…` opens `SettingsDialog` directly on the mount tab with the connection and bucket preselected.

## 4. Target Directory Upload, Object Metadata Inspection, and Single-File Rename

Users can upload directly into a clicked directory row, inspect live S3 object metadata, and rename single S3 files safely inside one prefix.

1. Right-clicking an S3 directory row shows `上传文件到此目录…` and `上传文件夹到此目录…`, routing `{ bucket, prefix }` (including any folded chain target prefix) into `triggerQuickUpload`.
2. Right-clicking a single S3 file exposes `对象详情 / 元数据…`, which invokes `S3_OPS_IPC.headObject` under `createMainFrameGuard` and `scopePolicy`.
3. `headObject` returns bounded sanitized fields (`bucket`, `key`, `size`, `lastModified`, `contentType`, `eTag`, `storageClass`, and `metadata`) for review in an inspection modal.
4. Right-clicking a single writable S3 file exposes `重命名…`, which invokes `S3_OPS_IPC.renameObject` guarded by `createMainFrameGuard`, `expectedRevision`, `dataReadOnly`, and `scopePolicy`.
5. `renameObject` rejects empty names, path separators (`/` or `\`), control bytes, `.` / `..`, or target keys exceeding 1024 UTF-8 bytes.
6. Before copying, `renameObject` probes the target key via `HeadObject` and rejects with `OBJECT_ALREADY_EXISTS` if an object already exists at that key.
7. `renameObject` copies the object via `CopyObject` (`MetadataDirective: 'COPY'`) and removes the old key via `DeleteObjects` (`Quiet: false`), validating batch deletion errors strictly.
8. After rename succeeds, main process emits telemetry triggering targeted VFS mount refresh and the renderer reloads matching panes.

## 5. Non-Blocking Toast vs Top Error Banner

Routine positive confirmations use brief non-blocking feedback instead of persistent warning bars.

1. `workbench-app` tracks an auto-dismissing toast state (`2500ms`) for lightweight success confirmations such as clipboard copies, signed URL copies, folder creation, and file rename completion.
2. Errors, permission blocks, and actionable warnings remain in the top banner (`workspace.notice`) until resolved or closed.
