# WP-24 Electron 新工作台迁移与端到端接线验证

日期：2026-12-10。关联 REQ-072、REQ-073、REQ-074、REQ-075、DS-17、WP-24；对应验收 AT-121 至 AT-125。

## 1. 交付范围与实现摘要

| 层级 | 主要文件 | 变更内容 |
| --- | --- | --- |
| Main / Preload IPC | `electron/common/storage-workbench/{local-root-ipc,connection-ipc,run-ipc}.ts`, `electron/main/storage-workbench/{local-roots,local-root-handler,connection-repository,connection-handler,run-handler}.ts`, `electron/main/index.ts`, `electron/preload/index.ts` | 新增 `LOCAL_ROOT_IPC.listEntries`（受限于 `LocalRootRegistry` 根目录、`realpath` 符号链接越界校验与代次绑定游标）、`CONNECTION_IPC.remove`（修订与锁定校验并撤销只读浏览会话）、`RunBridge.preview` 脱敏 `items`（上限 500 项）与 `truncated` 返回。 |
| 路由与壳层保留 | `src/router.ts`, `src/main.ts`, `src/App.vue`, `tsconfig.json`, `package.json` | 默认 `/` 路由切换为 `WorkbenchApp.vue`，保留 `/legacy` 旧版 `FileManage.vue` 回退入口及 `App.vue` 标题栏返回按钮、主题同步、软件更新与退出确认保护；根目录安装 `reka-ui`、`@lucide/vue`、`@tanstack/vue-virtual`；注册 `verify:electron-workbench-ui`。 |
| 新工作台业务接线 | `src/common/workspace-session.ts`, `src/workbench/{tokens.css,workbench.css,views.css,raw-path.ts,types.ts,env.d.ts,workbench-workspace.ts,workbench-app.ts}`, `src/workbench/components/*.vue` | 移除 Demo 横幅与模拟执行，接通 `workbenchBrowse`、`workbenchConnections`、`workbenchCredentials`、`workbenchLocalRoots`、`workbenchRuns`；新增显式旧版 `localStorage` 连接校验导入弹窗；`SettingsDialog.vue` 接通 `setting.ts` 偏好与 `window.native` 日志/插件检测；未支持操作（`sync`、多选复制、并发限速过滤参数、未接管 S3 写操作、远程节点、挂载、高级 S3 未映射字段）保持禁用并失败关闭。 |

## 2. 本轮发现并修复的缺陷

1. **`SettingsDialog.vue` 打开弹窗时的异步标签页回弹竞态**：`app.settingsOpen` 监听在 `await app.refreshAll()` 之后才重置 `tab = '连接管理'` 且串行等待 `refreshSystemAndPlugins()`，导致用户快速切换至“系统设置/扩展插件”后被覆盖。已改为同步重置默认标签并并行触发 `refreshSystemAndPlugins()` 及标签切换按需刷新。
2. **`electron/main/index.ts` 与 `PluginManager` 的 `rclone` 路径及调用缺陷**：`initializeTransferService()` 调用 `ensureRcloneBinary()` 未传参数，触发 `Cannot read properties of undefined (reading 'platform')`；且未打包生产运行模式（直接启动 `dist-electron/main/index.js`）下 `app.getAppPath()` 指向 `dist-electron/main`，导致找不到仓库 `bin/rclone-win32-x64.exe` 而触发联网下载超时。已移除重复导入，按 `app.isPackaged ? process.resourcesPath : process.env.DIST/..` 解析根目录，并在失败时清除 `transferReady` 缓存且安全返回 `CAPABILITY_UNAVAILABLE`。
3. **`NavigationTree.vue` 与 `TransferDrawer.vue` 类型/相对路径问题**：修复 `NodeListOf` 迭代与 `durable-copy` 相对导入路径，以及 `SettingsDialog.vue` 对 `settingStore.defaultDownloadDirectory`、`PluginMeta.executablePath` 的字段对齐。
4. **`workbench-workspace.ts` 与 `workbench-app.ts` 容错边界**：`refreshCatalog()` 改用 `Promise.allSettled`，在连接仓库不可用时仍保留受控本地根目录列表；`refreshRuns()` 与 `importSelectedLegacy()` 中对 `useSSL` 与运行列表异常做了隔离处理。

## 3. 验证命令与实测结果

以下结果均为最终代码编辑完成后实际运行所观察到的输出：

| 命令 | 结果 | 覆盖范围与说明 |
| --- | --- | --- |
| `pnpm exec vue-tsc --noEmit --pretty false` | 通过 | 根工程与 `src/workbench/` TypeScript 严格静态类型检查 |
| `npm run build:app` | 通过 | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`dist-electron/main/copy-store-worker.cjs` 完整产物构建 |
| `npm run verify:storage-specs` | 通过 | 19 documents, 286 definitions, 1546 references, 115 local links passed |
| `npm run verify:workspace-session` | 通过 | 20 checks passed（不含真实 Electron/网络） |
| `npm run verify:directory-navigation` | 通过 | 25 checks passed（不含真实网络与授权） |
| `npm run verify:file-list-window` | 通过 | 19 checks passed（不含真实网络与写操作） |
| `npm run verify:local-roots` | 通过 | 11 checks passed（含 `LOCAL_ROOT_IPC.listEntries` 作用域与代次绑定游标检查） |
| `npm run verify:connection-repository` | 通过 | 21 checks passed（含 `ConnectionRepository.remove` 修订/锁定/会话撤销合同；夹具加密非真实 `safeStorage`） |
| `npm run verify:main-browse` | 通过 | 13 checks passed（fake SDK 客户端） |
| `npm run verify:run-ipc` | 通过 | 8 checks passed（含 `RunBridge.preview` 脱敏清单回归） |
| `npm run verify:durable-copy-store` | 通过 | 40 passed（Electron worker_threads + SQLite 持久状态机） |
| `npm run verify:connection-repository-electron` | 通过 | Windows Electron 30.5.1 隔离 profile 下 `write` / `read` / `migrate` / `read-migrated` 4 阶段全部通过 |
| `npm run verify:electron-workbench-ui` | 通过 | 13 checks passed（独立 `--user-data-dir` + CDP 启动真实构建产物与真实 MinIO）：验证 AT-121（默认 `/` 无 Demo、未自动导入旧配置、`/legacy` 来回切换）、AT-122（深浅主题、插件真实检测、本地根添加、连接新建与删除、显式旧配置加密导入、受控本地目录浏览与上一级返回）、AT-123（禁用字段与 `local ↔ local` 拒绝）、AT-124（真实 `localRoot -> MinIO` 预演清单、批准启动、完成状态及 UI 内 S3 浏览，并清理远端对象）、AT-125（经 `Browser.close` 优雅重启后清空工作区并保留本地根、连接及运行历史，且无页面或控制台报错） |

## 4. 边界与未覆盖项

- 本次 Electron UI 端到端闭环重点验证了 `local -> s3` 单目录真实复制与回读；界面上长耗时传输中的中途取消按钮点击、双面板并发错序切换 UI 压测，以及独立预览窗口与系统托盘关闭交互仍需后续专项 GUI 用例覆盖。
- `tools/ui-lab` 目录本轮按迁移方案保留未删除。
