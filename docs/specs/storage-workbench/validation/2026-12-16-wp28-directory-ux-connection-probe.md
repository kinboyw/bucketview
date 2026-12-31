# WP-28 目录浏览体验迁移与连接只读连通性测试验证记录

版本：0.18。日期：2026-12-16。关联：REQ-089 至 REQ-092、DS-21、WP-28、AT-143 至 AT-146。

## 1. 本轮交付概要

1. **WP-28-A（主进程只读连通性测试与 `legacyLockReview` 确认清除，AT-146）**：
   - 在 [connection-ipc.ts](../../../electron/common/storage-workbench/connection-ipc.ts)、[connection-repository.ts](../../../electron/main/storage-workbench/connection-repository.ts)、[s3-read-only-client.ts](../../../electron/main/storage-workbench/s3-read-only-client.ts)、[connection-handler.ts](../../../electron/main/storage-workbench/connection-handler.ts) 及 Preload 暴露 `testConnection` 与 `clearReviewFlag`，均受 `createMainFrameGuard` 与 `expectedRevision` 保护。
   - `probeS3ConnectionReadOnly` 仅在主进程解密凭据并执行有界只读探测（`allAuthorizedBuckets` 使用 `ListBuckets MaxBuckets=10`，其余使用 `ListObjectsV2 MaxKeys=1`），绝不写入探针文件或暴露明文凭据，并在结果文案显式声明“不代表具备写入权限”。
   - `clearReviewFlag` 支持在保持 `configLocked: true` 与 `dataReadOnly: true` 的前提下清除 `legacyLockReview` 迁移提醒，保留密文封套逐字节不变，生成递增修订并记录 `'edit'` 审计历史；[SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 接入“只读测试连通”与“确认保留只读并清除提醒”按钮。
2. **WP-28-B（局部聚类差异缩写与非阻塞多级空目录合并，AT-143、AT-145）**：
   - 新增纯函数模块 [directory-display-format.ts](../../../src/common/directory-display-format.ts) 与共用渲染组件 [DirectoryNameLabel.vue](../../../src/workbench/components/DirectoryNameLabel.vue)，按字典序邻近聚类计算局部共同前缀（阈值 `>= 6`），在超长时保留首锚点（6–8 字符）+ `…` + 首次分歧聚焦高亮（`.bv-dir-diff`），并在 `title` / `aria-label` 保留完整原始名称；已统一复用至 [NavigationTree.vue](../../../src/workbench/components/NavigationTree.vue) 与透视浮层。
   - 在 [workbench-workspace.ts](../../../src/workbench/workbench-workspace.ts) 与 [FileContentView.vue](../../../src/workbench/components/FileContentView.vue) 新增非阻塞后台单链目录探测（每页上限 `CHAIN_FOLD_MAX_ITEMS = 40`、最大深度 `CHAIN_FOLD_MAX_DEPTH = 6`、并发 `CHAIN_FOLD_CONCURRENCY = 2`），绝不改写底层 `WorkbenchEntry.name`/`objectName`，绑定 `paneId`/`listGeneration`/`location`/`window.generation` 防晚到串写，并在目录切换、刷新、新建文件夹与删除后清理提示缓存；列表行淡色展示 `/b/c/d` 折叠尾缀并支持点击/双击直达末端，面包屑支持直接回访任意中间层。
3. **WP-28-C（轻量 `>` 目录透视与安全三角级联浮层，AT-144）**：
   - 移除目录文字行整行 `mouseenter` 自动展开（避免日常划过误触发请求），在目录行内悬停或聚焦时显示轻量 `>` 触发器（`.bv-dir-peek-btn`）。
   - 在 [directory-chain-fold.ts](../../../src/common/directory-chain-fold.ts) 与 [FileContentView.vue](../../../src/workbench/components/FileContentView.vue) 通过 `Teleport` 浮层实现安全三角斜向移动防误闭（`isInSafeTriangle`）、视口边缘自动翻转（`computeSubmenuPlacement`）、首页分页上限披露（`nextCursor` 时引导查看左侧目录树）、点击直达以及 `Escape`/外部点击/上下文变更立即收起。

## 2. 本轮联调定位并修复的细节问题

1. **短锚点比例导致 8 字符语义前缀边界被连字符前截断（P3，UI 实测暴露）**
   - 根因：`formatSiblingDirectoryNames` 当 `budget = 26` 时按 `Math.floor(26 * 0.3) = 7` 截断，使得类似 `service-prod-...` 的锚点只保留到 `service`（缺少第 8 位 `-`），可读性略弱且 `getByRole('menuitem', { name: /service-.*1/ })` 在长名集群未命中。
   - 修复：调整为 `Math.min(8, Math.max(6, Math.floor(budget * 0.35)))`（在 `budget = 26` 时完整保留 8 字符前缀 `service-`），并在 [verify-directory-ux.mjs](../../../scripts/verify-directory-ux.mjs) 与 [verify-electron-workbench-ui.mjs](../../../scripts/verify-electron-workbench-ui.mjs) 同步验证完整 `title` 属性与前缀聚焦结果。
2. **E2E 用例中 `AT-135` 修改 `storage_class: STANDARD_IA` 影响后续向单节点 MinIO 写入（测试夹具依赖顺序）**
   - 根因：在未启用分层存储的隔离单节点 MinIO 上，先执行 `AT-135` 把 `MinIO-E2E` 的高级配置设为 `storage_class: STANDARD_IA` 会导致后续上传报 `ENGINE_FAILED`。
   - 修复：将 `wp28-ux` 传输与 `AT-143/AT-144/AT-145` 验证调整至 `AT-134` 后、`AT-135/AT-146` 前执行，确保两者独立可复现且 `AT-146` 直接在修改后的配置下验证只读连通探针。

## 3. 验证环境与完整命令结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。

| 检查命令 | 覆盖范围与夹具条件 | 通过计数 |
| --- | --- | --- |
| `npm run verify:directory-ux` | 局部聚类差异聚焦、短同前缀高亮、孤立超长省略、安全三角与边缘翻转 | 4 checks passed |
| `npm run verify:connection-repository` | Schema v3、挑战解锁、历史/墓碑、命名回填、`testConnection` IPC 守卫与 `clearReviewFlag` 不动密文 | 28 checks passed |
| `npm run verify:storage-connections` | 连接模型与 `legacyReadonly`、`s3Provider`/白名单字段校验 | 28 checks passed |
| `npm run verify:directory-navigation` | 左侧目录树有界游标与展开/定位合同 | 退出码 0 |
| `npm run verify:file-list-window` | 有界文件列表窗口与选择上限合同 | 退出码 0 |
| `npm run verify:main-browse` | 主进程 S3 只读分页、游标绑定与脱敏日志 | 13 checks passed |
| `npx vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL MinIO 双节点批量迁移（AT-140~142）+ 完整 Electron UI 实机回归（AT-121~146，零 SKIP） | 8 bulk + 26 UI checks passed |
| `npm run verify:storage-specs` | 全量规格文档索引、术语与跨文档引用校验 | 退出码 0 |
