# WP-26 快捷传输、同步策略、任务复用与 S3 高级配置验证记录

版本：0.16。日期：2026-12-14。关联：REQ-080、REQ-081、REQ-082、REQ-083、DS-19、WP-26、AT-131 至 AT-135。

## 1. 本轮交付概要

1. **WP-26-A（S3 视图快捷上传/下载与会话临时授权，AT-131）**：新增主进程内存级 `SessionLocalGrant` 与受控 IPC（`LOCAL_ROOT_IPC.pickUpload`、`pickDownloadDir`、`authorizePaths` 及 Preload `webUtils.getPathForFile` 封装 `extractDropPaths`）；在 `CopySpec` 按 `read`/`write` 隔离会话临时授权并限制单文件授权不可扩权至同目录其他文件或整目录；`StorageView.vue` 与 `FileContentView.vue` 接入文件/目录上传、拖拽上传与一键下载，重启不写回 `workbench-local-roots.json` 且不触碰旧版 `window.storage` 队列。
2. **WP-26-B（`copy` / `move` / `sync` 扩展与传输控制选项，AT-132、AT-133）**：扩展 `CopyExecutionSpec`（`schemaVersion: 2`）至 `operation: 'copy' | 'move' | 'sync'` 及严格校验的 `options`（`transfers` 1..16、`bwlimitKbps` `null | 64..1048576`、`conflictPolicy` `'overwrite' | 'skipExisting' | 'updateNewer'`）；`SpecCompiler` 映射为 `operations/copyfile`、`operations/movefile`、`sync/copy`、`sync/move`、`sync/sync` 与 RC `_config` 参数；`copy-preview.ts` 对齐源/目标列表标示 `add`/`update`/`skip`/`delete` 动作与数量统计；`run-handler.ts` 在主进程及 `CopyWorkbenchView.vue` 双重阻断空源 `sync`（`SYNC_EMPTY_SOURCE_BLOCKED`）。
3. **WP-26-C（SQLite v4 持久化任务定义与策略预设，AT-134）**：`DurableCopyStore` 升级至 `SCHEMA_VERSION = 4`（含 `#migrateToFour()` 无损迁移、`task_definitions`、`policy_presets` 及 `approval_records`/`job_runs` 的 `origin`/`definition_id`/`definition_revision`）；新增 `TASK_IPC` 与 `window.workbenchTasks`，拒绝保存明文凭据或 `SessionLocalGrant` 临时路径（`SESSION_GRANT_NOT_PERSISTABLE`），每次运行均按实时连接修订、凭据与本地白名单生成一次性预览并记录 `origin: 'savedDefinition'`。
4. **WP-26-D（S3 供应商目录模板、白名单高级参数与凭据轮换，AT-135）**：新增 `src/common/s3-provider-catalog.ts` 覆盖 rclone v1.74.1 的 51 个 S3 供应商目录与非破坏性模板差异提示；`src/common/storage-connection.ts` 与 `ConnectionRepository` 持久化可选 `s3Provider` 与白名单 `advancedConfig`（`chunkSize`、`uploadCutoff`、`copyCutoff`、`uploadConcurrency`、`listChunk`、`acl`、`storageClass`、`serverSideEncryption`、`disableChecksum`、`requesterPays`、`noCheckBucket`），并同步生效至 `SpecCompiler`、`S3ReadOnlyClient` 与 `S3ObjectOperationService`；`SettingsDialog.vue` 显式锁定未验证高风险分类，并保留真实独立凭据创建/改名/选择性轮换/引用保护删除。

## 2. 本轮联调定位并修复的缺陷

1. **隔离编译校验脚本对运行时跨目录及 `rootDir` 边界的兼容性（P2）**
   - 根因：`scripts/verify-copy-runner.mjs` 与 `scripts/verify-storage-connections.mjs` 分别将 `spec-compiler.ts` 和 `src/common/storage-connection.ts` 单文件转译运行；同时 `scripts/verify-preview-cancel.mjs` 以 `rootDir: electron` 编译主进程模块，从 `spec-compiler.ts` 引用 `../../../src/common/storage-connection` 的类型也会触发 TS6059 `rootDir` 错误。
   - 修复：在 `electron/main/storage-workbench/spec-compiler.ts` 仅使用 `import type` 并定义结构等价的 `S3AdvancedEndpointOptions` 接口（无需跨出 `electron/` 目录引用），在 `src/common/storage-connection.ts` 内聚 S3 供应商与白名单高级参数校验集合。
2. **`CopyStoreClient` 任务/预设方法参数二次包装缺陷（P1）**
   - 根因：`electron/main/storage-workbench/copy-store-client.ts` 中 `listTasks`、`getTask`、`deleteTask`、`listPresets`、`deletePreset` 将调用方传入的 `{ actorId, ... }` 对象二次包装成 `{ actorId: { actorId, ... } }`，导致 Worker `DurableCopyStore` 标识符校验抛出 `INVALID_REQUEST`。
   - 修复：统一 `CopyStoreClient` 任务与预设方法签名为单参数 `input` 透传（与 `getRun`/`listRuns` 一致），并在 `scripts/verify-electron-workbench-ui.mjs` 的 AT-134/AT-125 跨重启链路完成完整写入、查询与运行归属回归。
3. **MinIO `DeleteObjects` 批量删除偶发省略单条 `<Deleted>` 回执缺陷（P1）**
   - 根因：`AT-129` 在真实 MinIO（`10.200.20.120:9000`）批量删除含 `wp25-folder/__XLDIR__` 与 `item-b [1].txt` 时，MinIO 服务端在 `Quiet: false` 下偶发仅返回其中一条 `<Deleted>` 节点且不返回 `<Error>`，导致 `S3ObjectOperationService.executeDelete` 误报 `DELETE_UNCONFIRMED`。
   - 修复：在 `electron/main/storage-workbench/s3-object-ops.ts` 对既不在 `deletedKeys` 也无错误码的条目，若客户端提供 `objectExists`（`HeadObjectCommand`），进一步核实远端对象是否确已返回 404；确认消失才计入成功，仍存在或探测异常仍严格保留 `DELETE_UNCONFIRMED`；同步在 `scripts/verify-s3-ops.mjs` 新增“未回执已删 vs 未回执仍存在”回归用例。
4. **AT-126d 取消测试与 AT-129 异步面板刷新测试时序竞态（P2）**
   - 根因：启用 `options.transfers`/`bwlimitKbps` 后，`AT-126d` 的 120 个小文件（434 KB）在默认不限速下 1.5s 内即全部传完，导致点击确认取消时已处于 `succeeded`（`APPROVAL_CONFLICT`）；`AT-129` 在弹窗刚关闭时异步 `refreshMatchingS3Panes` 尚未落盘。
   - 修复：在 `AT-126d` 显式配置 `transfers = 1` 与 `bwlimitKbps = 64` 稳定制造约 7 秒运行中窗口（同时真实验证了限速参数生效）；在 `AT-129` 改用 Playwright `waitFor({ state: 'detached' })` 等待异步刷新完成。

## 3. 验证环境与完整命令结果

测试平台：Windows 11 x64（`win32`）、Node `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；真实 S3 端点为 `http://10.200.20.120:9000`（区域 `cn-changsha-test`，Bucket `vod-mcptest01`）。

| 检查命令 | 覆盖范围与夹具条件 | 通过计数 |
| --- | --- | --- |
| `pnpm exec vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 退出码 0 |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:copy-spec` | `copy`/`move`/`sync`、传输选项越界、会话临时授权 `read`/`write` 隔离、`allAuthorizedBuckets` | 58 passed |
| `npm run verify:copy-runner` | `SpecCompiler`（`movefile`/`sync`/`_config`/白名单 `s3Provider` 与 `advancedConfig`） | 9 checks passed |
| `npm run verify:preview-cancel` | 真实 MinIO dry-run 预演、截断、失败关闭、取消与 `CopyService` | 6 checks passed |
| `npm run verify:run-ipc` | 主窗口运行/任务 IPC 守卫、空源 `sync` 阻断、`SESSION_GRANT_NOT_PERSISTABLE` 与 `savedDefinition` 归属 | 10 checks passed |
| `npm run verify:durable-copy-store` | Worker SQLite v3->v4 迁移、`TaskDefinition`/`PolicyPreset` CRUD、秘密/临时路径拒绝与 `savedDefinition` | 43 passed |
| `npm run verify:local-roots` | 本地白名单目录校验、会话临时授权隔离及重启清空校验 | 13 checks passed |
| `npm run verify:connection-repository` | 连接与独立凭据仓库（含 `s3Provider` 与白名单 `advancedConfig` 持久化及重载） | 22 checks passed |
| `npm run verify:connection-repository-electron` | Windows Electron `safeStorage` 真加密跨进程重启与 v1->v2 迁移 | 4 phases passed |
| `npm run verify:main-browse` | 主进程 S3 只读浏览、游标绑定与 `__XLDIR__` 隐藏 | 13 checks passed |
| `npm run verify:s3-ops` | `S3ObjectOperationService`（创建目录、两阶段部分失败、`HeadObject` 二次核销与 `DELETE_UNCONFIRMED` 保留） | 8 checks passed |
| `npm run verify:s3-config-catalog` | `rclone v1.74.1` 78 个 S3 字段与 51 个供应商目录校验 | 78 fields / 51 providers passed |
| `npm run verify:storage-connections` | 连接模型与 `s3Provider`/白名单 `advancedConfig`/未验证字段拒绝校验 | 28 checks passed |
| `npm run verify:electron-workbench-ui` | 真实打包产物 Electron + CDP + MinIO 端到端全流程（AT-121 至 AT-135，含重启任务持久保留，零控制台/页面错误） | 25 checks passed |
| `npm run verify:storage-specs` | 全量规格文档索引与交叉引用 | 21 documents / 308 definitions / 1674 references / 129 local links passed |

## 4. 边界与保留说明

1. 原生系统文件/文件夹多选弹窗（`pickUpload`/`pickDownloadDir`）在无头自动化中依赖主进程单元测试桩件（`scripts/verify-local-roots.mjs`），端到端 Electron UI 测试通过 `window.workbenchLocalRoots.authorizePaths` 覆盖真实单文件会话授权、`read` 作用域检查及不写回持久本地根、重启清理行为。
2. S3 仅开放已验证的白名单高级字段与 51 个供应商目录模板；自定义 TLS 证书/跳过校验、STS/IAM 角色托管、SSE-C 与 `encoding`/`v2_auth`/时间旅行检索保持锁定并标示原因，禁止写入配置仓库。
3. 新建与编辑 `TaskDefinition` 与 `PolicyPreset` 仅支持显式手动预演执行，不提供后台无人值守 Cron 调度；如未来接入定时调度，需另立规格并通过可信节点审计论证。
