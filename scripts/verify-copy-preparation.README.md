# S3 主进程规格准备合同

## 运行

```powershell
npm run verify:storage-specs
npm run verify:copy-spec
npm run verify:copy-preparation
node scripts/verify-copy-preparation.mjs --report docs/specs/storage-workbench/validation/2026-11-07-copy-preparation.json
```

验证器不启动 Electron 或 rclone，不连接存储，不读取生产凭据，不消费旧队列。验证器使用项目 TypeScript 做严格类型检查，在系统临时目录编译新模块，运行后只清理本次生成且已验证位于临时根内的目录。报告只在全部检查通过后写入。

## 服务合同

主进程持有一个 CopyPreparationService。publishContext 和 revokeContext 仅供未来主进程连接/节点服务调用，不通过 IPC 暴露。publishContext 按字段白名单复制无秘密快照，后续修改调用方数组不会修改已发布快照。节点、连接、凭据或能力变化后必须替换或撤销旧快照。

preload 只新增 window.storageWorkbench.prepareCopy(request)。请求不能携带授权上下文、凭据、RC 方法或运行终态。处理器校验当前主窗口 webContents、主 frame 及完整文档 URL。URL 的 hash 可用于路由，其他路径、查询或来源变化不能沿用授权。

成功结果包含 stage=specificationOnly、spec 和 digest。该结果不是 dry run、批准凭证、持久运行或执行许可。接收方不能将该结果直接作为未来 Runner 的可信输入。未来 Runner 必须从服务端保存的规格读取并重新核对修订、权限、路径、实例和批准。

## 当前应用状态

应用已注册有限 IPC，但没有从旧 renderer 配置自动导入授权。生产注册表默认为空，合法窗口的有效请求返回 CONTEXT_UNAVAILABLE。WP-04 提供可信 Repository、作用域与节点探测前，不启用上下文发布。测试夹具不随应用发布为有效连接。

现有 SDK 浏览、传输队列和挂载流程保持原状。没有新增数据库写入、审计、RC 提交或任务执行入口。服务实例唯一不代表 AT-037 的多窗口运行消费合同已通过。

## 证据边界

37 项检查覆盖快照隔离、撤销、修订轮换、默认拒绝、窗口/frame/URL 校验、hash 路由、秘密拒绝和错误脱敏。窗口和 frame 使用模拟对象，不是 Electron GUI 安全测试。

旧应用仍启用 @electron/remote、nodeIntegration 和部分宽松 WebPreferences。本切片不建立对已被攻陷 renderer 的完整沙箱。开放新执行入口前，必须迁移相关高权限旧入口，并以真实 Electron 验证窗口、导航和 frame 边界。未完成这些验证时，不得宣称产品安全门禁通过。

verify:storage-specs 检查规范目录内 Markdown 的 UTF-8、编号定义唯一性、显式编号引用闭合、需求到验收的关联、本地链接存在性和代码围栏闭合。它不请求网络，不检查链接锚点，也不证明语义或真实后端能力。
