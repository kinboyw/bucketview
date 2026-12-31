# pnpm 开发启动修复记录

日期：2026-11-11。
环境：Windows、Node.js 20.20.2、pnpm 10.33.2、Electron 30.5.1。
状态：当前版本可以启动桌面预览。该结果不表示任务执行能力已完成。

## 1. 复现结果

pnpm run dev 可以启动 Vite，但不能启动 Electron。
Electron 报告安装不完整。
Vite 同时报告 Office 预览包的入口文件缺失。
pnpm ignored-builds 列出 Electron、Office、SQLite 及其他必要依赖。

原 pnpm-workspace.yaml 使用 allowBuilds。
当前 pnpm 10.33.2 没有按该字段执行依赖构建脚本。
本轮将配置改为 onlyBuiltDependencies，并保留明确的包名白名单。
本轮不全局放开所有依赖脚本。

本机 node_modules 中还存在 Windows 不能读取的依赖链接。
这些链接的重解析标记为 0xa000001d。
Windows 读取这些链接时报 EACCES。
使用 Windows pnpm 强制重建依赖链接后，该错误消失。
本记录不据此判断用户此前使用的安装命令或操作系统。

## 2. 修复内容

1. 使用当前 pnpm 支持的依赖构建白名单。
2. 重建 Electron、Office 预览入口及原生模块。
3. 使用 Electron 30.5.1 的 ABI 重建 SQLite。
4. 将 Vite 的 PDF 预构建入口限定到 vue3-pdfjs 的依赖。该依赖不再依靠 npm 的扁平提升布局。
5. 增加 pnpm run verify:dev-install。
6. 在 README 中记录启动、修复和预览边界。

安装或重建原生模块前，必须退出 BucketView 和开发服务。
仍在运行的 Electron 可以锁定 better_sqlite3.node，并导致 EBUSY。
开发人员禁止将该锁定错误当作缺少预构建二进制。

## 3. 验证结果

| 检查 | 结果 |
| --- | --- |
| pnpm rebuild | 必要依赖脚本及项目 postinstall 通过。 |
| pnpm install --offline | 安装和项目 postinstall 通过。 |
| pnpm ignored-builds | None。 |
| pnpm run verify:dev-install | 四组检查通过。 |
| Electron 原生模块 | Electron 30.5.1、ABI 123、内存 SQLite 查询与 koffi 加载通过。 |
| Vue 类型检查 | 通过。 |
| pnpm run dev | Vite、主进程和 preload 构建通过。主窗口到达首次渲染和显示阶段。 |

修复 PDF 预构建入口后，开发启动不再出现 pdfjs-dist 解析警告。
Electron 开发工具仍可能输出 Autofill.enable 协议警告。
该警告没有阻止本轮首次渲染和主窗口显示。
本轮未使用自动化工具完成真实桌面全部交互回归。
UI-03 的受控模拟交互证据仍见 [双存储实现记录](2026-11-10-ui03-dual-storage.md)。

## 4. 可预览范围

可以预览 Connection 栏、源多 Tab、单存储与双存储浏览布局。
每侧可以使用自己的目录树、路径、搜索、分页、选择和隐藏状态。
顶部 Tab 只切换源视图。
目标视图目前只提供浏览。
比较、预演、新任务参数和预设服务不在本轮开放范围内。
新的跨存储任务执行仍受 UI-06 门禁限制。
源侧仍有旧上传、下载和删除入口。预览真实存储时必须注意原有操作的副作用。

开发预览入口为 pnpm run dev。
必须在 Electron 桌面窗口内预览。
直接访问 Vite 地址不提供 preload API。
本轮测试进程在验证后关闭，避免占用下一次启动的端口和原生模块。

## 5. 后续白屏复核

首次渲染和主窗口显示日志不能单独证明页面内容可用。
用户随后报告白屏。本轮增加 CDP，并通过实际 DOM 与截图核对了当前工作台。
当前窗口已显示内容，但原始白屏根因尚未确定。
另已修复视图卸载时流量取消订阅的 contextBridge 克隆异常。
详见 [CDP 诊断记录](2026-11-11-cdp-diagnostics.md)。
