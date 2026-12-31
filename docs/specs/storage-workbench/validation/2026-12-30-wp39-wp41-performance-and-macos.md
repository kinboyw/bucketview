# 首屏分包与运行时性能优化及 macOS Apple Silicon 适配部署验证记录

版本：0.29。日期：2026-12-30。关联：REQ-109 至 REQ-112、DS-26、WP-39、WP-40、WP-41、AT-163 至 AT-166。

## 1. 本轮交付概要

1. **ASD-STE100 规范 `DS-26` 冻结**
   - 新增 [26-performance-and-macos-adaptation.md](../26-performance-and-macos-adaptation.md)（`DS-26`），经 `ste-lint.py` 校验 `0 violations`（585 words），并同步更新 [01-requirements.md](../01-requirements.md)、[04-development-plan.md](../04-development-plan.md)、[05-acceptance.md](../05-acceptance.md) 与 [README.md](../README.md)。
   - 新增跨平台自动化基准脚本 [benchmark-workbench-perf.mjs](../../../../scripts/benchmark-workbench-perf.mjs)，统一采集首屏 HTML/JS/CSS 字节负载、连续三次冷启动各阶段耗时、SQLite 高频进度/台账更新耗时及 1,000 项本地目录列举系统调用次数。

2. **WP-39（渲染层首屏分包瘦身、Preload 旧版队列惰性化与热路径优化，REQ-109 / REQ-110 / AT-163）**
   - **渲染层首屏零 `Antd` / 零 `lodash` 分包**：从 [src/main.ts](../../../../src/main.ts) 移除全局 `app.use(Antd)`，将 [src/App.vue](../../../../src/App.vue) 的关于、退出确认、更新安装提示及更新通知重构为原生 `--bv-*` CSS Token 组件；新增 [LegacyRouteShell.vue](../../../../src/views/LegacyRouteShell.vue) 并由 [src/router.ts](../../../../src/router.ts) 对 `/legacy` 实施异步路由加载（仅进入 `/legacy` 时注册 `Antd` 与旧版文件视图）；移除 [src/store/config.ts](../../../../src/store/config.ts) 对全量 `lodash` 的依赖；在 [WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue) 对 `TransferCenterView`、`SettingsDialog`、`QuickTransferPreflightDrawer` 与 `WorkbenchModals` 实施按需 `defineAsyncComponent` 懒加载并预计算分组/挂载映射；在 [PreviewApp.vue](../../../../src/preview/PreviewApp.vue) 与 [src/preview/main.ts](../../../../src/preview/main.ts) 改为按需组件引入与 `ImageGallery` 异步加载，彻底消除 `index.html` 对 `1.54 MB` `ImageGallery` 共享块的强制 `modulepreload`。
   - **Preload 与主进程旧版组件惰性化**：将 [electron/preload/index.ts](../../../../electron/preload/index.ts)、[electron/preload/storage/fuse.ts](../../../../electron/preload/storage/fuse.ts) 与 [electron/common/plugins/manager.ts](../../../../electron/common/plugins/manager.ts) 中顶层同步构造的 `S3Storage`、`ReadOnlyBrowserSessions`、`Transfer`（含同步 `@electron/remote` 调用与旧版 `PersistentQueue` SQLite 初始化）及 `electron-store` 实例改为首次调用旧版接口时惰性创建；将 [SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue) 原本常驻后台的 `1000ms` 授权倒计时定时器改为仅在弹窗打开且持有活跃编辑令牌时运行。
   - **SQLite 语句缓存与本地目录按需 `stat`**：在 [durable-copy-store.ts](../../../../electron/main/storage-workbench/durable-copy-store.ts) 引入预编译 `Statement` 缓存 `#stmt(sql)` 与基于数据库原串比对的 `execution_specs` 解析缓存（保留外部篡改实时拦截能力 `DATABASE_UNAVAILABLE`）；在 [local-roots.ts](../../../../electron/main/storage-workbench/local-roots.ts) `listEntries` 中先依据 `fs.Dirent` 元数据完成排序与分页游标切片，仅对落入当前返回页的普通文件调用 `stat`（完整保留符号链接 `realpath` 越界过滤）。

3. **WP-40（macOS 窗口红绿灯、标准菜单、FUSE 探测与 Apple Silicon 打包适配，REQ-111 / REQ-112 / AT-164 / AT-165）**
   - **窗口标题栏与 `setTitleBarOverlay` 崩溃修复**：在 [electron/main/index.ts](../../../../electron/main/index.ts) 对 `darwin` 平台主窗与独立预览窗启用 `titleBarStyle: 'hiddenInset'` 与 `trafficLightPosition: { x: 12, y: 8 }`，跳过仅支持 Windows/Linux 的 `titleBarOverlay` 与 `previewWin.setTitleBarOverlay(...)`（消除 macOS 打开预览窗与切换深浅色主题时的平台异常）；在 [src/App.vue](../../../../src/App.vue) 与 [PreviewApp.vue](../../../../src/preview/PreviewApp.vue) 增加 `78px` 红绿灯安全左边距并将保存快捷键提示自动适配为 `⌘S`。
   - **macOS 标准菜单、注册表隔离与自动化测试支持**：在 `darwin` 下注册标准 macOS 应用菜单与编辑/视图/窗口菜单（支持 `Cmd+C/V/X/A/Z/W/M/Q`）；将 `winreg` 注册表实例严格限定在 `Platform.windows()` 分支内；在 `BUCKETVIEW_CDP=1` 或 `BUCKETVIEW_USE_MOCK_KEYCHAIN=1` 时为 `darwin` 附加 `--use-mock-keychain` 以避免无交互自动化测试阻塞于系统钥匙串弹窗。
   - **macOS FUSE 真实探测与目录挂载点选择**：修复 [winfsp-bin.ts](../../../../electron/common/winfsp-bin.ts) 非 Windows 平台恒返回 `true` 的假阳性，新增 `detectHostFuseDriver()` 真实检测 `macFUSE`（`/Library/Filesystems/macfuse.fs`）与 `FUSE-T`；在 [mount-ipc.ts](../../../../electron/common/storage-workbench/mount-ipc.ts)、[mount-service.ts](../../../../electron/main/storage-workbench/mount-service.ts)、[mount-handler.ts](../../../../electron/main/storage-workbench/mount-handler.ts) 与 [SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue) 新增 `MOUNT_IPC.pickDirectory` 目录选择器与非根绝对路径挂载交互。
   - **Apple Silicon `darwin-arm64` 构建与打包**：更新 [package.json](../../../../package.json)（新增 `build:mac:arm64` 与 `rebuild:sqlite` 自动 `node-gyp` 回退）、[electron-builder.json5](../../../../electron-builder.json5)（支持 `darwin` `arm64` 与 `x64`）、[after-pack-prune.js](../../../../scripts/after-pack-prune.js)（兼容 `.app/Contents/Resources/app.asar.unpacked` 与可选 `autoUpdater-darwin-${arch}` 注入）及 [generate-latest-yml.js](../../../../generate-latest-yml.js)（支持单架构或多架构构建清单生成）；同步升级全部测试脚本对 `rclone-${platform}-${arch}` 与原生回路 MinIO 的跨平台解析。

## 2. 性能优化前后实测对比（`AT-163`）

使用 [benchmark-workbench-perf.mjs](../../../../scripts/benchmark-workbench-perf.mjs) 在同一 Windows 11 x64 主机测量优化前后对比，并在远程 `macstudio`（Apple M2 Max, 32 GB RAM, macOS `26.5.1` `darwin-arm64`）实测：

| 指标项 | Windows 优化前基线 | Windows 优化后实测 | Apple M2 Max (`macstudio`) 实测 | 优化幅度 / 结论 |
| --- | --- | --- | --- | --- |
| `dist/index.html` 初始加载 JS 总量 | `2,618,028 B` (`2,556.67 KiB`) | `548,301 B` (`535.45 KiB`) | `548,301 B` (`535.45 KiB`) | **缩减 `79.1%`**（满足 `< 600 KiB` 门禁，零 `Antd`/`ImageGallery`/`lodash` 首屏预载） |
| `dist/index.html` 初始加载 CSS 总量 | `194,857 B` (`190.29 KiB`) | `73,798 B` (`72.07 KiB`) | `73,798 B` (`72.07 KiB`) | **缩减 `62.1%`** |
| `dist/preview.html` 初始加载 JS 总量 | `1,554,095 B` (`1,517.67 KiB`) | `397,479 B` (`388.16 KiB`) | `397,479 B` (`388.16 KiB`) | **缩减 `74.4%`** |
| `preload-ready -> renderer-app-created`（渲染层 JS 解析挂载） | 中位 `129 ms`（首轮 `171 ms`） | 中位 `25 ms`（首轮 `28 ms`） | 中位 `14 ms`（打包 `.app` `16 ms`） | **提速 `5.2x`** |
| Electron 冷启动 `main-window-shown` | 中位 `692 ms`（首轮 `971 ms`） | 中位 `488 ~ 536 ms`（最快 `453 ms`） | 中位 `347 ms`（最快 `307 ms`；打包 `.app` `383 ms`） | Windows 首轮冷启动 **缩短 `44.9%`**；macOS `.app` **`383 ms`** 出窗 |
| 1,000 项本地目录（500 目录 + 500 文件）首页列举耗时与 `stat` 次数 | 中位 `22.9 ms` / P95 `76.81 ms`（`501` 次 `stat`） | 中位 `3.2 ms` / P95 `9.05 ms`（`1` 次 `stat`） | 中位 `1.0 ms` / P95 `2.47 ms`（`1` 次 `stat`） | Windows **提速 `7.2x`**，`stat` 系统调用 **减少 `99.8%`** |
| 1,000 个长同前缀兄弟目录聚类差分格式化 | 中位 `6.9 ms` / P95 `8.52 ms` | 中位 `4.0 ms` / P95 `6.49 ms` | 中位 `4.4 ms` / P95 `4.39 ms` | 远低于 `16 ms` 单帧预算 |
| `DurableCopyStore` SQLite 热路径（`listRuns`×200 / `upsertLedger`×100 / `listLedger`×200） | `104.16 ms` / `219.73 ms` / `124.11 ms` | `80.65 ms` / `203.87 ms` / `112.88 ms` | `41.18 ms` / `22.01 ms` / `55.66 ms` | 语句预编译缓存生效且保留每次摘要 SHA-256 防篡改校验 |

## 3. 双平台（`macstudio` Apple Silicon + Windows 11 x64）部署打包与全量实测结果（`AT-164` 至 `AT-166`）

- **远程 macOS 部署与构建产物位置（`ssh macstudio`）**：
  - 工作区路径：`/Users/kb/bucketview-workspace`
  - Apple Silicon 原生应用包：`/Users/kb/bucketview-workspace/release/mac-arm64/BucketView.app`（`Mach-O 64-bit executable arm64`，`app.asar.unpacked` 仅含 `better_sqlite3.node` 与 `@koromix/koffi-darwin-arm64` 两个 `arm64` 原生模块）
  - 发行压缩包与清单：`/Users/kb/bucketview-workspace/release/BucketView_1.0.18_darwin_arm64.zip`（`90 MiB`）、`BucketView_1.0.18_darwin_x64.zip`（`95 MiB`）、`latest-darwin.yml`
  - 工具链隔离路径（零污染系统全局目录）：`/Users/kb/.local/node22`（Node `v22.14.0`）、`/Users/kb/.local/bin/rclone`（`v1.74.1` `darwin-arm64`）、`/Users/kb/.local/bin/minio`（`RELEASE.2025-10-15T17-29-55Z` `darwin-arm64`）

| 验证项 | `macstudio`（Apple M2 Max, macOS `26.5.1`, `darwin-arm64`） | 本地 Windows 11（`win32-x64` + WSL `Ubuntu-20.04`） |
| --- | --- | --- |
| `npx vue-tsc --noEmit --pretty false` | 0 errors | 0 errors |
| `npm run build:app` | 退出码 0（耗时 `25.19s`） | 退出码 0 |
| 19 项主进程 / 加密凭据 / SQLite Worker / 目录 / 挂载 / 诊断 / 退役安全合同套件 | **19 套全部退出码 0**（含 `verify:connection-repository-electron` 4 阶段、`verify:durable-copy-store` 44 项、`verify:mount-service` 5 项含 POSIX 目录挂载与 FUSE 检测、`verify:s3-config-catalog` 78/51） | **19 套全部退出码 0** |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui`（1,020+ 文件多桶/跨实例迁移、限速/取消/重启故障注入、10,050 对象与 1,061 运行分页 + 43 项实机 Electron UI E2E） | **8 bulk + 43 Aqua Electron UI checks passed**（`runUuid=342086ee`，零 SKIP，含主窗/预览窗 `78px` 红绿灯安全内边距、预览深浅色实时同步零 `setTitleBarOverlay` 报错、POSIX 目录挂载保存与 `/legacy` 懒加载往返） | **8 bulk + 43 Electron UI checks passed**（`runUuid=7fa70811`，零 SKIP） |
| 打包产物实机冷启动与架构核验（`BucketView.app`） | `release/mac-arm64/BucketView.app` 在 Aqua 会话实测 **`383 ms`** 到达 `main-window-shown`，CDP 页面正常响应，零异常日志 | 既有 Win x64 生产构建与 Electron 启动全绿 |
| 测试资源清理核验 | `ZERO_RESIDUE_ON_MACSTUDIO`（零残留 `minio`/`rclone rcd` 进程，`.tmp` 已清空） | WSL `docker ps -a --filter name=bv-` 与 `docker network ls --filter name=bv-` 零残留 |

## 4. macOS 零驱动原生 `rclone nfsmount` 升级、`.dmg` 打包与 `mpv` 部署增补（2026-12-30）

1. **为什么由 `macFUSE / FUSE-T` 升级为系统原生 `rclone nfsmount`（`DS-26` §1.4 / §3.7–3.10 / `AT-164`）**
   - `macFUSE` 在 Apple Silicon 上要求重启进入恢复模式（Recovery OS）降低系统安全策略以放行第三方内核扩展（`.kext`），`FUSE-T` 仍需用户手动安装外部 `.pkg`；而应用内置的 `rclone v1.74.1` 原生提供 `nfsmount` 子命令，可在用户态启动回环 `127.0.0.1` NFSv3 端点并直接调用 macOS 内置 `/sbin/mount_nfs` 完成挂载，**零第三方驱动、零系统权限降级、开箱即用**，且完整兼容现有 `--rc`（`core/version`、`core/pid`、`vfs/stats`、`vfs/refresh`、`core/quit`）受控生命周期。
   - **关键安全与读写约束**：
     - [winfsp-bin.ts](../../../../electron/common/winfsp-bin.ts) `detectHostFuseDriver('darwin')` 改为检测 `/sbin/mount_nfs`（返回 `label: '系统原生 NFS'`），[MountCenterView.vue](../../../../src/workbench/components/MountCenterView.vue) 显示「系统原生挂载已就绪」。
     - `rclone nfsmount` 在无 VFS 缓存时会退化为只读挂载，因此 [mount-service.ts](../../../../electron/main/storage-workbench/mount-service.ts) 对可读写 `darwin` 挂载自动将 `vfsCacheMode: 'off'` 提升为 `'writes'`，且前端对可读写 POSIX 挂载禁用 `off` 缓存选项。
     - `MountEnvironmentSnapshot` 返回 `defaultMountRoot`（`~/BucketMounts`），前端自动预填 `~/BucketMounts/<挂载名或Bucket>`；主进程在启动 `rclone` 前校验目标目录非符号链接且为空目录（非空返回 `MOUNT_POINT_NOT_EMPTY`，已在 [mount-handler.ts](../../../../electron/main/storage-workbench/mount-handler.ts) 纳入 IPC 错误码白名单），并通过 `statSync(target).dev !== statSync(parent).dev` 精确判定 POSIX 内核挂载就绪与卸载脱离。
2. **`.dmg` 发行镜像签名与 `mpv v0.42.0` 部署**
   - [electron-builder.json5](../../../../electron-builder.json5) 新增 `darwin` `dmg` + `zip` 双目标（`BucketView_${version}_darwin_${arch}.dmg`）；[after-pack-prune.js](../../../../scripts/after-pack-prune.js) 自动打包对应平台 `bin/rclone-${platform}-${arch}` 并在无证书构建时执行 `codesign --force --deep --sign -` 重封签名，通过 `codesign -vvv --deep --strict` 与 `hdiutil verify`。
   - 在 `macstudio` 部署原生 Apple Silicon `/Applications/mpv.app`（`v0.42.0`）并建立 `/opt/homebrew/bin/mpv` 软链，打包应用内 `rclone 1.74.1 (managed)`、`mpv 0.42.0 (system)` 与 `系统原生挂载已就绪` 全部绿灯。
   - 实机无 `macFUSE / FUSE-T` 的 `macstudio` Aqua 环境下，`scripts/verify-electron-workbench-ui.mjs` 联调回路 MinIO 全量 **45 checks passed**（含 `~/BucketMounts/...` 预填、`MOUNT_POINT_NOT_EMPTY` 非空目录拦截、原生 `nfsmount` 挂载写入回传 S3 及安全卸载后 `ZERO_LINGERING_NFS_MOUNTS`）。
