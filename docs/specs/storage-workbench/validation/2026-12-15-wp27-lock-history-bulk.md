# WP-27 默认配置锁定、受控解锁、历史恢复与 WSL 隔离大规模验证记录

版本：0.17。日期：2026-12-16。关联：REQ-084 至 REQ-088、DS-20、ADR-25、WP-27、AT-136 至 AT-142。

## 1. 本轮交付概要

1. **WP-27-A（模型权限分离、Schema v3 历史墓碑与命名修复基线，AT-136、AT-138、AT-139）**：
   - 将 `configLocked`（默认 `true`，保护连接配置编辑、删除、凭据引用重绑/轮换与历史恢复）与 `dataReadOnly`（裁决对象上传、建目录、对象删除与 `move` 源删除）彻底分离，统一落地至 `trustedCopyContext()`、`S3ObjectOperationService`、预演、执行及已保存 `TaskDefinition` 重跑入口。
   - `workbench-connections.json` 升级至 `schemaVersion = 3`：v1/v2 升级前落盘同目录加密备份（`.v1.backup.json` / `.v2.backup.json`），原样保留密文封套字节与 `readonly -> { configLocked: true, dataReadOnly: true, lockStateSource: 'legacyReadonly' }` 保护；每连接保留最多 20 条不可变配置变更历史与最多 20 个已删除连接墓碑，并扩展 `CREDENTIAL_IPC.remove` 在删除被历史/墓碑或 SQLite 运行台账引用的凭据时显式核验。
   - 修复 `scanLegacyCandidates` 旧版名称读取顺序（`trim(displayName || name || id || bucket || endpoint)`），并提供设置页“迁移与修复”扫描→预览→确认→原子字段白名单回填（仅改 `displayName` 与 `import-name-repair` 历史，保留稳定 `connectionId` 与密文字节）。
2. **WP-27-B（受控验证解锁、自动重锁与历史管理界面，AT-137、AT-138、AT-139）**：
   - 主进程实施绑定窗口、修订与随机 nonce 的 `requestChallenge` / `confirmChallenge`（`displayName` 确认输入）：`'edit'` 挑战提供 5 分钟单次提交授权并在保存成功/取消/切换连接/关闭弹窗/窗口导航或关闭后自动清除并保持 `configLocked: true`；`'delete'`、`'restore'`、`'data-permission'`、`'credential-change'` 采用独立一次性授权。
   - `SettingsDialog.vue` 完整交付受控解锁弹窗、`dataReadOnly` 提权二次确认、`legacyReadonly` 锁定保护、20 条历史/墓碑查看与恢复、凭据引用统计删除确认与旧版命名回填交互；所有写死默认锁定状态均在主进程 `save()` / `restoreFromHistory()` 强制校验。
3. **WP-27-C（WSL 隔离 MinIO 批量迁移、万级分页及 WP-22 最小脱敏诊断，AT-140、AT-141、AT-142）**：
   - 基于固定 digest 的本地 WSL Docker MinIO（禁止触碰共享环境或使用 `latest` / `docker system prune`），构建 `scripts/verify-bulk-migration-minio.mjs` 验证 `local <-> s3` 与 `s3 <-> s3` 同端多桶 / 跨实例 1,020+ 文件（含 0 字节、Unicode、`>5 MiB` multipart 大文件）的 `copy`/`move`/`sync` 正确性、独立 SHA-256 manifest 对账、canary 越界隔离、三种冲突策略、实测 `bwlimitKbps` 限速、中途取消、容器重启恢复、过期 `SessionLocalGrant`、修订变更及符号链接/根外越界负例。
   - 在 `TransferDrawer.vue` 接入 `runsNextCursor` 分页加载与前端有界缓存，`file-list-window.ts` 保持每页 200 条与 DOM 有界窗口，实测 10,050 个 S3 对象目录遍历与 1,061 条 `JobRun` 游标分页延迟有界；新增 `RUN_IPC.exportDiagnostic` 产出无秘密/无裸路径的 `RunDiagnosticReport` JSON。

## 2. 本轮定位并修复的缺陷与回归用例

1. **P1 — `save()` 放行前端传入 `configLocked: false` 及未校验 `lockStateSource`（WP-27-A Major-1）**
   - 根因：`connection-repository.ts` 新建/编辑分支曾沿用请求中的 `configLocked` 布尔值与未交叉校验的 `lockStateSource`，允许越过默认锁定或伪造 `legacyReadonly` 与 `dataReadOnly: false` 的矛盾组合。
   - 修复：`save()` 对所有成功写入强制落地 `configLocked: true`（消费编辑授权后自动重锁），并严格限定 `lockStateSource` 及 `legacyReadonly => dataReadOnly === true`；同步新增 `verify:connection-repository` 回归检查。
2. **P1 — `restoreFromHistory()` / `restoreTombstone()` 绕过 `legacyReadonly` 与写提权授权（WP-27-A Major-2）**
   - 根因：恢复分支仅检查 `'restore'` 令牌，未拒绝从 `legacyReadonly` 恢复可写状态，也未对从 `dataReadOnly: true` 恢复为可写要求 `'data-permission'` 授权与显式确认。
   - 修复：在 `connection-repository.ts` 与 `connection-ipc.ts` 补充 `LEGACY_READONLY_PROTECTED` 与 `confirmDataWritePromotion` + `'data-permission'` 校验，并在 `verify:connection-repository` 覆盖回归。
3. **P1 — Electron 主进程 `ConnectionRepository` 缺失 SQLite 持久运行凭据引用探针（WP-27-A Major-3）**
   - 根因：`electron/main/index.ts` 曾传入 `undefined` 作为 `hasDurableRunReference` 回调，导致真实桌面进程删除持久凭据恒返回 `CREDENTIAL_USAGE_UNVERIFIED`。
   - 修复：接入 `DurableCopyStore` / SQLite 探针（按 `workbench-runs.sqlite` 存在性与非终结运行/未过期批准检查 `hasActiveCredentialReference`），并在 `verify:connection-repository` 与 `verify:durable-copy-store` 加入对应回归测试。
4. **P2 — `SettingsDialog.vue` 缺失候选名行兜底勾选当前名与 IPC 报错拆解（WP-27-B Minor）**
   - 根因：无有效 `proposedDisplayName` 的回填跳过行曾以 `currentDisplayName` 占位且允许勾选，触发主进程 `lastRepairAllowed` 拦截；`confirmChallenge` 前校验未预先清理失败状态。
   - 修复：前端禁用无有效候选名行的勾选框，`lastRepairAllowed` 在主进程侧保留最近一次 `previewLegacyNameRepair` 服务端白名单，并在 `verify:connection-repository` 与 `verify:electron-workbench-ui`（AT-122d/AT-122e）验证闭环。
5. **P1 — `rclone rcd` 传输限速 `_config.BwLimit` 未作用于真实网络吞吐（WP-27-C 实测暴露）**
   - 根因：`rclone v1.74.1` `rc` 接口对单次作业传入 `_config.BwLimit: "64k"` 不改变 `rcd` 实时令牌桶（`options/get` 返回 `BwLimit: ""`），必须通过 `core/bwlimit` 动态下发全局速率，导致 5.5 MiB 回环上传 `< 600ms` 即完成，不仅 `bwlimitKbps` 限速未生效，且取消竞态窗口失效。
   - 修复：在 `electron/main/storage-workbench/rcd-service.ts` 新增带异步串行队列与引用计数的 `acquireBwLimit(leaseId, kbps)` / `releaseBwLimit(leaseId)`（取活跃并发任务的最小 `KiB/s`，归零后恢复 `'off'`，进程重启或销毁时复位），并在 `electron/main/storage-workbench/copy-runner.ts` 执行链路按 `try / finally` 租借与释放（保留无该方法单元测试 mock 的向后兼容）；同步在 `scripts/verify-copy-runner.mjs` 新增 `rcd reference-counted core/bwlimit` 单元测试，并在 `scripts/verify-bulk-migration-minio.mjs` 加入 `5.2 MiB` @ `1024 KiB/s` 耗时 `>= 2500ms`（实测 `6284ms`）真实观测断言与带真实限速的中途取消源完整性校验。

## 3. 验证环境、实测数据与完整命令结果

- 验证平台：Windows 11 x64（`win32`）、Node `v20.16.0`、Electron `30.5.1`、`rclone v1.74.1`。
- 隔离 MinIO 夹具（WSL `Ubuntu-20.04` Docker，双节点独立 loopback 端口、每轮 UUID 命名容器与网络并验证 `docker ps -a` / `docker network ls` 零残留）：
  - 镜像 digest：`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990`
  - 实测版本：`minio version RELEASE.2026-12-14T00-10-59Z (commit-id=a268815dcb39a2c7961d74b5774c688471eb8f2e)`
- 实测关键指标（`runUuid=57edce18`，隔离 WSL MinIO 双节点）：
  - `AT-140a`（`local -> MinIO-A` 1,020 文件：0B、小文件、Unicode/空格、`>5 MiB` multipart 与作用域外 canary）：预览 `291ms`、执行 `6758ms`、校验 1,020 个对象（含 250 个内容样本 SHA-256 对账）耗时 `456ms`。
  - `AT-140b`（`MinIO-A` 同端多桶与 `MinIO-A -> MinIO-B` 跨实例 S3 复制，1,020 对象）：同端多桶 `2311ms`、跨实例 `7081ms`、SHA-256 核验 `322ms`。
  - `AT-141a`（`skipExisting`、`updateNewer`、`overwrite` 与 `bwlimitKbps=1024` 限速真实传输 `5.2 MiB`）：耗时 `6284ms`（`>= 2500ms`）。
  - `AT-142`（万级清单与千级运行分页）：10,050 个对象 / 51 页翻页 P95 `20.5ms`；1,061 条 `JobRun` / 22 页 P95 `0.9ms`；导出 `RunDiagnosticReport` 不含 AK/SK/rclone config/未脱敏路径。

| 检查命令 | 覆盖范围与夹具条件 | 通过计数 |
| --- | --- | --- |
| `npm run verify:storage-specs` | 全量规格索引、术语与跨文档引用校验 | 22 documents / 323 definitions / 1755 references / 134 local links passed |
| `npx vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:storage-connections` | 连接模型分离、`legacyReadonly` 保守映射及白名单参数校验 | 28 checks passed |
| `npm run verify:connection-repository` | Schema v3 迁移、加密备份、默认锁定、挑战解锁、20 条历史/墓碑、`Major-1/2/3` 及命名回填 | 27 checks passed |
| `npm run verify:connection-repository-electron` | Windows Electron `30.5.1` `safeStorage` 真加密跨进程读写与 v1 迁移 | 4 phases passed |
| `npm run verify:s3-ops` | `configLocked` 可写与 `dataReadOnly` 拒写、目录创建与两阶段删除 | 8 checks passed |
| `npm run verify:copy-spec` | `dataReadOnly` 放行源端 `copy` 并拒绝 `move` 删源、多选及本地路径范围 | 59 passed |
| `npm run verify:copy-runner` | `SpecCompiler` 与 `RcdService` 引用计数 `core/bwlimit` 动态限速单元测试 | 10 checks passed |
| `npm run verify:durable-copy-store` | SQLite v4 迁移、凭据运行引用探针、游标分页与持久化约束 | 43 passed |
| `npm run verify:run-ipc` | 主窗口运行/任务 IPC 守卫与空源 `sync` 阻断 | 10 checks passed |
| `npm run verify:main-browse` | 主进程 S3 只读分页、游标绑定与脱敏日志 | 13 checks passed |
| `npm run verify:local-roots` | 本地白名单目录校验、符号链接/穿越拒绝与 `SessionLocalGrant` 重启清空 | 13 checks passed |
| `npm run verify:s3-config-catalog` | rclone v1.74.1 S3 78 字段与 51 供应商目录校验 | 78 fields / 51 providers passed |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL MinIO 双节点批量迁移（AT-140~142）+ 完整 Electron UI 实机回归（AT-121~139，含 AT-124 实机 S3 闭环） | 8 bulk + 25 UI checks passed |

## 4. 边界与保留说明

1. 当前 `displayName` 验证解锁属于基于主进程非持久化一次性挑战的防误操作机制（参见 `DS-20 §2`），并非强身份认证；如未来需要操作系统级本人身份认证（如 Windows Hello），需另立平台适配规格实现。
2. 原先使用 `localStorage` 保存的旧版连接不自动覆写或迁移，用户须在设置页进入 **迁移与修复 -> 旧版连接命名回填** 执行“扫描 → 预览 → 确认”受控事务以补全已有连接的显示名称；歧义映射与手动改名条目默认跳过并说明原因。
