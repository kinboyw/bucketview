# 双存储视图验证

## 1. 模型与构建

~~~powershell
npm run verify:read-only-browser
npm run verify:workspace-session
npm run verify:directory-navigation
npm run verify:file-list-window
npm run verify:s3-browse-context
npx vue-tsc --noEmit --pretty false
npm run build:app
npm run verify:storage-specs
git diff --check
~~~

只读浏览会话检查使用假客户端。该检查不访问存储网络。
会话检查覆盖独立客户端、配置捕获、会话预算、关闭、迟到结果和初始化失败清理。

## 2. Renderer 检查

测试环境必须提供 Playwright 和可启动的 Chrome。
生产依赖不包含 Playwright。本脚本不下载浏览器。

1. 用本地静态 HTTP 服务提供构建后的 dist。服务必须设置正确的 MIME 类型。
2. 创建隔离 browser context。视口使用 1440 × 960。
3. 导入 fixtures/directory-navigation-renderer.mjs、fixtures/file-list-window-renderer.mjs 和 fixtures/dual-storage-renderer.mjs。
4. 将三个安装函数序列化为同一段 init script。按目录桩、大目录桩、双存储桩的顺序执行。
5. 创建 page。设置单项等待超时。
6. 导入 verify-dual-storage-renderer.mjs。调用 verifyDualStorageRenderer(page, localUrl)。
7. 保存返回的 checks、pageErrors 和 consoleErrors。
8. 在不同隔离 context 中重跑原文件列表与目录导航 Renderer 检查。
9. 保存双栏截图。关闭隔离 context、浏览器和静态服务。

双存储桩提供固定桶连接与虚拟桶连接。
大目录桩按需生成批次。该桩不创建十万项 DOM。
双存储桩记录只读会话的打开、关闭和显式请求目标。
双存储桩拒绝模拟写入，并统计目标拖入文件后的源上传路径读取。
预期模拟写入数为零。预期目标拖入后的源上传路径读取数为零。

## 3. 证据边界

Renderer 检查不能代替真实 S3、Electron 网络或主进程授权验收。
读取会话 ID 不是权限证明。读取会话不产生可执行任务。
目标视图不显示下载、上传、删除、签名或真实跨存储复制入口。
源视图继续保留旧操作。旧操作不属于新任务执行合同。
关闭目标视图会调用客户端销毁。该检查不证明真实提供者立即终止网络请求。
