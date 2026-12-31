# 协议能力门控、S3 右键精细化动作与 UI P0 收口验证记录

版本：0.24。日期：2026-12-24。关联：REQ-097 至 REQ-100、DS-23、WP-30、AT-151 至 AT-154。

## 1. 本轮交付与修复概要

1. **WP-30-A（主进程 `S3Ops` 扩展：`signReadUrl` / `headObject` / `renameObject`，AT-152、AT-153）**
   - IPC 与服务边界：在 [s3-ops-ipc.ts](../../../../electron/common/storage-workbench/s3-ops-ipc.ts)、[s3-object-ops.ts](../../../../electron/main/storage-workbench/s3-object-ops.ts)、[s3-ops-handler.ts](../../../../electron/main/storage-workbench/s3-ops-handler.ts)、[preload/index.ts](../../../../electron/preload/index.ts) 与 [main/index.ts](../../../../electron/main/index.ts) 扩展 `S3ObjectOperationService` 与 `window.workbenchS3Ops`：
     - `signReadUrl` 兼容保留原有 3600 秒默认行为，新增可选 `expiresInSeconds`（严格校验整数且 `60..604800` 秒）与 `disposition`（`'inline' | 'attachment'`，附件模式下设置 RFC 5987 编码的 `ResponseContentDisposition`）。
     - 新增 `headObject`，通过 `HeadObjectCommand` 查询并返回脱敏后的大小、`lastModified`、`contentType`、`eTag`、`storageClass` 及有界清洗的自定义元数据（最多 32 项、过滤控制字符）；404 映射为 `OBJECT_NOT_FOUND`。
     - 新增 `renameObject`，严格校验单文件名（拒绝空字符串、空白、`\`、`/`、`.`、`..`、控制字符及 UTF-8 超 1024 字节路径），前置检查源存在与目标不重名（`OBJECT_ALREADY_EXISTS`），通过 `CopyObjectCommand(MetadataDirective: 'COPY')` + `DeleteObjectsCommand(Quiet: false)` 执行安全重命名，受 `expectedRevision`、`dataReadOnly === false` 与两端 `scopePolicy` 约束，并联动 `mountService.notifyS3LocationChanged` 定向刷新 VFS 挂载。
   - 回归验证：[verify-s3-ops.mjs](../../../../scripts/verify-s3-ops.mjs) 新增 TTL 越界/附件处置、`headObject` 与 `renameObject`（含重名拦截、`dataReadOnly` 阻断、删除失败回退 `RENAME_FAILED` 与协议能力矩阵）单元测试（12 checks passed）。

2. **WP-30-B（显式协议能力门控与右键操作矩阵，AT-151、AT-153）**
   - 在 [endpoint-capabilities.ts](../../../../src/workbench/endpoint-capabilities.ts) 新增 `resolveEndpointCapabilities()`，将 `supportsPresignedShare`、`supportsObjectKeyCopy`、`supportsObjectHeadMetadata`、`supportsObjectRename`、`supportsBucketMount` 严格限定于 `endpointRef.kind === 'connection' && connection.provider === 's3'`，本地目录或非 S3 扩展协议返回 `false`。
   - 更新 [FileContentView.vue](../../../../src/workbench/components/FileContentView.vue)：
     - 单文件右键新增「分享（生成预签名链接）…」、「对象详情 / 元数据…」与受写权限门控的「重命名…」。
     - 新增「复制」二级子菜单（`复制完整 ObjectKey` / `复制 Bucket / ObjectKey` / `复制 s3:// 完整 URI`），支持单选与多选按列表顺序换行拼接输出；本地根目录同样支持多选换行复制路径（修正先前测试中多选时误禁用复制路径的问题）。
     - 目录行新增「上传文件/文件夹到此目录…」（遵循折叠链目标前缀）；虚拟桶行新增「上传到此 Bucket…」、「复制 Bucket 名称」与「配置挂载此 Bucket…」快捷入口（经 [SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue) 预填 `mountConnId` 与 `mountBucket`）。

3. **WP-30-C（分享/元数据/重命名弹窗、非阻断 Toast 与 UI 评审 P0 收口，AT-152 至 AT-154）**
   - 在 [types.ts](../../../../src/workbench/types.ts)、[workbench-app.ts](../../../../src/workbench/workbench-app.ts)、[WorkbenchModals.vue](../../../../src/workbench/components/WorkbenchModals.vue)、[WorkbenchApp.vue](../../../../src/workbench/components/WorkbenchApp.vue) 与 [NavigationTree.vue](../../../../src/workbench/components/NavigationTree.vue) 实现预签名分享弹窗（15 分钟/1 小时/24 小时/7 天预设及内联/附件下载切换）、对象元数据详情弹窗、安全重命名弹窗与右下角 2.5 秒自动消失 `.bv-toast` 轻量反馈，移除 `AT-154` 目标外成功横幅干扰（保留错误与权限警告横幅）。
   - 结合 `UI 小多` 对照 Ardot 设计稿（`fileId: 741930672666016`）评审结果，同步收口全部 P0 视觉与交互问题（[tokens.css](../../../../src/workbench/tokens.css)、[views.css](../../../../src/workbench/views.css)、[workbench.css](../../../../src/workbench/workbench.css)、[BucketComboInput.vue](../../../../src/workbench/components/BucketComboInput.vue)、`CopyWorkbenchView.vue`、[SettingsDialog.vue](../../../../src/workbench/components/SettingsDialog.vue)）：修复全屏设置/抽屉顶部 `32px` 露底错位、左侧 5-Tab 溢出、双栏文件操作列 `5px` 溢出、补齐 `.wb-status.ok` 绿色令牌、移除 `<label>` 包裹 `BucketComboInput` 导致的按钮抢焦并增加视口底部向上翻转、`inlineAccessKeySecret` 改为失焦探测避免逐字触发 `ListBuckets`、将右键「复制此文件…」明确为「以此文件创建复制任务…」去歧义、且 `confirmS3Delete`/`saveDraftAsTask` 成功提示改走 `showToast`。

## 2. 验证环境与完整实测结果

测试平台：Windows 11 x64（`win32`）、Node `v20.16.0` / `v20.20.2`、Electron `30.5.1`、`rclone v1.74.1`；WSL `Ubuntu-20.04` Docker 双节点隔离 MinIO（`cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990` / `RELEASE.2026-12-14T00-10-59Z`）。以下全部检查均在最终代码修改后实测通过：

| 检查命令 | 覆盖范围与测试条件 | 通过结果 |
| --- | --- | --- |
| `npx vue-tsc --noEmit --pretty false` | 前端、Preload、主进程与公共模型全量 TypeScript 检查 | 0 errors |
| `npm run build:app` | `dist/`、`dist-electron/main/index.js`、`dist-electron/preload/index.js`、`copy-store-worker.cjs` 生产构建 | 退出码 0 |
| `npm run verify:s3-ops` | `signReadUrl` TTL/附件处置、`headObject`、`renameObject` 碰撞/写锁校验与 `resolveEndpointCapabilities` | 12 checks passed |
| 其余 18 项独立合同脚本 | `verify:storage-connections` (28)、`verify:connection-repository` (29)、`verify:connection-repository-electron` (4 phases)、`verify:main-browse` (13)、`verify:local-roots` (13)、`verify:mount-service` (5)、`verify:copy-spec` (59)、`verify:copy-runner` (10)、`verify:durable-copy-store` (43)、`verify:run-ipc` (10)、`verify:diagnostics` (6)、`verify:transfer-resume` (5)、`verify:directory-ux` (4)、`verify:directory-navigation` (25)、`verify:file-list-window` (19)、`verify:s3-config-catalog` (78 fields / 51 providers)、`verify:platform-retirement` (5)、`audit:platform-reliability` (5) | 全部退出码 0 |
| `node scripts/verify-bulk-migration-minio.mjs --with-ui` | 隔离 WSL 双节点 MinIO 批量迁移（AT-140~142）+ 完整 Electron UI E2E（含 AT-151~154 分享链接实时 HTTP GET、`headObject`、`renameObject`、多格式复制、虚拟桶挂载跳转与非阻断 Toast，零 SKIP） | 8 bulk + 35 UI checks passed (`runUuid=ab60a6e4`) |
| WSL Docker 容器与网络核查 | 运行后检查 `docker ps -a --filter name=bv-` 与 `docker network ls --filter name=bv-` | 零残留（空表） |
| `npm run verify:storage-specs` | 全量 25 份规格文档索引、定义闭合、本地链接与代码块校验 | 退出码 0 |
