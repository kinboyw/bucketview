# 主进程连接与加密凭据仓库

日期：2026-11-12。状态：隔离合同及 Windows Electron 正常退出回读通过；新版 UI 和旧配置迁移待实施。

## 本批交付

- 主进程独立仓库读取 `userData/workbench-connections.json`，不读取旧 localStorage。
- 新保存 IPC 验证窗口、主 frame、文档来源、输入字段、容量预算和 expectedRevision。
- 连接及修订由主进程生成。首次创建必须提供一次性凭据。修改可保留已有凭据。
- 持久凭据整体经 safeStorage 加密，并绑定连接及凭据修订。无安全后端时拒绝保存，不返回明文降级结果。
- 仅会话配置不写文件。配置更新撤销旧浏览会话，停用连接不能开新会话。
- 临时文件写入、文件 fsync、rename 成功后才发布新修订。失败保留旧状态。
- 启动解密或文件损坏时拒绝继续写入，不静默清空文件或显示成空配置。
- 正常退出完成清理后使用 app.quit，允许 Electron 执行正常退出处理。

## 验证证据

- `pnpm run verify:connection-repository`：15 项通过，包含失败保持、仅会话、密文绑定、权限、修订和文件替换。
- `pnpm run verify:connection-repository-electron`：Windows、Electron 30.5.1、隔离 profile。真实 safeStorage 写入通过，另一 Electron 进程正常启动回读通过。
- 原生测试未启动业务窗口，未访问真实 S3，未使用生产 profile 或真实存储凭据。
- 首次原生试验立即 app.exit 后回读失败。改用正常 app.quit 并模拟 before-quit 清理后，重新运行通过。
- 新模块严格 TypeScript 检查、`pnpm exec vue-tsc --noEmit` 均通过。
- `pnpm run verify:main-browse`：13 项通过。`pnpm run verify:s3-browse-context`：13 项通过。`pnpm run verify:storage-connections`：27 项通过。
- `pnpm run build:app`：renderer、main 和 preload 构建通过。不等于安装包或真实业务窗口验收。
- `pnpm run verify:storage-specs`：17 份规范、260 个定义和 88 个本地链接通过。`git diff --check` 通过。

## 未完成与限制

保存和浏览接口已接主进程，但新版设置 UI 尚未调用。不能宣称新版界面已可保存或浏览真实连接。
旧配置和分享连接没有自动迁移。配置锁定的专用解锁、删除和恢复工具尚未交付。
本仓库只处理当前桌面 S3 凭据，不替代远程节点凭据代理或完整 SecretBroker。
正常退出回读不能证明首次初始化后强制结束、更新安装和断电安全。其他平台未验证。
旧版 encryptSecret 的明文降级尚未改动。只有新仓库采用拒绝降级合同。
不将本切片视为 WP-04、迁移或完整业务工作流全部通过。
