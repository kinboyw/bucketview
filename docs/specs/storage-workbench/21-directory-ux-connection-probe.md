# Storage Workbench: Directory Navigation UX and Read-Only Connection Probe

Links: REQ-089, REQ-090, REQ-091, REQ-092, MOD-02, MOD-04, MOD-05, MOD-12, DS-02, DS-03, DS-12, DS-20, WP-28. Acceptance: AT-143 to AT-146.

## DS-21 Non-Blocking Directory Folding, Triggered Peek, Prefix Focus, and Reachability Probe

## 1. Non-Blocking Single-Chain Directory Folding

Single-chain S3 directory folding reduces click depth for empty intermediate prefixes without changing real object keys or blocking initial list rendering.

1. `FileContentView` renders initial directory rows immediately from the current `file-list-window` snapshot before starting any chain probe.
2. The background chain probe runs only for S3 bucket directory listings and skips virtual bucket lists and local root views.
3. The probe inspects up to 40 directory rows per page with concurrency capped at 2 and traversal depth capped at 6.
4. Each hop queries the active browse session for one page.
5. Each hop stops if `nextCursor` exists, child count is not 1, the sole child is not a directory, or a cycle appears.
6. Chain resolution never mutates `WorkbenchEntry.name` or `WorkbenchEntry.objectName` in `file-list-window`.
7. Selection sets, multi-item copy requests, and two-phase delete previews read only the real underlying entry (`objectName` and `name`).
8. Resolved chains store separate UI decoration metadata bound to the pane `sessionId`, current `location`, and window `generation`.
9. The probe worker discards stale results from closed tabs, switched panes, or superseded navigations before updating UI state.
10. Directory refreshes, directory creations, deletes, and transfers targeting the current prefix clear cached chain hints for that path.
11. When a row has a folded chain, the row renders the real directory name followed by subtle muted tail segments (`/b/c/d`).
12. Double-clicking the folded row opens the terminal `targetPrefix` directory directly. Explicit breadcrumb clicks open any intermediate folder without folding past that level.

## 2. Triggered Subdirectory Peek Popover

Subdirectory peek provides quick deep jump navigation without accidental triggers from normal mouse movement across table rows.

1. Directory rows do not open submenus from row-wide `mouseenter` events.
2. Each eligible directory or bucket row shows a dedicated inline peek trigger button on row hover or keyboard focus.
3. Hovering or clicking the peek trigger requests one child-directory page (`DIRECTORY_PAGE_SIZE`) from the main browse service.
4. Cascaded submenu switching applies a geometric pointer triangle check (`isInSafeTriangle`) so diagonal mouse movement toward an open submenu does not close it.
5. Submenu placement flips horizontally or vertically (`bounceLeft` or `bounceUp`) when viewport edges leave insufficient width or height.
6. Each popover level binds to `paneId`, `operationRevision`, and `listGeneration`. The popover closes when context changes, tabs switch, the user presses `Escape`, or the pointer leaves.
7. When the child listing returns a non-empty `nextCursor`, the popover shows a bounded boundary notice pointing to `NavigationTree`.
8. Clicking any folder inside the popover navigates the active pane directly to that folder and closes all open popovers.

## 3. Local-Clustered Middle Truncation and Divergence Highlighting

Long sibling directory names with shared prefixes remain distinguishable inside narrow tree sidebars and peek popovers.

1. A shared formatter computes formatted segments for sibling directory names within a finite width budget.
2. The formatter avoids global prefix collapse to zero caused by one unrelated short sibling by comparing sorted neighbors that share at least 6 leading characters.
3. If a name exceeds the width budget and shares a long prefix with a neighbor, the formatter preserves a leading anchor (`6` to `8` characters) plus `…`.
4. The formatter then appends and highlights the first divergent characters along with trailing context up to the budget.
5. Short names that fit inside the width budget show in full and optionally highlight divergent characters against close neighbors.
6. Both the peek popover and `NavigationTree` use this shared name formatter and keep the full raw folder name in accessible tooltip attributes.

## 4. Read-Only Connection Probe and Review Flag Clearance

Users can check S3 endpoint reachability and acknowledge `legacyLockReview` warnings safely inside `SettingsDialog` without granting data writes.

1. The main process exposes `CONNECTION_IPC.testConnection` guarded by `createMainFrameGuard`.
2. `testConnection` reads credentials strictly inside the main process for one saved `connectionId` and never accepts plaintext secret overrides from renderer payloads.
3. Probe execution performs only read operations within connection bounds: `ListBuckets` for `allAuthorizedBuckets`, or `ListObjectsV2` with `MaxKeys: 1` under the configured bucket and prefix.
4. `testConnection` never uploads probe objects, deletes objects, modifies bucket state, or claims write IAM permissions.
5. `testConnection` returns sanitized status fields (`ok`, `reachable`, `accessMode: 'readProbeOnly'`, `checkedAt`, `latencyMs`, `summary`, and safe `errorCode`) without secrets, raw endpoints with credentials, or internal stack traces.
6. The main process exposes `CONNECTION_IPC.clearReviewFlag` guarded by `createMainFrameGuard` and `expectedRevision` to clear `legacyLockReview` when the user accepts keeping `dataReadOnly: true`.
7. Clearing `legacyLockReview` via `clearReviewFlag` keeps `configLocked: true` and `dataReadOnly: true`, increments `revision`, appends an `'edit'` history snapshot, and preserves credential ciphertext unchanged.
8. Removing `dataReadOnly: true` continues to require `'edit'` and `'data-permission'` unlock authorizations (`DS-20`) and automatically clears `legacyLockReview` on save.
