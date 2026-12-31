# Storage Workbench: Unified Transfer Center, Per-File Run Ledger, and Visual Pipeline Builder

Requirements: REQ-105, REQ-106, REQ-107, REQ-108.
Modules: MOD-01, MOD-04, MOD-05, MOD-06, MOD-07, MOD-08, MOD-10, MOD-12.
Design: DS-04, DS-06, DS-07, DS-08, DS-12, DS-13, DS-19, DS-24.
Plan: WP-36, WP-37, WP-38.
Acceptance: AT-159 to AT-162.

## DS-25 Unified Transfer Center, Per-File Ledger, and Visual Pipeline Builder

## 1. Enriched Run Summaries, Historical Title Recovery, and Safe Record Purge

Main process returns human-readable run summaries from the database and protects active runs from record removal.

1. `DurableCopyStore` joins `job_runs` with `execution_specs` and `task_definitions` during `listRuns` queries.
2. Each `CopyRunSummary` includes `operation`, `selectionKind`, `primaryItemName`, `selectedItemCount`, `definitionName`, `sourceEndpoint`, `destinationEndpoint`, and `stats`.
3. Historical runs from earlier database versions gain full file or folder titles without manual edits.
4. For single-file runs, the transfer center builds the title from the direction verb and `primaryItemName`.
5. For multi-item runs, the transfer center builds the title from the direction verb, first item name, and item count.
6. For folder runs, the transfer center builds the title from the direction verb and the leaf folder or bucket name.
7. `RUN_IPC.deleteRun` deletes one terminal run and its ledger rows when status is `succeeded`, `failed`, `partial`, or `cancelled`.
8. `RUN_IPC.deleteRun` rejects active runs and `unknown` runs so users do not delete unresolved transfer state.
9. Before `DurableCopyStore` deletes a parent run, it clears `parent_run_id` links on child runs inside one database transaction.
10. `RUN_IPC.clearFinishedRuns` deletes terminal runs for the current actor while keeping active runs and `unknown` runs intact.

## 2. SQLite Schema v6 Per-File Ledger and Engine Result Sync

Main process persists bounded per-file ledger rows and reconciles each row with engine results.

1. `DurableCopyStore` upgrades to `SCHEMA_VERSION = 6` and creates the `run_ledger_items` table with indexed `run_id` and `outcome` columns.
2. `job_runs` adds `ledger_total_count` and `ledger_truncated` columns during the `v5` to `v6` schema upgrade.
3. When main process accepts a run, it seeds initial ledger rows from the approved preview plan up to `5000` rows.
4. During polling and job finish, `CopyRunner` queries `core/transferred` for `group: job/<jobId>` and updates matching ledger rows.
5. If a run transfers more than `5000` files, the store keeps up to `5000` rows, preserves failed items first, and sets `ledger_truncated = 1`.
6. Each ledger row records relative path, byte size, planned action, final outcome, transferred bytes, error code, and plain error text.
7. When an app crash leaves a run in `unknown` status, unresolved ledger rows stay `unconfirmed` rather than `succeeded`.
8. Runs created before `SCHEMA_VERSION = 6` return zero ledger rows and display an honest summary-only note in the UI.
9. Unless a run uses `checksum` or `readback` mode, completed rows display `已完成` and never claim cryptographic hash proof.
10. `RUN_IPC.listLedger` filters rows by outcome and filename substring, and `RUN_IPC.exportLedgerCsv` exports formula-safe CSV files.

## 3. Unified Transfer Center Page, Master-Detail Layout, and Technical Drawer

The workbench replaces the overlay transfer drawer with a top-level transfer center page and hides internal identifiers by default.

1. Left-rail navigation merges `复制任务` and `传输列表` into two primary pages: `文件浏览` and `传输中心` with an active-run count badge.
2. The workbench deletes `TransferDrawer.vue` while keeping `MiniTransferBar.vue` and `QuickTransferPreflightDrawer.vue` on the file browser page.
3. Clicking `查看详情` on `MiniTransferBar.vue` opens `传输中心` on the `运行与台账` view and selects that run.
4. The `传输中心` header provides a three-part view switch (`运行与台账`, `新建传输`, and `常用模板`) plus a `+ 新建传输` button.
5. `运行与台账` uses a master-detail split with a `360px` run queue on the left and a detail-and-ledger pane on the right.
6. Each left-queue row displays only four items: format badge with plain title, status pill, `source -> target` route, and size or rate.
7. The right detail header provides `打开目标位置` (opening local Explorer or the matching S3 browser folder), `继续未完成文件`, and `再次传输`.
8. The primary surface displays zero UUID values, zero raw JSON blocks, zero `(快照)` tags, and zero internal error codes.
9. Clicking the `⋯` button opens a secondary slide-over panel that holds run IDs, spec JSON, and redacted diagnostic export.

## 4. Visual Transfer Pipeline Builder and Progressive Policy Bar

The transfer creator displays a three-column visual flow stage with inline folder picking and progressive policy controls.

1. `新建传输` replaces the flat form with a three-column board: `源端 · 传什么`, a center flow hub, and `目标端 · 传到哪`.
2. The creator omits the disabled `执行节点` field while local execution is the only active runtime node.
3. Both endpoint cards embed an inline folder and file list with breadcrumb jumps and a `+ 新建文件夹` action on writable targets.
4. Clicking the breadcrumb bar switches to direct subpath input so restricted buckets without root list permission remain usable.
5. A header button imports the active source and target browser pane locations and selected entries with one click.
6. The center flow hub switches between `复制文件`, `移动并清理`, and `镜像同步` and highlights destructive modes in amber.
7. Below the board, one policy bar exposes three inline conflict pills (`跳过已存在`, `仅更新较新文件`, and `覆盖同名文件`) and `[存为常用模板]`.
8. An `[高级参数]` toggle collapses concurrency, bandwidth cap, integrity check mode, exclude rules, and policy presets by default.
9. Clicking `立即开始传输` runs `RUN_IPC.preview` in the background and starts safe additive `copy` runs into `运行与台账` immediately.
10. If the preview detects overwrites, deletions, `move`, or `sync`, the creator displays the diff confirmation table before `RUN_IPC.start`.
