# CDP 与真实桌面诊断验证

日期：2026-11-11。平台：Windows x64。Electron：30.5.1。

## 1. 本轮实现

- 主进程在 ready 前配置 CDP。开发默认开启，打包默认关闭。
- 监听地址固定为 127.0.0.1。端口由系统分配。
- `BUCKETVIEW_CDP=0/1` 控制下次启动。非法值关闭 CDP。
- 主实例先清理旧发现文件。日志报告当前端点。
- `pnpm run cdp:status` 验证存活与 browser 身份，再列出业务页面。
- `pnpm run verify:cdp` 检查开关、发现及失效上下文。

## 2. 验证结果

| 检查 | 结果 | 证据边界 |
| --- | --- | --- |
| CDP 合同 | 15 项通过 | 模型及本机 HTTP 夹具，不替代真实发布包 |
| 默认开发启动 | 通过 | 真实 Electron，独立临时 profile，无已配置存储 |
| 真实监听 | 127.0.0.1，动态端口 | Windows TCP 监听表 |
| 发现与目标枚举 | 通过 | 当前真实实例的 /json/version 与 /json/list |
| 关闭 CDP | 通过 | 注入旧端口、外网地址和 wildcard 参数后，仍无监听和发现文件；页面正常渲染 |
| DOM 与截图 | 通过 | 真实 preload、应用壳、连接侧栏、欢迎页均存在 |
| 刷新异常采集 | 0 项 | 隔离 profile 的 Runtime 异常、error 控制台与 Log error |
| 流量取消订阅 | 修复后通过 | 真实 contextBridge 调用，不是浏览器 mock |
| Vue 类型检查 | 通过 | pnpm exec vue-tsc --noEmit |
| 文档引用 | 通过 | pnpm run verify:storage-specs |
| 补丁空白检查 | 通过 | git diff --check |

结果数据：[2026-11-11-cdp-diagnostics.json](2026-11-11-cdp-diagnostics.json)。
隔离截图：[2026-11-11-cdp-desktop.png](2026-11-11-cdp-desktop.png)。
截图使用脚本入口运行真实构建文件。标题中的 v30.5.1 来自 Electron 夹具入口，不是产品发布版本。
启动夹具为 `scripts/fixtures/desktop-smoke.cjs`。该入口必须指定独立 `BUCKETVIEW_SMOKE_PROFILE`。
本轮测试进程已关闭。用户开发进程保持运行。

## 3. 白屏结论与相关修复

本轮通过 CDP 读取了用户当前窗口。实际 DOM 和截图显示工作台及文件列表。
本轮没有确定原始白屏的唯一根因。此前仅依据首次渲染日志判断可用，证据不足。
后续白屏验收必须同时检查实际内容、截图与运行时事件。

本轮独立复现了视图卸载异常：`An object could not be cloned`。
`onTraffic` 返回的清理函数隐式返回 EventEmitter。
Electron contextBridge 不能克隆该返回对象。
修复让清理函数返回 undefined，同时保留移除监听器的操作。
修复后，真实 preload 的订阅与取消订阅调用通过。
该错误与视图切换相关，但本轮不把它认定为原始白屏的根因。

诊断没有执行存储写操作，也没有清空用户配置。
用户 profile 的截图与 DOM 可能包含业务数据，未保存到仓库。

## 4. 未完成项

- AT-099 的打包默认行为目前只有模型证据，仍需实际发布包验证。
- macOS 和 Linux 的实际监听与路径未验证。
- MCP server、工具权限和输出脱敏尚未实现。AT-103、AT-104 待验证。
- 真实存储完整交互和传输回归不属于本轮 CDP 验收。
- 比较、预演、任务参数和真实跨存储执行仍按既有门禁推进。
