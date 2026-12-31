# 既有平台风险复现

## 运行

```powershell
npm run audit:platform-reliability
node scripts/audit-platform-reliability.mjs --report docs/specs/storage-workbench/validation/2026-11-08-platform-audit.json
```

此工具只对可信工作区源码做隔离复现，不修复生产实现。报告状态为 knownIssuesConfirmed，不是 passed。退出码 0 只表示既有问题按夹具被复现，不表示应用安全，也不表示 AT-070 至 AT-075 已通过。

## 方法

- 读取 electron/preload/drivelist/win32.ts、electron/preload/drivelist/index.ts、electron/preload/index.ts 和 electron/preload/storage/fuse.ts。
- 使用项目 TypeScript 转译实际函数，不重新实现被测逻辑。
- 在 Node vm 中注入固定的命令、原生绑定、文件和进程替身。vm 不是运行不可信代码的安全沙箱，本工具只用于当前可信仓库。
- 复现原生发现失败转成功空列表、中文 net use 状态漏盘、成功路径仍调用外部命令、包装器吞错及 A-Z 同步根扫描。
- 复现无条件清盘请求、仅进程名认领、非 Windows 未确认 PID 终止请求，以及 HTTP 200 非 JSON 被视为无错误。
- 所有清盘、杀进程和文件删除都是替身记录，不执行真实副作用。不读取连接配置或凭据，不调用真实 RC 或外部程序。

报告记录源码及脚本哈希、时间、Node/TypeScript 版本、9 项复现和证据限制。真实平台矩阵、挂载归属、VFS 脏缓存与远程节点仍待验收。

## 退役方法

本工具不加入发布通过门禁。修复对应路径后，旧复现断言应不再成立。开发人员必须先把夹具迁移到新实现的安全合同，更新 08-reliability-and-simplification.md 的退役记录，再删除旧断言。不得为了保持此工具通过而保留问题。
