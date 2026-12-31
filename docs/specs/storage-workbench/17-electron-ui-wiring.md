# Electron Workbench UI Migration and Real IPC Wiring Specification

Version: 0.1
Date: 2026-12-06
Status: Proposed for user review before implementation

This document uses ASD-STE100 structural rules.
All sentences use active voice, simple tenses, and one instruction per sentence.
This document does not use semicolons.
Code identifiers keep their exact repository names.
This document does not claim official ASD dictionary compliance.

Related identifiers: REQ-072, REQ-073, REQ-074, REQ-075, WP-24, AT-121, AT-122, AT-123, AT-124, AT-125.

## DS-17 Electron UI Wiring Contract

### 1. Scope and Switch Boundary

1. The application moves the UI workbench from `tools/ui-lab/src` into `src/`.
2. The default `/` route in [router.ts](../../../src/router.ts) renders the new workbench shell.
3. The application keeps [PreviewApp.vue](../../../src/preview/PreviewApp.vue), the custom titlebar, the updater dialog, and the exit confirmation dialog in [App.vue](../../../src/App.vue).
4. The application keeps [FileManage.vue](../../../src/views/FileManage.vue) behind an explicit legacy fallback entry until release gates close.
5. The root `package.json` installs `reka-ui`, `@lucide/vue`, and `@tanstack/vue-virtual` through `pnpm`.
6. The repository keeps `tools/ui-lab` intact as a reference during this slice.
7. The new workbench removes all simulated runs, sample connection badges, and demo preview banners from `src/`.
8. The new workbench removes the simulated upload, download, and removal placeholders from `src/`.

### 2. Unwired Capabilities and Fail-Closed Rules

1. If a capability lacks main-process validation or specification support, the UI disables its submission control.
2. The UI must not silently drop unsupported fields before sending an IPC request.
3. The UI disables `sync` operations, multi-item explicit copy lists, and unverified transfer options (`transfers`, `checkers`, `bandwidth`, `retries`, `overwrite`, `include`, `exclude`).
4. The UI disables unimplemented S3 write actions (object removal, directory creation, object share, and new-workbench preview).
5. The UI keeps remote execution nodes, mount management, saved `JobDefinition` persistence, `TransferPreset` persistence, and the 78 unmapped advanced S3 fields disabled or marked unavailable for submission.
6. The UI does not call legacy `window.storage` upload, download, or transfer queue methods from the new workbench.

### 3. Controlled Local Root Browsing IPC

1. The main process adds a read-only local browse IPC bridge on `window.workbenchLocalRoots` (or a dedicated `listEntries` method on `LocalRootBridge`).
2. The renderer calls `listEntries(request)` with `rootId`, `relativePath`, `cursor`, and `pageSize`.
3. The main process guards every call with `createMainFrameGuard` to allow only the active main window and main frame.
4. The main process rejects relative paths with `..`, UNC paths, drive-letter scans, or targets outside registered `LocalRootRegistry` paths.
5. If a registered root becomes missing or unreadable, the main process returns an explicit error code (`LOCAL_ROOT_NOT_FOUND` or `LOCAL_ROOT_ACCESS_DENIED`).
6. The main process never infers an empty directory or free drive letter from a read failure.
7. The renderer uses the same `StorageView` component and `PaneSession` isolation model for both local roots and S3 connections.
8. If both source and destination panes hold local roots, the UI disables copy submission and shows an error notice that rejects local-to-local copy.

### 4. Connection Lifecycle, Credentials, and Legacy Import

1. The connection sidebar and settings center read trusted connection summaries from `window.workbenchBrowse.connections()`.
2. The settings center reads and manages credentials through `window.workbenchCredentials` (`list`, `create`, `rename`, `rotate`, `remove`).
3. The settings center creates and updates connections through `window.workbenchConnections.save(request)`.
4. `ConnectionRepository` and `ConnectionBridge` add `remove(request)` with `connectionId` and `expectedRevision`.
5. If a connection has `configLocked: true` or a mismatched revision, `ConnectionRepository.remove` rejects the deletion.
6. When `ConnectionRepository.remove` succeeds, the main process revokes all `ReadOnlyBrowseService` sessions for that connection and persists the v2 store.
7. The application does not automatically import legacy connections from `localStorage` on startup.
8. When the user selects the explicit legacy import action in connection settings, the renderer reads legacy entries from the legacy config store.
9. The renderer validates each legacy entry before sending a save request.
10. For each approved legacy entry, the renderer calls `window.workbenchConnections.save(request)`.
11. The main process encrypts secrets with `safeStorage` and creates v2 credential and connection records.
12. If encryption fails during import or save, the main process rejects persistence and allows explicit `session` lifetime selection only.

### 5. Real Copy Preview, Approval, and Run Loop

1. The renderer supports directory copy and single-file copy across `local -> s3`, `s3 -> local`, and `s3 -> s3`.
2. When the user selects an upload, download, or cross-pane copy action, the workbench creates a snapshot in memory without modifying active `SourceTab` or `TargetSlot` state.
3. To start a preview, the renderer sends a single-directory or single-file `copy` request to `window.workbenchRuns.preview(request)`.
4. `createRunHandlers.preview` returns `previewId`, `itemCount`, `totalBytes`, `completeness`, `expiresAt`, `specDigest`, `truncated`, and up to 500 sanitized `items` (`path`, `destinationPath`, `size`, `modTime`).
5. The review view shows the returned `items` list, total byte count, and completeness status.
6. If `truncated` is `true`, the review view shows a truncation notice.
7. If the user modifies source, target, selection, or verification policy, or switches the active `SourceTab`, the workbench invalidates the current preview.
8. Only after the user approves the active preview, the renderer calls `window.workbenchRuns.start({ previewId, requestId })` with a fresh `requestId`.
9. The renderer subscribes to `window.workbenchRuns.onChanged(runId)` and refreshes run details via `get` and `list`.
10. The transfer drawer shows durable `JobRun` records (`queued`, `submitting`, `running`, `succeeded`, `partial`, `failed`, `cancelling`, `cancelled`, `reconciling`, `unknown`).
11. When the user approves cancellation for an active run, the renderer calls `window.workbenchRuns.cancel({ runId })`.
12. The UI marks `unknown` runs as pending reconciliation and never automatically resubmits them.

### 6. System Settings, Plugins, and Observability

1. The system settings tab reads and persists download directory, close behavior, exit confirmation, and log level through `useSettingStore` in [setting.ts](../../../src/store/setting.ts).
2. The log actions call `window.native.getLogPath()`, `window.native.readRecentLogs()`, and `window.native.openLogDirectory()`.
3. The plugin tab reads and validates `rclone`, `WinFsp`, and `mpv` status through `window.native.getPlugins()`, `ensurePluginRclone()`, `ensurePluginWinFsp()`, and `ensurePluginMpv()`.
4. On application reload, `WorkspaceSession`, unsaved task drafts, and active previews start clean without persistence.
5. Durable connections, local roots, user settings, and SQLite `JobRun` records persist across restarts according to their separate stores.
