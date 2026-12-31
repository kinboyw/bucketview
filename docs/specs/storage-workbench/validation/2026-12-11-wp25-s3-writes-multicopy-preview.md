# WP-25 S3 安全写操作、多选复制与只读预览验证记录

版本：0.15。日期：2026-12-11。关联：REQ-076、REQ-077、REQ-078、REQ-079、DS-18、WP-25、AT-126 至 AT-130。

## 1. 本轮交付概要

1. **WP-25-A（UI 边界回归，AT-126）**：在 `scripts/verify-electron-workbench-ui.mjs` 补齐真实 Electron 运行中传输中途取消（`TransferDrawer` -> `cancelled`）、多源 Tab 与双面板快速并发切目录防串写、`PreviewApp.vue` 主题联动及 `App.vue` 关闭退出确认对话框（`closeBehavior = 'exit'`）自动化回归。
2. **WP-25-B（单文件与同目录多选复制，AT-127）**：扩展 `CopySelection`（`file` 与 1..1000 项 `items`）、`SpecCompiler`（`operations/copyfile` 与字面量通配符转义 `IncludeRule`）、`CopyPreview`（`_config: { DryRun: true }` + `operations/stat` / `operations/list`）、`CopyRunner` 与 `CopyWorkbenchView.vue` / `FileContentView.vue`，保持一次消费预演批准及 `local ↔ local` / 跨目录 / 超限拒绝。
3. **WP-25-C（S3 目录创建与两阶段删除，AT-128、AT-129）**：新增主进程 `S3ObjectOperationService` 与 `window.workbenchS3Ops`（`createDirectory`、`previewDelete`、`executeDelete`、`signReadUrl`），受 `createMainFrameGuard`、`configLocked`、修订与 `scopePolicy` 保护；`S3ReadOnlyClient` 隐藏 `__XLDIR__`；前端接通 `StorageView.vue`、`FileContentView.vue`、`WorkbenchActions.vue` 与 `WorkbenchModals.vue` 新建文件夹弹窗及两阶段删除复核弹窗。
4. **WP-25-D（只读独立预览，AT-130）**：新增 `LOCAL_ROOT_IPC.resolvePreviewFile`（`realpath` 白名单边界校验）与 `src/common/preview-file.ts`；工作台以 `canSaveText: false` 打开 `PreviewApp.vue`，支持主副窗口主题同步及 `onRequestDownload` 转填单文件复制草稿。

## 2. 本轮联调定位并修复的缺陷

1. **SQLite `audit_events` 约束遗漏 `'cancelling'` 状态（P1）**
   - 根因：`electron/main/storage-workbench/durable-copy-store.ts` 中 `audit_events.action` 的 `CHECK` 约束缺少 `'cancelling'`，导致用户点击 `TransferDrawer` 取消按钮调用 `requestCancel` 时抛出约束异常并使 `DurableCopyStore` 进入 `#faulted = true`，向上返回 `DATABASE_UNAVAILABLE`。
   - 修复：升级持久库结构版本至 `SCHEMA_VERSION = 3`，在 `#initialize()` 与新增的 `#migrateToThree()` 中将 `'cancelling'` 纳入 `audit_events.action` 约束；`recoverInterrupted` 同步纳入 `'cancelling'`；并在 `scripts/fixtures/durable-copy-store.cjs` 新增 `requestCancel -> cancelling -> markCancelled` 审计轨迹回归用例。
2. **`TransferDrawer` 嵌套确认弹窗意外关闭（P2）**
   - 根因：点击“请求取消”打开 `WorkbenchModals.vue` 的门户确认框（`app.confirmOpen`）后，点击确认触发了 `TransferDrawer.vue` 的 `DialogContent` 外部点击关闭逻辑。
   - 修复：在 `TransferDrawer.vue` 的 `DialogContent` 增加 `@interact-outside` / `@escape-key-down` 在 `app.confirmOpen` 期间拦截。
3. **运行提交流程中的取消竞态（P2）**
   - 根因：`CopyRunner.run()` 在等待 `rcd.call(compiled.method, ...)` 期间若发生 `requestCancel`，后续 `markSubmitted` 会因状态已转为 `cancelling` 冲突失败而未停止 rclone 作业。
   - 修复：在 `electron/main/storage-workbench/copy-runner.ts` 提交前及 `jobId` 返回后立即检查 `#cancelRequested(runId)`，触发后即刻停止远端作业并落库为 `cancelled`。
4. **真实 MinIO 批量删除与 `__XLDIR__` 目录清理适配（P1）**
   - 根因：真实 MinIO（`10.200.20.120:9000`）环境下：`DeleteObjects` 若无 `Content-Md5` 会返回 400 `MissingContentMD5`；`ListObjectsV2`（无 `Delimiter`）会隐藏 `__XLDIR__` 占位对象，且 `DeleteObjects` 删除 `prefix/__XLDIR__` 后回传的 `Deleted[].Key` 为 `prefix//`。
   - 修复：在 `createAwsS3ObjectClient` 注册 `POST ?delete` 的 `Content-Md5` 中间件并实现基于 `HeadObject` 的 `objectExists`；`previewDelete` 在列举后对缺失标记的目录补探 `${dirPrefix}__XLDIR__`；`executeDelete` 识别并核销 MinIO 归一化 `//` 删除回执；在 `scripts/verify-s3-ops.mjs` 新增对应回归断言。
5. **只读锁定配置 UI 一致性修正（P2）**
   - 根因：`ConnectionRepository.save()` 严格拒绝修改已锁定的连接（`CONNECTION_CONFIG_LOCKED`），但 `SettingsDialog.vue` 仍渲染会必定失败的“解除配置锁定”按钮。
   - 修复：移除 `SettingsDialog.vue` 中的无效解锁按钮并如实说明 `configLocked` 只读锁定策略。
6. **`allAuthorizedBuckets` 连接发起复制被误判 `SCOPE_DENIED`（P0）**
   - 根因：`electron/main/index.ts` 中 `trustedCopyContext()` 对 `allAuthorizedBuckets` 下发 `grant.bucket = ''`（且此前忽略 `configLocked` 写入限制），而 `electron/common/storage-workbench/copy-spec.ts` `location()` 使用 `grant.bucket === bucket` 精确匹配，导致用户全部已授权 Bucket 范围的连接在进入具体 Bucket 发起复制预演时必报 `SCOPE_DENIED`。
   - 修复：在 `copy-spec.ts` 支持 `grant.bucket === ''` 匹配任意合法 Bucket（仍受 `grant[access]` 与前缀边界校验），并在 `trustedCopyContext()` 修复 `allAuthorizedBuckets` 的 `write: !config.configLocked` 约束；同步在 `CopyWorkbenchView.vue` 为 Bucket 输入框挂载 `knownBuckets` 建议列表，在 `scripts/verify-copy-spec.mjs` 新增回归用例。

## 3. 验证环境与完整命令结果

测试平台：Windows 11 x64（`win32`）、Node `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；真实 S3 端点为 `http://10.200.20.120:9000`（区域 `cn-changsha-test`，Bucket `vod-mcptest01`）。

| 检查命令 | 覆盖范围与夹具条件 | 通过计数 |
| --- | --- | --- |
| `pnpm exec vue-tsc --noEmit --pretty false` | 前端与共享 TS/Vue 类型检查 | 退出码 0 |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:copy-spec` | 复制规格合同（含 `items` 多选、`[1]`、`local <-> local` 拒绝、`allAuthorizedBuckets` 通配桶、重叠校验） | 56 passed |
| `npm run verify:copy-runner` | `SpecCompiler`（含 `copyfile`、`items` 字面量 `IncludeRule` 转义）、`RcdService` | 7 checks passed |
| `npm run verify:preview-cancel` | 真实 MinIO dry-run 预演、截断、失败关闭、取消与 `CopyService` | 6 checks passed |
| `npm run verify:run-ipc` | 主窗口运行 IPC 守卫与一次性预览绑定 | 8 checks passed |
| `npm run verify:durable-copy-store` | Worker SQLite v3 迁移、状态机与 `requestCancel -> cancelled` 审计轨迹 | 41 passed |
| `npm run verify:local-roots` | 受控本地根白名单、`listEntries` 与 `resolvePreviewFile` `realpath` 校验 | 12 checks passed |
| `npm run verify:connection-repository` | 连接与独立凭据仓库（含 `remove` 与锁定拒绝） | 21 checks passed |
| `npm run verify:connection-repository-electron` | Windows Electron `safeStorage` 真加密跨进程重启与 v1->v2 迁移 | 4 phases passed |
| `npm run verify:main-browse` | 主进程 S3 只读浏览、游标绑定与 `__XLDIR__` 隐藏 | 13 checks passed |
| `npm run verify:s3-ops` | `S3ObjectOperationService`（创建目录、两阶段部分失败、过期/修订拒绝、签名 URL、MinIO `__XLDIR__` 探测与回执归一化） | 7 checks passed |
| `npm run verify:electron-workbench-ui` | 真实打包产物 Electron + CDP + MinIO 端到端全流程（AT-121 至 AT-130，零控制台与页面错误） | 21 checks passed |
| `npm run verify:storage-specs` | 全量规格文档索引与交叉引用 | 待文档写入后复核 |

## 4. 边界与保留说明

1. `executeDelete` 的 `partial` / `failed` 明细弹窗与 `PREVIEW_EXPIRED` 错误分支由 `npm run verify:s3-ops` 主进程合同夹具覆盖验证，端到端 UI 脚本验证了正常删除闭环。
2. 受控本地根目录仍为只读浏览与只读预览，不支持从工作台 UI 直接删除本地文件，防止误操作破坏宿主工作区。
3. `/legacy` 回退入口及其原有旧代码未纳入本次端到端写操作范围，仅验证从工作台安全切换与返回（AT-121d）。
