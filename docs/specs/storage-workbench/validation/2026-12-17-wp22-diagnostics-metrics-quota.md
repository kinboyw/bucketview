# WP-22 跨进程诊断、传输指标与存储配额验证记录

版本：0.20。日期：2026-12-17。关联：REQ-066 至 REQ-068、MOD-13、DS-15、WP-22-A/B/C/D、AT-105 至 AT-111。

## 1. 本轮交付实现

1. **诊断合同与主进程收集服务（WP-22-A/D，REQ-066、AT-105、AT-106、AT-109、AT-111）**：
   - 新增 [diagnostics-ipc.ts](../../../electron/common/storage-workbench/diagnostics-ipc.ts)、[diagnostics-service.ts](../../../electron/main/storage-workbench/diagnostics-service.ts) 与 [diagnostics-handler.ts](../../../electron/main/storage-workbench/diagnostics-handler.ts)，接入 `createMainFrameGuard`、`errorId` 500 条去重、2000 条 / 8 MiB 有界环形缓冲（单条 4 KiB 上限，溢出推进 `droppedEvents` 与订阅 `gap`）、URL 签名参数/凭据/`AKIA|ASIA`/本地绝对路径统一脱敏，以及发布态 15 分钟限时详细采样（`setTimedDebug`）。
   - 在 [electron/main/index.ts](../../../electron/main/index.ts)、[s3-read-only-client.ts](../../../electron/main/storage-workbench/s3-read-only-client.ts)、[s3-ops-handler.ts](../../../electron/main/storage-workbench/s3-ops-handler.ts)、[run-handler.ts](../../../electron/main/storage-workbench/run-handler.ts)、[connection-handler.ts](../../../electron/main/storage-workbench/connection-handler.ts)、[electron/preload/index.ts](../../../electron/preload/index.ts) 与 [src/main.ts](../../../src/main.ts) 全量接通主进程 SDK 请求/HTTP 状态/`serviceRequestId`/IPC/rclone RC 生命周期及渲染进程 Vue 异常/`unhandledrejection` 捕获；窗口导航与销毁时清理订阅，退出时释放定时器。
2. **传输速率口径与存储配额能力合同（WP-22-B/C，REQ-067、REQ-068、AT-107、AT-108、AT-110）**：
   - `DiagnosticsService.recordRunSample` / `getMetricsSummary` 按单调时钟间隔计算 `rclone-rc` 逻辑载荷速率与节点汇总，遇计数器回退或状态切换时重置基线（不输出负速率），超 15 秒未更新记为 `stale` 且 `payloadRateBps: null`，不伪造百分比或跨节点串联流量；接入 `TransferDrawer.vue` 速率与新鲜度标签展示。
   - `DiagnosticsService.getQuota` 按 `(connectionId:revision:scopeKey)` 维护 60 秒共享缓存，严格区分 `supported`、`unsupported` 与 `denied`/`error`/`stale`（默认 S3 显式返回 `unsupported` / “后端未提供统一配额 API”，不触发全桶扫描，不用本地盘空间代替 S3 配额）。
3. **设置中心交互入口（不新增永久顶级导航）**：
   - [SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 在「系统设置」内提供按需展开的「诊断与指标（WP-22）」面板（仅展开且停留该页签时开启 5 Hz 推送订阅，包含请求日志、错误汇总含“复制诊断编号”、传输指标与速率、15 分钟限时采样开关与脱敏 JSON 导出，UI 缓存上限 200 条）；在「连接管理 -> 连接」内置存储配额卡片与手动刷新按钮。

## 2. 自动化合同与实机验收结果

| 检查项 | 覆盖范围与夹具说明 | 验证结果 |
| --- | --- | --- |
| `npm run verify:diagnostics` | 环形缓冲溢出演进与 `gap`、`errorId` 去重、秘密/签名 URL/本地路径脱敏、发布态 15 分钟调试到期、5 Hz 批推与退订、单调速率/回退清基线/15s 过期、Quota 60s 缓存与修订隔离/403 vs `unsupported` 分离、伪造 frame 拦截 | 6 checks passed |
| `npx vue-tsc --noEmit --pretty false` & `npm run build:app` | 全仓库严格 TypeScript 类型校验与 `dist`/`dist-electron` 生产打包 | 0 errors / exit 0 |
| `npm run verify:main-browse`、`verify:s3-ops`、`verify:copy-runner`、`verify:run-ipc`、`verify:connection-repository`、`verify:connection-repository-electron`、`verify:durable-copy-store`、`verify:local-roots`、`verify:storage-connections`、`verify:copy-spec`、`verify:directory-ux`、`verify:directory-navigation`、`verify:file-list-window`、`verify:s3-config-catalog`、`verify:platform-retirement`、`audit:platform-reliability` | 主进程/Worker/Preload/Electron safeStorage 全量 17 套回归合同 | 17 suites passed (0 failures) |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离双节点 WSL MinIO（1,020+ 文件 SHA-256、万级列表/千级运行分页、WP-22 运行诊断导出）与 27 项真实 Electron UI 检查（含「系统设置 -> 诊断与指标」无秘密泄漏、限时采样、JSON 导出、「连接管理」Quota `unsupported` 展示、无顶级「诊断」导航、WP-19 `getDriveSnapshot`/`preMountCleanup`） | 8 bulk checks + 27 UI checks passed (0 SKIP) |

注：真实远端集群未提供兼容配额 API 的云供应商及远程节点指标将在 G4（WP-15/WP-16）随对应提供商适配器按矩阵逐一启用验证。
