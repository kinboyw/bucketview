# 统一传输中心、逐文件执行台账与可视化传输管道验证记录

版本：0.28。日期：2026-12-30。关联：REQ-105 至 REQ-108、DS-25、WP-36、WP-37、WP-38、AT-159 至 AT-162。

## 1. 本轮交付与重构概要

1. **交互设计与 `DS-25` 规范冻结**
   - 将传输中心与三栏可视化管道交互原型归档至 [index.html](../../../prototypes/transfer-center-v2/index.html)、[runs-ledger.png](../../../prototypes/transfer-center-v2/runs-ledger.png) 与 [pipeline-create.png](../../../prototypes/transfer-center-v2/pipeline-create.png)。
   - 新增 [25-transfer-center-ledger-pipeline.md](../25-transfer-center-ledger-pipeline.md)（`DS-25`），经 `python scripts/ste-lint.py` 校验 `0 violations`（799 words），并同步更新 [01-requirements.md](../01-requirements.md)、[04-development-plan.md](../04-development-plan.md)、[05-acceptance.md](../05-acceptance.md) 与 [README.md](../README.md)。

2. **WP-36（Schema v6 逐文件执行台账、历史标题回填与安全记录清理，REQ-105 / REQ-106 / AT-159 / AT-160）**
   - **免 N+1 的历史人话摘要回填**：在 [durable-copy.ts](../../../../electron/common/storage-workbench/durable-copy.ts) 与 [durable-copy-store.ts](../../../../electron/main/storage-workbench/durable-copy-store.ts) 扩展 `CopyRunSummary`，`listRuns` 先通过 `job_runs_history` 索引做有界分页（实测 1,061 条记录分页 P95 仅 `1.2 ms`），再 `LEFT JOIN execution_specs` 与 `task_definitions` 直接返回操作方向、选区类型、主文件/目录名、选中项数、模板名、脱敏源/目标端点摘要与运行统计，将旧版所有历史记录自动还原为真实文件或目录标题（彻底消除裸“传输任务”与 `conn:bucket/prefix` 拼串）。
   - **SQLite Schema v6 逐文件台账与引擎对账**：`DurableCopyStore` 平滑升级至 `SCHEMA_VERSION = 6`，新增 `run_ledger_items` 表及 `job_runs.ledger_total_count` / `ledger_truncated` 列；启动时由 [copy-preview.ts](../../../../electron/main/storage-workbench/copy-preview.ts) 与 [run-handler.ts](../../../../electron/main/storage-workbench/run-handler.ts) 注入最多 `5000` 条预演基线，运行中与结束时由 [copy-runner.ts](../../../../electron/main/storage-workbench/copy-runner.ts) 调用 `rclone` `core/transferred (group: job/<jobId>)` 实时对账逐文件状态并将底层错误映射为中文可读原因；超出 `5000` 条时优先淘汰非失败项以完整保留失败明细，进程崩溃恢复（`recoverInterrupted`）将未决项置为 `unconfirmed`（绝不虚报 `succeeded`）。
   - **诚实校验披露、防公式注入 CSV 导出与终态记录清理**：在 [run-ipc.ts](../../../../electron/common/storage-workbench/run-ipc.ts)、[run-handler.ts](../../../../electron/main/storage-workbench/run-handler.ts)、[preload/index.ts](../../../../electron/preload/index.ts) 与 [main/index.ts](../../../../electron/main/index.ts) 新增 `listLedger`、`exportLedgerCsv`（UTF-8 BOM + 对 `=`/`+`/`-`/`@`/`\t`/`\r` 前导字符自动加 `'` 转义防电子表格公式注入）、`deleteRun`、`clearFinishedRuns` 与 `openDestination`；仅在 `checksum` / `readback` 模式标注“校验通过”，默认模式如实标注“已完成”；删除父运行时在同一数据库事务内先清空子运行 `parent_run_id` 外键，严格拒绝删除活跃或 `unknown` 记录（`RUN_NOT_TERMINAL`）。

3. **WP-37（统一「传输中心」一级页面、主从台账视图与二级技术抽屉，REQ-107 / AT-161）**
   - **导航合并与旧抽屉退役**：物理移除 `src/workbench/components/TransferDrawer.vue` 与 `CopyWorkbenchView.vue`，在 [WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue) 将原左上角「复制任务」与左下角「传输列表」合并为顶部一级导航「传输中心（活跃任务角标）」；浏览页保留 [MiniTransferBar.vue](../../../../src/workbench/components/MiniTransferBar.vue)（点击「查看详情」直达对应运行台账）与 [QuickTransferPreflightDrawer.vue](../../../../src/workbench/components/QuickTransferPreflightDrawer.vue)。
   - **主从台账与零黑话主界面**：新增 [TransferCenterView.vue](../../../../src/workbench/components/TransferCenterView.vue) 与 [transfer-display.ts](../../../../src/workbench/transfer-display.ts)，顶栏提供 `运行与台账 | 新建传输 | 常用模板` 三段切换；左侧 `360px` 任务队列每行仅呈现格式色标+人话标题、状态胶囊、短路径与体量/速率四要素，右侧同屏展示源→目标路由卡、4 项核心指标、「打开目标位置」（本地经 `shell.openPath` 打开目录、S3 直跳文件浏览页对应路径）、「继续未完成文件」与逐文件执行台账；主界面实现 **0 UUID、0 JSON、0 `（快照）`、0 内部错误码**，排错信息全部收拢于右上角 `⋯ -> 技术参数与诊断` 二级侧滑面板。

4. **WP-38（三栏可视化传输管道创建器与渐进式策略栏，REQ-108 / AT-162）**
   - 新增 [TransferPipelineCreator.vue](../../../../src/workbench/components/TransferPipelineCreator.vue)，以「左：源端 · 传什么 ── 中：流向动作中枢（`复制文件 →` / `移动并清理 ⇥` / `镜像同步 ⇄`）──▶ 右：目标端 · 传到哪」替代原 18 项平铺表单，移除禁用的「执行节点」字段。
   - 两端卡片均内嵌目录/文件点选列表、可写 S3 目标端行内 `+ 新建文件夹` 以及面包屑点击手输子路径/指定单文件回退（完整兼容无根列举权限的受限桶密钥），顶部提供「从当前文件浏览页一键带入」。
   - 管道下方收敛为单行「遇到同名文件（跳过已存在 / 仅更新较新文件 / 覆盖同名文件）」胶囊条 + 默认折叠的「高级参数（并发、限速、核对方式、过滤通配符与策略预设）」+「存为常用模板」；点击「立即开始传输」时无覆盖无删除的增量 `copy` 自动完成后台 `preview -> start` 并切回「运行与台账」，存在覆盖冲突或 `move`/`sync` 时自动展开差异确认清单。

## 2. 验证环境与完整实测结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0` / `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。以下检查均在生产包构建后实测通过：

| 检查命令 | 覆盖范围与测试条件 | 通过结果 |
| --- | --- | --- |
| `python scripts/ste-lint.py docs/specs/storage-workbench/25-transfer-center-ledger-pipeline.md` | `DS-25` ASD-STE100 受控技术英语规范校验 | 0 violations (799 words) |
| `npx vue-tsc --noEmit --pretty false` | 前端、预览窗、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:durable-copy-store` | SQLite Schema v3→v6 迁移、历史摘要联表回填、`5000` 条台账上限与失败优先保留、崩溃 `unconfirmed` 恢复、外键安全终态删除与活跃/`unknown` 保护 | 44 passed |
| `npm run verify:copy-runner` | `core/transferred` 逐文件状态对账、部分失败归类与中文可读错误映射、引用计数实时限速 | 11 checks passed |
| `npm run verify:run-ipc` | `listLedger`、防公式注入 `exportLedgerCsv`、终态 `deleteRun`/`clearFinishedRuns`、`openDestination` 与主窗口帧守卫 | 11 checks passed |
| 其余 14 项独立合同与故障套件 | `verify:copy-spec` (60)、`verify:storage-connections` (28)、`verify:connection-repository` (29)、`verify:connection-repository-electron` (4 phases)、`verify:local-roots` (14)、`verify:main-browse` (15)、`verify:s3-ops` (13)、`verify:mount-service` (5)、`verify:diagnostics` (6)、`verify:platform-retirement` (5)、`audit:platform-reliability` (5)、`verify:directory-ux` (5)、`verify:s3-config-catalog` (78/51)、`verify:transfer-resume` (5) | 全部退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离双节点 MinIO 批量迁移（AT-140..142，1,061 条富摘要 `JobRun` 分页 P95 `1.2 ms`）+ 完整 Electron UI E2E（含 AT-159..162 历史人话标题、逐文件台账与防公式注入 CSV、零 UUID/JSON/黑话主视图与 `⋯` 技术抽屉、`MiniTransferBar -> 查看详情`、`打开目标位置`、三栏可视化管道浏览页导入、行内新建目标目录与智能分流启动，零 SKIP） | 8 bulk + 43 UI checks passed (`runUuid=855caf8d`) |
| WSL Docker 容器与网络核查 | 运行后检查 `wsl -- docker ps -a --filter name=bv-` 与 `wsl -- docker network ls --filter name=bv-` | 零残留（空表） |
| `npm run verify:storage-specs` | 全量规格与验证文档索引、定义闭合、本地链接与代码块校验 | 退出码 0 |
