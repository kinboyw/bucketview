# Aliyun OSS 预签名分享报错与 Windows 卸载断连残留修复验证记录

版本：0.26。日期：2026-12-28。关联：REQ-098、WP-13、WP-29、WP-30。

## 1. 问题定位与根因分析

1. **阿里云 OSS 预签名链接访问报错（`0017-00000902 / Can not override response header on content-type`）**
   - 根因：[s3-object-ops.ts](../../../../electron/main/storage-workbench/s3-object-ops.ts) 的 `signReadUrl` 原先无论后端提供商与用途，均无条件向 `GetObjectCommand` 注入 `ResponseContentType: inferContentType(key)`，导致生成携带 `response-content-type` 查询参数的签名 URL；阿里云 OSS 默认节点（`*.aliyuncs.com` / `s3Provider: 'Alibaba'`）禁止 GET 预签名请求动态覆盖 `content-type` 响应头。
   - 修复：
     - 在 [s3-ops-ipc.ts](../../../../electron/common/storage-workbench/s3-ops-ipc.ts) `S3SignReadUrlRequest` 新增可选校验字段 `responseContentType?: 'auto' | 'omit'`。
     - 在 [s3-object-ops.ts](../../../../electron/main/storage-workbench/s3-object-ops.ts) 新增 `isAliyunOssConnection()` 识别 `s3Provider === 'Alibaba'` 或 `*.aliyuncs.com` 端点；当 `responseContentType === 'omit'`、传入外部分享 `disposition` 或识别为阿里云 OSS 连接时，自动省略 `ResponseContentType`，避免触发 `0017-00000902`（同时兼顾内部只读预览与外部分享）。
     - 在 [workbench-app.ts](../../../../src/workbench/workbench-app.ts) 的 `generateS3ShareUrl()` 显式传 `responseContentType: 'omit'`，外部分享默认使用对象真实存储 MIME 头，不追加 `response-content-type`。

2. **Windows 挂载卸载后资源管理器仍残留「已断开的网络驱动器」**
   - 根因（非预期设计，由两处实现问题叠加引起）：
     1) [mount-service.ts](../../../../electron/main/storage-workbench/mount-service.ts) 在 Windows 上固定追加 `--network-mode`，使 WinFsp 以 Windows 网络重定向器（MPR 网络驱动器）而非本地固定虚拟卷挂载；卸载或断开后资源管理器缓存易保留红叉断连网络盘符。
     2) `#stopOwnedProcess()` 下发 `mount/unmount` 与 `core/quit` 后仅固定等待 **250ms** 即调用 `processHandle.kill('SIGTERM')`（Windows Node 下等价于 `TerminateProcess` 强杀），在 WinFsp 完成设备注销前终止 `rclone.exe`，留下死盘符。
   - 修复：
     - 移除 Windows `rclone mount` 强制 `--network-mode` 参数（保留 `--volname` 设定卷标），按 WinFsp 标准本地虚拟卷挂载并在进程退出时由驱动即时注销。
     - 在 `#stopOwnedProcess()` 中将硬等 250ms 强杀改造为可配置优雅等待窗口（默认 `unmountGraceTimeoutMs = 2500` ms，每 50ms 轮询 `isPidAlive`），待 `core/quit` 正常退出后再放行；仅在超时未退出时降级强杀，仍严格保持归属校验（`core/pid` + 可执行名）与不误杀非托管进程红线。

## 2. 回归测试用例与验证结果

| 检查项 | 覆盖断言 | 结果 |
| --- | --- | --- |
| `npx vue-tsc --noEmit --pretty false` | 全量 TypeScript 类型检查 | 0 errors |
| `npm run build:app` | 前端、Preload、主进程生产构建 | 退出码 0 |
| `npm run verify:s3-ops` | 阿里云 OSS (`s3Provider: 'Alibaba'` / `oss-cn-beijing.aliyuncs.com`) 省略 `ResponseContentType`、`responseContentType: 'omit'` 与分享参数省略覆盖、非法参数拒绝 | 12 checks passed |
| `npm run verify:mount-service` | Windows 启动参数不含 `--network-mode`、`core/quit` 在宽限窗口内退出时不触发强杀 `kill()`、超时未退按保护兜底退出 | 5 checks passed |
| `verify:platform-retirement` & `audit:platform-reliability` | 确认未引入 `net use / WNetCancelConnection2W` 等已退役无归属强制清盘路径 | 各自 5 项通过 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL 双节点 MinIO 批量 + 完整 Live Electron UI（AT-121..154，含 `signReadUrl` 与 `Mounts` UI） | 8 bulk + 35 UI passed |
