# 主进程只读浏览接线切片

日期：2026-11-11。状态：隔离合同通过；真实 Electron 浏览与生产配置迁移待验证。

## 交付

主进程注册 `browse-connections`、`browse-open`、`browse-list` 与 `browse-close` 有限 IPC。
preload 暴露 `window.workbenchBrowse`。它不接收完整旧 Connection，也不返回凭据。
主进程通过内部 `publishConnection` 建立可信连接与密钥绑定。renderer 无发布 IPC。
主进程持有每个会话的独立 S3 SDK 客户端。一个 owner 最多 8 个会话。
范围、连接修订、页大小、响应内容与游标都在主进程检查。
SDK 游标仅存在主进程。渲染进程只拿到每会话不透明游标。
窗口导航和销毁关闭对应会话。晚到列表不返回为当前结果。
处理器拒绝其他窗口与非主 frame。错误回显只用固定错误码。
请求事件经已有主进程开发日志通道记录。别名不包含明文桶或对象键。

## 验证

- `pnpm run verify:main-browse`：13 项 fake SDK 与 handler 合同通过。
- 对新增主进程浏览模块执行严格 TypeScript 检查：通过。
- `pnpm exec vue-tsc --noEmit`：通过。
- `pnpm run build:app`：renderer、main 与 preload 构建通过。该命令不是安装包构建或真实窗口验收。
- `pnpm run verify:s3-browse-context`：13 项通过。
- `pnpm run verify:read-only-browser`：11 项通过。
- `pnpm run verify:storage-specs`：17 份设计文档与 84 个本地链接通过。

## 边界

没有可信配置仓库发布生产连接。主进程新接口当前返回空连接列表。
没有自动导入旧 renderer localStorage。旧配置、密钥、分享连接尚未迁移。
旧生产视图仍使用旧 preload 浏览，未切换到新主进程桥接。
本次没有真实 S3 网络、配置保存、metrics、quota 或完整诊断查询。
不将本切片视为 WP-04、WP-05 或 AT-105 全量验收。
