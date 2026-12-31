# 持久临时 copy 仓库合同

## 用途

验证 WP-03 / WP-20-A 的隔离持久化切片。此工具不打开 BucketView 窗口，不提交 rclone，不读取用户连接或生产数据库，不切换旧 SDK 队列。

运行：

```text
npm run verify:durable-copy-store
node scripts/verify-durable-copy-store.mjs --report docs/specs/storage-workbench/validation/2026-11-10-durable-copy-store.json
```

工具先严格编译四个目标 TypeScript 文件，再使用项目已安装的 Electron，以 ELECTRON_RUN_AS_NODE=1 启动隐藏子进程。子进程中的 worker_threads 加载已安装的 better-sqlite3。工具不重新编译或替换原生模块。

编译文件和数据库位于工作区内唯一的 .tmp-durable-copy-* 目录。清理前校验解析后的绝对路径及前缀。报告只在全部检查通过后写入。Windows PowerShell 对 npm 转发 --report 的处理可能不同，保存报告时优先使用上面的 node 直接入口。

## 实现边界

- DurableCopyStore 只提供可信批准记录落库、copy 接受、按 actor 范围读取、keyset 分页和关闭。
- 数据库必须使用显式绝对本机路径。目录缺失、相对路径、内存数据库、外来数据库及未来 schema 都拒绝；没有 cwd 或内存回退。
- 新库使用独立 application_id、schema_migrations、WAL 和 synchronous=FULL。当前只有初始 schema 1，没有旧库迁移器。
- copy 接受在同一事务内写入运行、单个 transfer 阶段、未提交意图、批准消费和接受审计。重复请求号按 actor 及规格去重。
- 当前只有 queued / notSubmitted。没有领取、RC 提交、终态更新、自动恢复、逐文件台账或多阶段执行接口。schema 1 的单阶段约束不能被当作已支持 transfer/verify/delete 管道。
- 记录从 worker 或 Electron 进程终止后可读，不表示实际文件传输已恢复。报告中的 acceptance 字段表示相关需求，不表示这些验收整体 passed。

## 批准与信任边界

recordApproval 是内部 Repository 写接口，不是用户批准服务。它校验规格摘要和记录绑定，但不证明 PreviewPlan 完整、用户已确认、源文件可重开、权限当前有效或执行节点身份可信。

工具使用合成可信批准夹具。生产必须先由受控服务验证预演、授权、清单和来源，再调用此接口，并在执行前重查状态。禁止将 recordApproval、context 或 actorId 直接作为 renderer 可提交的授权依据。

本切片没有注册新 IPC，没有修改 preload 和主窗口入口，也没有在应用启动时创建该仓库。工作线程入口尚未接入 Vite / electron-builder 打包。不得绕过这些缺口开放临时传输。

## 检查内容

33 项检查覆盖原生模块加载、外来库保护、摘要/字段限制、批准绑定与消费、过期、事务回滚、重复请求、并发去重、工作线程重启、整 Electron 进程终止、丢失正常响应后的回读、游标顺序、查询索引及无秘密投影。

数据库写故障使用隔离库的触发器制造，并确认运行、阶段、意图、审计及批准消费全部回滚。工作线程标为故障后不继续处理数据；必须关闭并显式重开核对。

工具未模拟真实存储副作用。未证明远端恰好一次、真实应用 IPC 权限、客户端完整恢复、十万条性能、断电持久性、打包或 macOS/Linux 兼容。
