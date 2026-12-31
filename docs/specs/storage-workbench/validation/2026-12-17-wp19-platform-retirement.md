# WP-19 平台可靠性退役、WP-13 收敛与 WP-18 打包基线验证记录

版本：0.19。日期：2026-12-17。关联：REQ-050 至 REQ-052、REQ-057、REQ-041 至 REQ-048、DS-11、WP-19-B/C/D、WP-13、WP-18、AT-070 至 AT-075、AT-085。

## 1. 本轮退役与收敛变更

1. **WP-19-B（Windows 盘符只读发现与统一快照，AT-070、AT-071）**：
   - [win32.ts](../../../electron/preload/drivelist/win32.ts) 与 [index.ts](../../../electron/preload/drivelist/index.ts)：移除 `net use` 人类语言输出解析兜底，仅通过 Win32 `GetLogicalDrives` 位掩码（`getKernel32LogicalDrivesBitmask`）枚举已占用盘符；新增 `getDriveSnapshot()` 返回 `{ status: 'complete' | 'unavailable', drives }`，将 `getDriveList()` 错误从隐式返回 `[]` 改为显式 reject（`DRIVE_DISCOVERY_UNAVAILABLE`）。
   - [electron/preload/index.ts](../../../electron/preload/index.ts) 与 [types.d.ts](../../../electron/preload/types.d.ts)：`availableDriveLetters()` 改用 `getKernel32LogicalDrivesBitmask()`，位掩码失败（`<= 0`）返回 `[]` 而非同步 `A-Z` `fse.existsSync` 扫描或伪造全部空闲；暴露 `window.fuse.getDriveSnapshot()`。
2. **WP-19-C / D（挂载边界、进程归属验证与秘密安全降级退役，AT-072 至 AT-075、AT-085）**：
   - [fuse.ts](../../../electron/preload/storage/fuse.ts)：移除 `removeWindowsDriveMapping`（`WNetCancelConnection2W`/`DefineDosDeviceW`/`net use /delete`）、`cleanupGhostDrive`、`getMountConfig`、`--rc-no-auth` 与 `1500ms` 延迟明文 `.conf` 清理；退役 `deleteVfsDiskCache` 与 `preMountCleanup`（统一抛出 `RETIRED_UNSAFE_OPERATION`）；挂载改经子进程 `RCLONE_CONFIG_BVMOUNT_*` 环境变量与 `--config os.devNull` 注入凭据并启用回环 `127.0.0.1` 随机 `--rc-user`/`--rc-pass`；`isManagedRcloneProcess` 与 `stopVerifiedProcess` 取消 Windows 例外，统一校验 PID、RC 会话与 `core/pid` 身份；`rcResponseHasError` 改用严格 JSON 解析。
   - [secret-crypto.ts](../../../electron/common/secret-crypto.ts) 与 [config.ts](../../../src/store/config.ts)：删除加密不可用时的明文兜底，改为 fail-closed 抛出 `SECURE_STORAGE_UNAVAILABLE` 并剥离未加密 `accessKeySecret`。
   - [transfer.ts](../../../electron/preload/storage/transfer.ts)：删除 SQLite `process.cwd()` 路径回退，改为 `TRANSFER_DB_PATH_UNAVAILABLE`。
   - [manager.ts](../../../electron/common/plugins/manager.ts)：移除 `ensureMpv` 隐藏系统包管理器（`winget.exe`/`brew`）兜底安装。
3. **WP-18 版本与 Win x64 打包基线（REQ-041 至 REQ-048）**：
   - 执行 `node scripts/verify-release-version.mjs v1.0.18` 校验与 `package.json` 版本一致。
   - 使用本地 Electron 30.5.1 解包发行版（`CSC_IDENTITY_AUTO_DISCOVERY=false`）执行 `electron-builder --win --x64 --publish never`（含 `@electron/rebuild` `better-sqlite3`、`scripts/after-pack-prune.js` 与 `generate-latest-yml.js`），产出 `release/win-unpacked/BucketView.exe`、`release/BucketView_1.0.18_win32_x64.zip`（263,223,509 字节）与 `release/latest-win32.yml`（278 字节）；需签名与远程发布流水线在具备证书与外网的发布机单独签署。

## 2. 退役验证与端到端回归结果

- `npm run verify:platform-retirement`：5 项退役与安全拒绝合同通过（无 `net use`/同步 `A-Z`、盘符快照显式失败、挂载身份强校验与 unsafe 操作抛 `RETIRED_UNSAFE_OPERATION`、加密与 DB 路径 fail-closed）。
- `npm run audit:platform-reliability`：按 `08-reliability-and-simplification.md` §8 切换为转发运行上述 5 项正向退役合同，全部通过（0 failures）。
- `node scripts/verify-bulk-migration-minio.mjs --with-ui`（27 项 Electron 实机 UI 检查）：实机验证 `window.fuse.getDriveSnapshot()` 返回 `{ status, drives }`、`window.fuse.preMountCleanup()` 拒绝为 `RETIRED_UNSAFE_OPERATION`、`window.fuse.getMountConfig` 已移除。
