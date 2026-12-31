# 文件列表后缀列、格式图标与工作台 UI P1/P2 收口验证记录

版本：0.25。日期：2026-12-26。关联：DS-17、DS-21、DS-23、WP-28、WP-30。

## 1. 本轮交付与修复概要

1. **文件后缀提取与格式图标体系（WP-31 / [file-format.ts](../../../../src/common/file-format.ts)）**
   - 新增 `extractFileExtension` 与 `resolveFileFormat`，支持多段压缩后缀识别（`.tar.gz`、`.tar.bz2`、`.tar.xz`、`.tar.zst`）、无后缀与 Dotfile（如 `.gitignore`）边界保护，以及 13 类格式分类（`bucket`、`directory`、`image`、`video`、`audio`、`pdf`、`spreadsheet`、`document`、`archive`、`code`、`text`、`model`、`binary`）。
   - 在 [FileContentView.vue](../../../../src/workbench/components/FileContentView.vue) 与 [workbench.css](../../../../src/workbench/workbench.css) 中为单栏与双栏视图统一增加可排序「后缀」列（`.bv-ext-pill` 胶囊展示，支持按扩展名正/倒序且目录优先），并在名称列渲染对应分类着色图标（图片/视频/音频/表格/压缩包/代码/PDF/文档/3D 模型）及可访问「类型」分类标签。
   - 在 [verify-directory-ux.mjs](../../../../scripts/verify-directory-ux.mjs) 新增后缀提取与格式分类单元测试（5 checks passed），并在 [verify-electron-workbench-ui.mjs](../../../../scripts/verify-electron-workbench-ui.mjs) 增加单/双栏「后缀」列、`.txt`/`.csv` 胶囊与列排序 E2E 校验。

2. **UI 与交互 P1 / P2 打磨（对照 Ardot 设计稿评审收口）**
   - **视觉层级还原（[workbench.css](../../../../src/workbench/workbench.css)、[views.css](../../../../src/workbench/views.css)、[NavigationTree.vue](../../../../src/workbench/components/NavigationTree.vue)）**：恢复侧栏连接名、双栏面板标题与表格列头字重（`font-weight: 500`）；文件夹图标统一采用浅蓝半填充 `.bv-folder-icon`（亮/暗主题自适应）。
   - **浏览路径与状态栏收敛（[StorageView.vue](../../../../src/workbench/components/StorageView.vue)、[WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue)）**：深路径面包屑超过 4 级时自动折叠中间层级为可点击展开的 `…` 按钮；移除搜索框占用输入宽度的 `::after` 伪元素并改为描述性占位提示；双栏底部 `.copy-direction` 栏新增源端实时「已选择 N 项」状态胶囊。
   - **弹窗与抽屉分层降噪（[SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue)、`TransferDrawer.vue`）**：
     - 连接详情页切分为「连接配置与参数 / 配置修改历史（N/20）」双子页签，减少表单纵向滚动负担。
     - 传输抽屉卡片主标题改为方向摘要（`OPERATION · 源 → 目标`）并补充完成态 `.wb-status.ok` 绿标、运行中实时进度条 `value/max` 计算，以及折叠隐藏内部工程字段的 `<details class="wb-diag-fold">`。
   - **加载骨架态、空目录 CTA、目录列表语法统一与键盘导航（[FileContentView.vue](../../../../src/workbench/components/FileContentView.vue)）**：目录加载期间渲染 5 行 `.bv-skeleton-row` 骨架；空目录保留可读文案并提供快捷「上传文件 / 新建文件夹」按钮；未折叠目录行统一复用 `DirectoryNameLabel` 差异前缀高亮；文件列表支持 `ArrowUp` / `ArrowDown` / `Home` / `End` / `Enter` / `Space` 键盘操作；侧栏、树箭头与 Toast 补充受 `prefers-reduced-motion` 保护的过渡动画。

## 2. 验证环境与完整实测结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0` / `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。以下全部检查均在最终编码修改后实测通过：

| 检查命令 | 覆盖范围与测试条件 | 通过结果 |
| --- | --- | --- |
| `npx vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:directory-ux` | 目录聚类省略、安全三角、以及新增文件后缀与格式分类合同 | 5 checks passed |
| 其余 18 项独立合同脚本 | `verify:s3-ops` (12)、`verify:storage-connections` (28)、`verify:connection-repository` (29)、`verify:connection-repository-electron` (4 phases)、`verify:main-browse` (13)、`verify:local-roots` (13)、`verify:mount-service` (5)、`verify:copy-spec` (59)、`verify:copy-runner` (10)、`verify:durable-copy-store` (43)、`verify:run-ipc` (10)、`verify:diagnostics` (6)、`verify:transfer-resume` (5)、`verify:directory-navigation` (25)、`verify:file-list-window` (19)、`verify:s3-config-catalog` (78 fields / 51 providers)、`verify:platform-retirement` (5)、`audit:platform-reliability` (5) | 全部退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL 双节点 MinIO 批量迁移（AT-140~142）+ 完整 Electron UI E2E（含后缀列排序与胶囊展示、格式图标、双栏底栏选中计数、设置历史子页签、传输抽屉分层与 AT-121~154 全项，零 SKIP） | 8 bulk + 35 UI checks passed (`runUuid=78b61d5d`) |
| WSL Docker 容器与网络核查 | 运行后检查 `docker ps -a --filter name=bv-` 与 `docker network ls --filter name=bv-` | 零残留（空表） |
| `npm run verify:storage-specs` | 全量 25 份规格文档索引、定义闭合、本地链接与代码块校验 | 退出码 0 |
