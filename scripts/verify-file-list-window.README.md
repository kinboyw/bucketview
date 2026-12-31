# 文件列表窗口验证

## 模型检查

~~~powershell
npm run verify:file-list-window
npm run verify:workspace-session
npm run verify:directory-navigation
npm run verify:s3-browse-context
npx vue-tsc --noEmit --pretty false
npm run build:app
~~~

模型检查不访问存储网络。模型检查不提交写入。

## Renderer 检查

测试环境必须提供 Playwright 和可启动的 Chrome。
生产依赖不包含 Playwright。本辅助脚本不自动下载浏览器。

1. 用静态 HTTP 服务提供构建后的 dist。正确设置脚本、CSS 和 SVG 的 MIME 类型。
2. 创建隔离的 Playwright browser context。视口使用 1440 × 960。
3. 导入 scripts/fixtures/directory-navigation-renderer.mjs 中的 installDirectoryNavigationFixture。
4. 导入 scripts/fixtures/file-list-window-renderer.mjs 中的 installFileListWindowFixture。
5. 将两个函数序列化为同一段 init script。先执行目录桩，再执行大目录桩。不要依赖多个 init script 的执行顺序。
6. 创建 page。设置单项等待超时，例如 6000 毫秒。
7. 导入 scripts/verify-file-list-window-renderer.mjs。调用 verifyFileListWindowRenderer(page, localUrl)。
8. 保存返回的 checks、pageErrors 和 consoleErrors。
9. 用另一隔离 context，仅安装目录桩。执行 verifyDirectoryNavigationRenderer(page, localUrl)。
10. 关闭隔离浏览器和本地静态服务。

大目录桩提供 500 批，每批 200 项，共 100000 项。
脚本只按需生成被请求的批次，不创建十万项 DOM。
脚本包含模拟写入计数。预期计数为零。
脚本包含 9000 像素高视口。该检查必须仍可到达最后一项，并维持 tbody 不超过 200 行。
这些结果不能替代真实提供者性能测试或主进程授权验收。
