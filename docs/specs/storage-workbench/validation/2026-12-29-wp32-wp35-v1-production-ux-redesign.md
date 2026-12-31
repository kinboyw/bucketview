# 1.0 生产级交互减负、双栏协同、设置扁平化与 S3 对象编辑闭环验证记录

版本：0.27。日期：2026-12-29。关联：REQ-101 至 REQ-104、DS-24、WP-32、WP-33、WP-34、WP-35、AT-155 至 AT-158。

## 1. 本轮交付与修复概要

1. **交互原型归档与 `DS-24` 规范冻结**
   - 将 1.0 生产级高保真交互原型归档至 [index.html](../../../prototypes/v1-production-redesign/index.html)、[preview.png](../../../prototypes/v1-production-redesign/preview.png) 与 [README.md](../../../prototypes/v1-production-redesign/README.md)。
   - 新增 [24-v1-production-ux-redesign.md](../24-v1-production-ux-redesign.md)（`DS-24`），通过 `python scripts/ste-lint.py` 校验（0 violations，802 words），并同步更新 [01-requirements.md](../01-requirements.md)、[04-development-plan.md](../04-development-plan.md)、[05-acceptance.md](../05-acceptance.md) 与 [README.md](../README.md)。

2. **WP-32（轻重传输分流、常驻迷你进度条、主进程默认下载目录与去黑话清洗，REQ-101 / AT-155）**
   - **主进程默认下载目录授权**：在 [local-root-ipc.ts](../../../../electron/common/storage-workbench/local-root-ipc.ts)、[local-roots.ts](../../../../electron/main/storage-workbench/local-roots.ts)、[local-root-handler.ts](../../../../electron/main/storage-workbench/local-root-handler.ts)、[preload/index.ts](../../../../electron/preload/index.ts) 与 [main/index.ts](../../../../electron/main/index.ts) 新增 `pickDefaultDownloadDir`、`setDefaultDownloadDir` 与 `authorizeDefaultDownload`，独立持久化于 `workbench-local-roots.json`（不污染 `roots[]` 浏览目录列表），每次一键下载时动态复核 `W_OK` 并签发短期写入 `SessionLocalGrant`。
   - **轻重传输分流与迷你状态栏**：新增 `46px` 底部常驻 [MiniTransferBar.vue](../../../../src/workbench/components/MiniTransferBar.vue) 与 `440px` 右侧滑出 [QuickTransferPreflightDrawer.vue](../../../../src/workbench/components/QuickTransferPreflightDrawer.vue)；保持 `RUN_IPC.preview -> start` 单次消费合同不变，对无覆盖/无删除且清单完整的 `copy` 操作自动完成后台批准入队并留在文件浏览视图，对同名冲突或 `move`/`sync` 滑出右侧抽屉就地确认；保留 `CopyWorkbenchView.vue` 承载复杂任务编排，并在 [StorageView.vue](../../../../src/workbench/components/StorageView.vue) 提供「下载到默认目录 / 另存到指定目录…」分裂下载按钮。
   - **全局去黑话清洗**：清理 `TransferDrawer.vue`、`CopyWorkbenchView.vue`、[SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue)、[StorageView.vue](../../../../src/workbench/components/StorageView.vue) 与 [WorkbenchModals.vue](../../../../src/workbench/components/WorkbenchModals.vue) 中外露的 `WP-*`、`R1/R2/R3`、`adHoc`、`SQLite`、`5Hz 环形缓冲`、`safeStorage` 与裸内部错误码，同时保留 `ObjectKey`、`s3://`、`ETag`、`Content-Type`、`Cache-Control`、`x-amz-meta-*` 标准术语及 `data-error-code` 结构化测试属性。

3. **WP-33（双栏差异对比、跨面板拖拽投放、有界远端递归检索与持久化路径书签，REQ-102 / AT-156）**
   - **双栏差异对比与跨栏拖拽**：在 [WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue)、[FileContentView.vue](../../../../src/workbench/components/FileContentView.vue) 与 [workbench-app.ts](../../../../src/workbench/workbench-app.ts) 新增 `36px` 双栏对比工具条（`全部 / 仅源端 / 内容有差异`、行内 `.bv-diff-pill` 差异胶囊、一键勾选/同步差异项）以及基于独立 MIME `application/x-bv-entries` 的跨栏文件/目录拖拽投放（与 OS `Files` 及侧栏连接排序拖拽严格隔离）。
   - **主进程有界远端递归检索**：在 [browse-ipc.ts](../../../../electron/common/storage-workbench/browse-ipc.ts)、[s3-read-only-client.ts](../../../../electron/main/storage-workbench/s3-read-only-client.ts)、[read-only-browse.ts](../../../../electron/main/storage-workbench/read-only-browse.ts) 与 [browse-handler.ts](../../../../electron/main/storage-workbench/browse-handler.ts) 新增 `BROWSE_IPC.search` 与 `cancelSearch`，单批硬限制最多扫描 `5000` 个对象、返回 `500` 条匹配项，支持会话绑定的续扫游标、`AbortController` 随时中断及 `scopePolicy` 边界校验。
   - **主进程持久化路径书签**：新增 [bookmark-ipc.ts](../../../../electron/common/storage-workbench/bookmark-ipc.ts) 与 [bookmark-store.ts](../../../../electron/main/storage-workbench/bookmark-store.ts)（`workbench-bookmarks.json`），接入地址栏星标开关与左侧栏「常用路径书签」直达分区，并在连接永久清理（`purgeTombstone` / 会话连接删除）或本地目录移除时自动清理孤儿书签。

4. **WP-34（四栏扁平配置中心、五大服务商快捷卡与侧栏挂载/锁状态前置，REQ-103 / AT-157）**
   - **配置中心扁平化**：重构 [SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue) 为 `196px` 四项扁平纵向一级导航（`连接与凭据`、`磁盘挂载管理`、`下载与通用设置`、`运行环境与组件`），消除原三层横向页签嵌套；新建连接提供 `阿里云 OSS / 腾讯云 COS / Cloudflare R2 / MinIO / AWS S3` 5 张快捷预设卡片并默认展开内联密钥录入，高级 S3 参数、配额与 20 条修改历史全部改为默认折叠 `<details>`，共享凭据轮换、旧版命名回填与回收站作为二级工具视图完整保留。
   - **侧栏挂载徽标与锁状态视觉分离**：新增 `MOUNT_IPC.openInExplorer`（[mount-ipc.ts](../../../../electron/common/storage-workbench/mount-ipc.ts)、[mount-handler.ts](../../../../electron/main/storage-workbench/mount-handler.ts)），在侧栏连接行直接展示已挂载盘符绿标（左键打开资源管理器、右键打开或安全卸载），并用中性灰锁图标（`configLocked`）与琥珀色 `只读` 胶囊（`dataReadOnly`）清晰区分配置防误改锁与数据只读保护。

5. **WP-35（S3 对象元数据编辑、预览窗文本保存回写、多选批量分享与传输过滤规则，REQ-104 / AT-158）**
   - **S3 对象头与元数据编辑**：在 [s3-ops-ipc.ts](../../../../electron/common/storage-workbench/s3-ops-ipc.ts)、[s3-object-ops.ts](../../../../electron/main/storage-workbench/s3-object-ops.ts) 与 [WorkbenchModals.vue](../../../../src/workbench/components/WorkbenchModals.vue) 新增 `updateObjectMetadata`（`CopyObjectCommand` + `MetadataDirective: 'REPLACE'`），支持编辑 `Content-Type`、`Cache-Control` 与清洗后的 `x-amz-meta-*`（最多 32 项），校验 `expectedRevision`、`!dataReadOnly`、`scopePolicy` 与 `expectedETag`（冲突返回 `ETAG_CONFLICT`）。
   - **预览窗文本编辑回写与并发冲突拦截**：新增 `S3_OPS_IPC.putTextObject`（限制 UTF-8 体积 `<= 2 MiB`，强制校验 `expectedETag` 防覆盖并触发定向 VFS 挂载刷新），打通 [PreviewApp.vue](../../../../src/preview/PreviewApp.vue)、[TextEditor.vue](../../../../src/views/TextEditor.vue)、[preview.ts](../../../../electron/common/preview.ts) 与主窗 `onSaveText` / `saveTextResult` 双向回执。
   - **多选批量预签名分享与传输过滤预设**：支持在 [FileContentView.vue](../../../../src/workbench/components/FileContentView.vue) 多选 `1..100` 个 S3 文件批量生成换行拼接的预签名 URL；在 [copy-spec.ts](../../../../electron/common/storage-workbench/copy-spec.ts)、[durable-copy-store.ts](../../../../electron/main/storage-workbench/durable-copy-store.ts)、[spec-compiler.ts](../../../../electron/main/storage-workbench/spec-compiler.ts) 与 [copy-preview.ts](../../../../electron/main/storage-workbench/copy-preview.ts) 支持 `includePatterns` / `excludePatterns`（空列表保持原有规格 SHA-256 摘要不变，且 `items` 模式下锚定子路径防止越界扩权）及 `.DS_Store`、`*.tmp`、`.git/**`、`node_modules/**` 快捷预设。

6. **联调定位与修复的缺陷及回归沉淀**
   - **`WorkbenchContextMenu.vue` 内联数组 `:scope` 引用抖动导致右键菜单误关**：父组件任意响应式重绘（如 Toast 消失或输入框失焦）会传入新数组引用触发 `open.value = false`；现改为通过 `serializeScope()` 按序列化值比较，仅在真实作用域值变化时收起菜单。
   - **`MiniTransferBar.vue` 新快捷传输预演期短暂残留上一轮完成态**：发起新快捷传输进入 `quickTransferBusy` 期间，若存在上一轮 `latestBarRunId` 会短暂显示“传输已完成”；现优先渲染 `quickTransferBusy && !activeRuns.length` 准备态并在新预演/启动入口重置 `latestBarRunId`，同时为 `knownRunStatuses` 增加防旧态覆盖保护。
   - **远端检索点击「返回当前列表」残留搜索词过滤本地视图**：在 [workbench-workspace.ts](../../../../src/workbench/workbench-workspace.ts) 的 `resetRemoteSearch(pane, true)` 中同步清空 `browser.search`，避免返回当前目录列表后被远端关键字误过滤为空。

## 2. 验证环境与完整实测结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0` / `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。以下全部检查均在最终代码构建后实测通过：

| 检查命令 | 覆盖范围与测试条件 | 通过结果 |
| --- | --- | --- |
| `python scripts/ste-lint.py docs/specs/storage-workbench/24-v1-production-ux-redesign.md` | `DS-24` ASD-STE100 受控技术英语规范句长与禁用词结构检查 | 0 violations (802 words) |
| `npx vue-tsc --noEmit --pretty false` | 前端、预览窗、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:local-roots` | 本地白名单目录、会话授权与新增持久化 `defaultDownloadDir` 独立授权合同 | 14 checks passed |
| `npm run verify:main-browse` | 只读 S3 浏览会话、`BROWSE_IPC.search` 5000 上限递归检索/取消与 `BookmarkStore` 孤儿清理合同 | 15 checks passed |
| `npm run verify:s3-ops` | `signReadUrl`、`headObject`、`renameObject`、`updateObjectMetadata` 与 `putTextObject`（含 `ETAG_CONFLICT` / 2 MiB 上限 / 只读拒绝） | 13 checks passed |
| `npm run verify:copy-spec` | `CopyExecutionSpec` 纯模型校验、包含/排除过滤通配符与空规则摘要不变性 | 60 passed |
| 其余 14 项独立合同脚本 | `verify:storage-connections` (28)、`verify:connection-repository` (29)、`verify:connection-repository-electron` (4 phases)、`verify:mount-service` (5)、`verify:copy-runner` (10)、`verify:durable-copy-store` (43)、`verify:run-ipc` (10)、`verify:transfer-resume` (5)、`verify:diagnostics` (6)、`verify:platform-retirement` (5)、`audit:platform-reliability` (5)、`verify:directory-ux` (5)、`verify:s3-config-catalog` (78 fields / 51 providers) | 全部退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL 双节点 MinIO 批量迁移（AT-140 至 AT-142）+ 完整 Electron UI E2E（含 AT-155 至 AT-158 默认下载静默入队、冲突滑出预演抽屉、双栏对比同步、远端检索、路径书签跨重启、四栏配置中心与服务商预设、S3 元数据编辑、预览窗文本回写与 `ETAG_CONFLICT` 拦截、批量预签名分享及过滤规则预设，零 SKIP） | 8 bulk + 39 UI checks passed (`runUuid=79b24025`) |
| WSL Docker 容器与网络核查 | 运行后检查 `wsl -- docker ps -a --filter name=bv-` 与 `wsl -- docker network ls --filter name=bv-` | 零残留（空表） |
| `npm run verify:storage-specs` | 全量规格与验证文档索引、定义闭合、本地链接与代码块校验 | 退出码 0 |
