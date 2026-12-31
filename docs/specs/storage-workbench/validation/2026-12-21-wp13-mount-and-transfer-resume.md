# 目录折叠透视修复、受控挂载集成与传输断点续传验证记录

版本：0.22。日期：2026-12-21。关联：REQ-028、REQ-030、REQ-031、REQ-036、REQ-059、REQ-089、REQ-090、DS-09、DS-11、DS-13、DS-21、WP-13、WP-28、AT-030、AT-031、AT-036、AT-057 至 AT-060、AT-143、AT-144。

## 1. 本轮定位缺陷与实现概要

1. **多级空目录合并后 `>` 透视悬停锚点错位修复（WP-28 / AT-143 / AT-144）**
   - 根因：[FileContentView.vue](../../../../src/workbench/components/FileContentView.vue) 在目录行合并渲染 `/a/b/c` 时，右侧 `>` 透视触发器仍以底层 `entry.objectName`（即 `a/`）调用透视列举，导致悬停展开的是 `b/` 而非合并末端目录 `c/`。
   - 修复：新增 `peekLocationFor(entry)` 统一取 `foldedHint(entry)?.targetPrefix || entry.objectName`，同步用于触发器的状态高亮与无障碍标签；在 [verify-electron-workbench-ui.mjs](../../../../scripts/verify-electron-workbench-ui.mjs) 新增 `/fold-peek-a/fold-peek-b/fold-peek-c/{branch-alpha,branch-beta}` E2E 回归，验证展开 `fold-peek-a` 时直接展示 `branch-alpha`/`branch-beta` 且不再误显示 `fold-peek-b`。

2. **WP-13 受控挂载服务与工作台配置接线（AT-030、AT-031、AT-036、AT-070 至 AT-073）**
   - 新增 [mount-ipc.ts](../../../../electron/common/storage-workbench/mount-ipc.ts)、[mount-service.ts](../../../../electron/main/storage-workbench/mount-service.ts) 与 [mount-handler.ts](../../../../electron/main/storage-workbench/mount-handler.ts)，在 Preload（[electron/preload/index.ts](../../../../electron/preload/index.ts)）暴露 `window.workbenchMounts`，并在 [electron/main/index.ts](../../../../electron/main/index.ts) 注册主窗口/主帧守卫与退出安全卸载。
   - 安全与归属边界：`workbench-mounts.json`（`schemaVersion: 1`）绝不保存 S3 明文凭据，挂载启动通过 `RCLONE_CONFIG_BVMOUNT_*` 环境变量与 `--config os.devNull` 注入，开启绑定 `127.0.0.1` 的 Basic 鉴权 RC；`dataReadOnly` 或只读勾选统一强制附加 `--read-only`；严格校验 `scopePolicy`、WinFsp 驱动可用性与 `GetLogicalDrives` 盘符占用快照，拒绝隐式盘符清理；孤立残留进程经 PID / `core/pid` 核对失败时标为 `needsAttention` 并禁止强杀；卸载前查询 `vfs/stats` 存在待上传脏数据时返回 `MOUNT_HAS_DIRTY_UPLOADS`（仅在二次明确确认 discarding 后强制卸载）；[CopyRunner](../../../../electron/main/storage-workbench/copy-runner.ts) 与 [s3-ops-handler.ts](../../../../electron/main/storage-workbench/s3-ops-handler.ts) 在 S3 写操作/传输完成后触发隔离的 `notifyS3LocationChanged` 定向刷新对应前缀 VFS，刷新失败独立记录而不改写已成功业务结果。
   - UI 联调修复：在 [SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue)「连接管理 → 挂载」页与 [WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue) 侧栏快捷入口接线后，实机 E2E 暴露按前缀受限连接（`scopePolicy.kind === 'prefix'`）在用户留空「路径前缀」时未自动回填允许前缀而触发 `SCOPE_DENIED`；已在 `createMountTarget()` 增加 `scopePolicy.prefix` 默认补齐并同步提示占位文案。

3. **传输耐久性与 R1/R2/R3 分级续传验证闭环（AT-057 至 AT-060）**
   - `DurableCopyStore`（[durable-copy.ts](../../../../electron/common/storage-workbench/durable-copy.ts)、[durable-copy-store.ts](../../../../electron/main/storage-workbench/durable-copy-store.ts)）升级至 `SCHEMA_VERSION = 5`，在 `job_runs` 新增 `parent_run_id` 列并仅允许在上一父运行终态为 `unknown`、`failed`、`partial` 或 `cancelled` 时创建关联续传记录（严格拒绝伪造或已完成运行的 `parentRunId`）。修复升级过程中的已知迁移白名单遗漏（原 `![1, 2, 3, SCHEMA_VERSION]` 未包含 `4` 导致 v4→v5 迁移被拒绝），并更新 [durable-copy-store.cjs](../../../../scripts/fixtures/durable-copy-store.cjs) schema v5 校验。
   - 新增 `RUN_IPC.previewResume`（[run-ipc.ts](../../../../electron/common/storage-workbench/run-ipc.ts)、[run-handler.ts](../../../../electron/main/storage-workbench/run-handler.ts)），基于主进程最新连接修订与原范围生成 `skipExisting` 预演并保留 `parentRunId` 关联；[SpecCompiler](../../../../electron/main/storage-workbench/spec-compiler.ts) 显式固定 `Inplace: false`、`PartialSuffix: '.partial'`、`Retries: 3`、`LowLevelRetries: 5`；`TransferDrawer.vue` 与 `CopyWorkbenchView.vue` 在 `unknown`/`failed`/`partial`/`cancelled` 运行展示 R1 续传入口，并诚实披露支持同进程断流重试（R2）而不承诺跨进程字节续传（R3）。
   - 新增隔离 MinIO + 受控故障代理专项套件 [verify-transfer-resume.mjs](../../../../scripts/verify-transfer-resume.mjs)（`npm run verify:transfer-resume`），覆盖 v4→v5 迁移与伪造 `parentRunId` 拦截、`AT-057` 批量中途失败 R1 续传跳过已完成项、`AT-058` 单流传输 TCP 断流 R2 重试一致性及篡改 Range/ETag 响应 fail-closed 拦截、`AT-059` 强杀引擎 `.partial` 隔离与源文件变更后 R1 重传最新内容、`AT-060` 已完成运行禁止再续传不变式。

## 2. 验证环境与实测结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0` / `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。

| 检查命令 | 覆盖范围与测试条件 | 通过结果 |
| --- | --- | --- |
| `npx vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:mount-service` | WP-13 `MountService` 作用域、只读标记、盘符快照、脏缓存卸载拦截、孤立 PID 与定向 VFS 刷新 | 4 checks passed |
| `npm run verify:durable-copy-store` | SQLite schema v3/v4→v5 迁移、`parent_run_id`、`TaskDefinition`/`PolicyPreset` 与运行账本 | 43 passed |
| `npm run verify:transfer-resume` | v4→v5 迁移与伪造 `parentRunId`、R1 批量续传（AT-057）、R2 TCP 断流与篡改 Range（AT-058）、强杀 `.partial` 与源变更（AT-059）、完成运行边界（AT-060） | 5 checks passed |
| 其余 16 项核心合同脚本 | `verify:platform-retirement` (5)、`audit:platform-reliability` (5)、`verify:diagnostics` (6)、`verify:directory-ux` (4)、`verify:directory-navigation` (25)、`verify:file-list-window` (19)、`verify:storage-connections` (28)、`verify:connection-repository` (28)、`verify:connection-repository-electron` (native safeStorage)、`verify:main-browse` (13)、`verify:s3-ops` (8)、`verify:copy-spec` (59)、`verify:copy-runner` (10)、`verify:run-ipc` (10)、`verify:local-roots` (13)、`verify:s3-config-catalog` (78 fields / 51 providers) | 全部退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL 双节点 MinIO 批量迁移（AT-140~142）+ Electron UI 全量 E2E（AT-121~146、AT-057-UI、AT-030/031/WP-13、AT-070~075、AT-105~111，零 SKIP） | 8 bulk + 29 UI checks passed (`runUuid=972c6242`) |
| WSL Docker 容器与网络核查 | 运行后检查 `docker ps -a --filter name=bv-` 与 `docker network ls --filter name=bv-` | 零残留（空表） |
