# Windows 挂载修复、文件夹拖拽上传、存储桶自动列举与连接分组主题验证记录

版本：0.23。日期：2026-12-22。关联：REQ-093 至 REQ-096、DS-22、WP-29、AT-147 至 AT-150。

## 1. 本轮缺陷定位与交付概要

1. **WP-29-A（Windows `rclone mount` 失败修复与脱敏错误回显，AT-147）**
   - 根因：从本机 `%APPDATA%\bucketview\workbench-mount-runtime\` 运行日志捕获到 `CRITICAL: --config: Failed to set "\\\\.\\nul" as config path: path consists entirely of separators`。Windows 上 Node.js 的 `os.devNull` 解析为 `\\.\nul`，导致 `rclone v1.74.1` 启动即退出；同时 `mount()` 探活循环在进程早退时未中止，结束后又以固定超时文案覆盖真实错误。
   - 修复：在 [mount-service.ts](../../../../electron/main/storage-workbench/mount-service.ts) 移除 `os.devNull`，改为在受控运行时目录创建私有空占位文件 `empty.conf`（仅占位，绝不写入凭据），同步设置 `RCLONE_CONFIG`、`RCLONE_CONFIG_BVMOUNT_ENV_AUTH=false` 与 `--config empty.conf`；探活期间监听 `onceExit` 早退立即中断等待，并通过 `#readSanitizedMountError` 抽取日志中经秘密脱敏的 `CRITICAL`/`ERROR` 摘要回填至 `statusNote` 与报错信息；补充 [SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue) `MOUNT_START_FAILED` 文案。
   - 回归验证：更新 [verify-mount-service.mjs](../../../../scripts/verify-mount-service.mjs) 验证 `--config empty.conf`（不含 `\\.\nul`）、早退立即中止及日志秘密 `<redacted>` 脱敏（5 checks passed）。

2. **WP-29-B（文件夹批量拖拽上传与目标行高亮定位，AT-148）**
   - 根因：[local-roots.ts](../../../../electron/main/storage-workbench/local-roots.ts) 对单个文件夹直接以自身为 `basePath` 并赋予 `selection: { kind: 'directory' }` 导致上传后丢失最外层目录名，且多文件夹或来自磁盘根目录的子项被 `isDriveOrFsRoot` 一律拒绝；[FileContentView.vue](../../../../src/workbench/components/FileContentView.vue) 未针对虚拟桶根目录、空目录容器及具体子目录行区分投放定位与高亮反馈。
   - 修复：重构 `LocalRootRegistry.authorizeSessionPaths` 支持盘符根目录直接子项、单文件夹、多文件夹及文件混拖，`access === 'read'` 对单文件夹改由父目录作 `basePath` 并以 `selection: { kind: 'items', items: [{ name, kind: 'directory' }] }` 保留外层文件夹名称；同步优化 [copy-preview.ts](../../../../electron/main/storage-workbench/copy-preview.ts) 对 `items` 选择逐目录 `operations/list(remote: dirItem.name)`，避免扫描整块盘符根目录；在 `FileContentView.vue`、`workbench-app.ts` 与 `workbench.css` 接入 `Files` 外部拖入识别（屏蔽侧栏连接拖拽干扰）、悬停子目录行（含折叠链目标前缀）及虚拟桶行高亮投放。
   - 回归验证：更新 [verify-local-roots.mjs](../../../../scripts/verify-local-roots.mjs) 验证单文件夹/盘符根子文件夹会话授权与根目录整盘拒绝（13 passed），并通过 Electron UI E2E 校验 `AT-131/AT-148`。

3. **WP-29-C（受控 `ListBuckets` 自动列举与模糊组合选择器，AT-149）**
   - 后端与 Preload：在 [connection-ipc.ts](../../../../electron/common/storage-workbench/connection-ipc.ts)、[s3-read-only-client.ts](../../../../electron/main/storage-workbench/s3-read-only-client.ts)、[connection-repository.ts](../../../../electron/main/storage-workbench/connection-repository.ts)、[connection-handler.ts](../../../../electron/main/storage-workbench/connection-handler.ts)、[preload/index.ts](../../../../electron/preload/index.ts) 与 [main/index.ts](../../../../electron/main/index.ts) 接入 `CONNECTION_IPC.listBuckets`（受 `createMainFrameGuard` 保护，支持已保存连接在主进程直接复用解密凭据而无需解锁，也支持新建/未锁表单与独立凭据只读列举，全链路零明文回流）。联调中定位并修复 `createS3ReadOnlyClient` 传入 `config` 而非 `config.publicConfig` 的编译报错。
   - 前端组件：新增 [BucketComboInput.vue](../../../../src/workbench/components/BucketComboInput.vue) 并统一接入 `SettingsDialog.vue`（连接作用域 Bucket、挂载 Bucket）与 `CopyWorkbenchView.vue`（源/目标 Bucket），支持自动探测与按修订/端点签名缓存、子串大小写不敏感模糊过滤、精确匹配后自动收起浮层避免遮挡相邻输入、以及失败平滑保留手输和手动刷新重试。

4. **WP-29-D（左侧连接分组管理、拖拽换组与 8 色主题区分，AT-150）**
   - 持久层与 IPC：`workbench-connections.json` schema v3 兼容扩展 `groups[]` 字段（持久化 `name`、`colorId` 与 `order`，支持空自定义分组跨重启留存），新增 `CONNECTION_IPC.listGroups`/`upsertGroup`/`deleteGroup`/`setGroup`，允许在不解除 `configLocked` 的前提下调整分组与组色，并严格校验 `expectedRevision`、递增 `revision`、追加 `'edit'` 审计历史并保持凭据密文与权限标志逐字节不变。
   - 交互与视觉：扩展 [WorkbenchContextMenu.vue](../../../../src/workbench/components/WorkbenchContextMenu.vue) 支持多级子菜单（`ContextMenuSub`）与色点；在 [WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue)、[WorkbenchModals.vue](../../../../src/workbench/components/WorkbenchModals.vue)、[workbench-app.ts](../../../../src/workbench/workbench-app.ts) 与 [workbench.css](../../../../src/workbench/workbench.css) 实现连接右键「添加到分组 / 新建分组并移入…」、分组头「切换分组主题色 / 重命名 / 删除」、HTML5 拖拽连接改分组高亮以及 8 套浅/深自适应分组色条主题。

## 2. 验证环境与完整实测结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0` / `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。以下全部检查均在最终编码修改后实测通过：

| 检查命令 | 覆盖范围与测试条件 | 通过结果 |
| --- | --- | --- |
| `npx vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:mount-service` | WP-13 + AT-147 Windows `empty.conf` 规避 `\\.\nul` 与早退日志脱敏 | 5 checks passed |
| `npm run verify:connection-repository` | Schema v3 分组持久化、无解锁 `setGroup`、密文不变性与 `listBuckets` 主进程守卫（夹具加密） | 29 checks passed |
| `npm run verify:connection-repository-electron` | Electron `safeStorage` 真实加密与跨进程重启恢复 | 4 phases passed |
| `npm run verify:local-roots` | 会话授权保留单文件夹外层名、盘符根直接子文件夹及越界拦截 | 13 checks passed |
| 其余 15 项独立合同脚本 | `verify:platform-retirement` (5)、`audit:platform-reliability` (5)、`verify:diagnostics` (6)、`verify:directory-ux` (4)、`verify:directory-navigation` (25)、`verify:file-list-window` (19)、`verify:storage-connections` (28)、`verify:main-browse` (13)、`verify:s3-ops` (8)、`verify:copy-spec` (59)、`verify:copy-runner` (10)、`verify:durable-copy-store` (43)、`verify:run-ipc` (10)、`verify:s3-config-catalog` (78 fields / 51 providers)、`verify:transfer-resume` (5) | 全部退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL 双节点 MinIO 批量迁移（AT-140~142）+ 完整 Electron UI E2E（AT-121~150、AT-057-UI、AT-030/031/WP-13、AT-070~075、AT-105~111，零 SKIP） | 8 bulk + 31 UI checks passed (`runUuid=6628af94`) |
| WSL Docker 容器与网络核查 | 运行后检查 `docker ps -a --filter name=bv-` 与 `docker network ls --filter name=bv-` | 零残留（空表） |
| `npm run verify:storage-specs` | 全量 24 份规格文档索引、定义闭合、本地链接与代码块校验 | 退出码 0 |
