# 前端 Demo 分阶段补齐记录

日期：2026-11-11。
批准依据：用户同意按阶段补齐设计稿与旧前端对照评审中的缺口。
范围：隔离前端 Demo、模拟交互、前端合同与验证证据。

本批沿用已认可的四份 Ardot 设计基线，不重新设计主布局。
本批不修改生产 Electron 入口，不接入真实凭据、真实存储或真实写操作。
本批不关闭真实协议、恢复、性能、打包或发布验收。

## 1. 阶段 A：路径、范围与 Bucket

对应缺口：AUD-01、AUD-02、AUD-03。

原始路径使用保留空段的切片模型。路径输入不再删除前导和重复斜杠。
面包屑用完整原始前缀定位。上一级只删除一层，包括空层级。
范围根与默认打开位置分别建模。默认位置不再取代树根。
Bucket 范围从 Bucket 根建树。前缀范围从允许前缀建树。
前缀范围的默认路径留空时，保存显式范围根。非空路径仍须通过范围校验。
全部 Bucket 范围可以不设默认 Bucket，并从虚拟根打开。
两侧分别提供 Bucket 选择器。切换源 Bucket 不改变目标位置。
虚拟根禁用文件操作、目录任务、比较与复制预演。

涉及实现：`raw-path.ts`、`workspace.ts`、`fixtures.ts`、`StorageView.vue`、`NavigationTree.vue` 和 `FileContentView.vue`。
本批没有改变 `src/common/storage-connection.ts` 的连接合同。
模拟 Bucket 列表和路径分支不代表远端枚举结果或 IAM 权限。

## 2. 阶段 B：连接、系统与插件配置

对应缺口：AUD-04、AUD-05。

连接表单保存寻址模式、启用状态与配置锁定值，不再写入固定常量。
锁定表单禁止编辑、保存和删除。解除锁定需要明确确认。
停用连接关闭其源 Tab 和目标视图。停用连接不能新建浏览会话或通过复制校验。
配置锁不改变后端读写权限。启用状态不代表真实网络可达。

系统设置增加默认下载目录、隐藏或退出、退出确认、日志级别、示例日志和日志目录入口。
下载对话框复制默认下载目录，仍允许修改本次目标。
插件设置分别管理 rclone、WinFsp 和 mpv 路径。
路径变更显示待检测。相对路径显示无效。模拟成功必须显示未检测本机。

系统设置与插件配置保存在本次会话。页面刷新后恢复示例。
Electron 阶段须独立持久化偏好，不恢复工作区和未保存草稿。
浏览器不读取真实日志，不打开本机目录，不操作托盘，不安装或启动程序。

## 3. 阶段 C：文件工作流与排序

对应缺口：AUD-06、AUD-07。

目录行支持上传到指定目录。文件拖入内容区复用上传确认。
拖到目录行时，目标快照使用该目录，不隐式改变浏览位置。
目录选择保留相对层级。只收集名称、大小和相对路径，不读取文件内容。
清单上限为 1000。超限、重复或无效相对路径拒绝整份新清单。
更改清单后必须重新确认。对话框只展示前 20 项，并显示完整数量。
当前不递归展开拖入的目录。界面明确提示改用目录选择器，不静默遗漏目录。

反选仅处理当前缓存筛选结果，并保留缓存外和筛选外选择。
源 Tab 菜单支持关闭当前、其他、右侧和全部源标签。
关闭按 Tab ID 执行，不按连接 ID 执行。任何源标签关闭不影响目标。
连接右键编辑打开指定连接，不依赖当前活动源。

名称、大小和修改时间支持缓存升降序。目录始终排在文件前。
排序不改变缓存页、分页游标或对象身份，不追加远端枚举。
两侧排序独立。表头提供键盘按钮与 aria-sort。底栏显示缓存排序范围。

## 4. 阶段 D：验证记录

阶段 A 至 D 已完成。AUD-01 至 AUD-07 的前端缺口已关闭。
关闭只适用于本报告约定的 Demo 范围。真实存储、原生插件和本机行为仍待 Electron 接线。

| 检查 | 结果 | 证据范围 |
| --- | --- | --- |
| `pnpm run verify:ui-lab` | 57 组通过 | 工作区 23、产品流程 10、右键 11、分阶段补齐 13 |
| `pnpm exec vue-tsc --noEmit` | 通过 | 根工程类型检查；UI Lab 构建另含自身类型检查 |
| 六项领域合同脚本 | 113 项通过 | 连接 27、会话 20、目录树 25、列表窗口 19、S3 上下文 11、只读服务 11 |
| `pnpm run verify:storage-specs` | 通过 | UTF-8、定义和引用、本地文档链接及代码围栏 |
| `npm --prefix tools/ui-lab audit` | 0 vulnerabilities | 当前隔离依赖安装，不是未来安全保证 |
| `git diff --check` | 通过 | 已跟踪差异的空白检查 |
| 当前 4350 服务 | HTTP 200 | 本机预览入口可达 |

浏览器为 Chrome 156.0.8078.80。已检查 1440×960、1024×768、浅色与深色。
四套浏览器回归没有页面异常或外部网络请求。
入口 JavaScript 为 395027 bytes，gzip 为 127874 bytes。CSS 为 29523 bytes，gzip 为 6280 bytes。
体积数据来自实际构建，不是 Electron 内存、延迟、吞吐量或安装包结论。

本轮保留原有负向校验。前缀默认路径留空现表示范围根，原默认位置越界用例改为显式 `outside/`。
该用例继续验证越界拒绝。新增用例单独验证留空默认位置、空段父级和虚拟根操作禁用。

报告：

- [工作区回归](2026-11-11-frontend-completion/workspace-verification.json)
- [产品流程回归](2026-11-11-frontend-completion/product-verification.json)
- [右键回归](2026-11-11-frontend-completion/context-verification.json)
- [A 至 D 补齐回归](2026-11-11-frontend-completion/verification.json)

阶段截图：

- A：[原始路径](2026-11-11-frontend-completion/A-raw-prefix.png)、[范围根](2026-11-11-frontend-completion/A-scope-root.png)、[独立 Bucket](2026-11-11-frontend-completion/A-independent-buckets.png)。
- B：[连接标志](2026-11-11-frontend-completion/B-connection-options.png)、[系统设置](2026-11-11-frontend-completion/B-system-settings.png)、[插件路径](2026-11-11-frontend-completion/B-plugin-paths.png)。
- C：[目录上传](2026-11-11-frontend-completion/C-directory-upload.png)、[两侧独立排序](2026-11-11-frontend-completion/C-independent-sort.png)。
- D：[1024 深色插件](2026-11-11-frontend-completion/D-compact-dark-plugins.png)、[深色系统设置](2026-11-11-frontend-completion/D-compact-dark-system.png)、[深色菜单](2026-11-11-frontend-completion/D-compact-dark-menu.png)。

复现命令：

```powershell
pnpm run verify:ui-lab
pnpm exec vue-tsc --noEmit
pnpm run verify:storage-specs
pnpm run verify:storage-connections
pnpm run verify:workspace-session
pnpm run verify:directory-navigation
pnpm run verify:file-list-window
pnpm run verify:s3-browse-context
pnpm run verify:read-only-browser
npm --prefix tools/ui-lab audit
```

## 5. Electron 接线门禁

本批关闭的是前端评审缺口，不是真实后端能力验收。
下一阶段先复用已验证的领域合同，接入可信配置读取和只读浏览。
保留旧入口回退开关。新旧队列不得同时消费同一提交。
预览、对象分享、本机对话框、系统偏好和插件检测逐项替换模拟边界。
上传、下载、复制和删除必须经过统一服务、预演及批准门禁后再接线。
本机 CDP 沿用已有安全合同，不在浏览器 Demo 启动端口。
Connection Share 继续后置。

关联：[前端合同](../14-frontend-demo-contract.md)、[原始评审](2026-11-11-design-legacy-review.md)。
