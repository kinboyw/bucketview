# Single-File and Multi-Item Copy, S3 Write Operations, and Read-Only Preview Specification

Version: 0.1
Date: 2026-12-11
Status: Proposed for user review before implementation

This document uses ASD-STE100 structural rules.
All sentences use active voice, simple tenses, and one instruction per sentence.
This document does not use semicolons.
Code identifiers keep their exact repository names.
This document does not claim official ASD dictionary compliance.

Related identifiers: REQ-076, REQ-077, REQ-078, REQ-079, WP-25, AT-126, AT-127, AT-128, AT-129, AT-130.

## DS-18 S3 Writes, Multi-Item Copy, and Preview Contract

### 1. WP-24 Remaining Regression Coverage

1. The automated UI suite verifies user-triggered cancellation of an active transfer inside `TransferDrawer`.
2. After cancellation, the run reaches `cancelled` status, and no fake completion status appears.
3. The automated UI suite verifies rapid concurrent directory switches across two active `StorageView` panes and multiple `SourceTab` instances.
4. Late list responses and late tree responses from superseded generations do not overwrite active pane state.
5. The automated UI suite verifies opening `PreviewApp.vue`, theme updates, and window exit confirmation dialogs.

### 2. Single-File Copy and Current-Directory Multi-Item Copy

1. `CopySelection` extends from `directory` and `file` to add `items`.
2. `selection.kind === 'file'` validates non-empty `sourceName` and `destinationName` inside the active source and destination paths.
3. `SpecCompiler` compiles `selection.kind === 'file'` to exact single-file copy instead of throwing `FILE_SELECTION_UNSUPPORTED`.
4. `selection.kind === 'items'` accepts a non-empty array of unique entry descriptors in one source directory (`1` to `1000` items).
5. Each multi-item entry specifies `name` and `kind` (`'file'` or `'directory'`).
6. `createCopyExecutionSpec` rejects duplicate names, empty arrays, counts over `1000`, path traversal segments, and cross-directory nested paths.
7. `createCopyExecutionSpec` rejects `local <-> local` multi-item copy with `UNSUPPORTED_OPERATION`.
8. `buildPreview` generates the dry-run summary and sanitized `items` list (maximum `500` items plus `truncated`) using the same compiled filter or target list.
9. `CopyRunner` executes only the approved items from the compiled specification without falling back to whole-directory copy.
10. The file browser and `CopyWorkbenchView` allow selecting `1` to `1000` entries in one directory for `local <-> s3` and `s3 <-> s3` copy.
11. If the user selects items across `local <-> local`, or modifies selected items, the UI disables submission or invalidates the active preview.

### 3. Main-Process S3 Directory Creation and Safe Deletion

1. The main process adds an S3 object operation service and exposes `window.workbenchS3Ops` through preload.
2. `createMainFrameGuard` guards every `workbenchS3Ops` IPC call so only the active main window main frame accesses it.
3. Every write operation resolves the trusted connection from `ConnectionRepository` and verifies `expectedRevision`.
4. If the connection has `enabled: false` or `dataReadOnly: true`, the main process rejects the write operation (per DS-20, `configLocked: true` protects configuration edits only and does not block S3 object writes).
5. Every write operation verifies that the target bucket and key prefix stay inside `scopePolicy` with write permission.
6. `workbenchS3Ops.createDirectory` validates the folder name and rejects empty names, `/`, `\`, `.`, `..`, and control characters.
7. `createDirectory` writes an explicit empty marker (`prefix + '__XLDIR__'`) via AWS SDK and refreshes cleanly on next browse.
8. `S3ReadOnlyClient` hides the internal `'__XLDIR__'` marker object from directory listings while keeping folder entries visible via `CommonPrefixes`.
9. `workbenchS3Ops.previewDelete` requires a target list (`1` to `1000` items in one connection and bucket) with `expectedRevision`.
10. For each directory prefix target, `previewDelete` lists objects inside scope up to a hard safety ceiling and builds a bounded review list (`500` preview items, `totalCount`, `truncated`).
11. `previewDelete` stores a single-use server token (`deletePreviewId`, bound to connection revision and normalized targets) with a 15-minute expiration.
12. `workbenchS3Ops.executeDelete` accepts only `deletePreviewId` and `requestId` (`idempotency` key) and rejects expired, mismatched, or consumed tokens.
13. `executeDelete` deletes keys in batches of up to `1000` using `DeleteObjectsCommand` with `Quiet: false`.
14. `executeDelete` inspects both `Errors` in every SDK batch response and batch exceptions to count deleted and failed keys per item.
15. If any key fails or any recursive listing errors occur, `executeDelete` never reports full success and returns exact `succeeded`, `partial`, or `failed` item summaries.
16. The UI shows a review modal listing the target items, truncation state, and irreversible warning before calling `executeDelete`.
17. On `partial` or `failed` deletion results, the UI shows exact failure details and refreshes the directory listing.

### 4. Read-Only File Preview Wiring

1. The workbench exposes `workbenchS3Ops.signReadUrl` for S3 objects and `workbenchLocalRoots.resolvePreviewFile` for registered local files.
2. Both preview helpers enforce `createMainFrameGuard`, scope validation, and path-escape validation, and never expose S3 credentials to the renderer.
3. For registered local files, the main process verifies `realpath` remains inside the active `LocalRootRegistry` root and blocks directories and missing files.
4. Double-clicking a supported file or choosing the preview action opens `PreviewApp.vue` through `window.previewWindow.open`.
5. The new workbench sets `canSaveText: false` on `PreviewWindowPayload` and does not expose unverified S3 write-back from the preview window.
6. When the user changes the workbench theme, the workbench forwards `window.previewWindow.updateTheme` to match the active theme.
7. If a user triggers download from `PreviewApp.vue` (`onRequestDownload`), the main workbench directs the user into the single-file `CopyWorkbenchView` pre-filled for that file rather than using legacy `window.storage`.

### 5. Legacy Route and Isolation Continuity

1. The application continues to exclude legacy `window.storage` write and queue calls from all new workbench paths.
2. The application keeps the `/legacy` fallback route accessible from settings until G3 release gates close.
