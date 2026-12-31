# 受控本地根发现

日期：2026-12-01。关联 REQ-050、DS-11、WP-19-B、WP-05；验收 AT-070、AT-071 的部分证据。
本文不表示挂载归属保护或旧盘符页面迁移已完成。

## 实现

| 部件 | 文件 | 职责 |
| --- | --- | --- |
| 根注册表 | electron/main/storage-workbench/local-roots.ts | 显式登记、校验、重叠拒绝、持久化与快照代次 |
| IPC 合同 | electron/common/storage-workbench/local-root-ipc.ts | list/pick/add/remove/verify |
| 处理器 | electron/main/storage-workbench/local-root-handler.ts | 主窗口守卫与错误码白名单 |
| 目录选择 | electron/main/index.ts | 系统对话框，取消视为无变更 |
| 复制上下文 | electron/main/index.ts | localRoots 取代 userData 占位 |

## 与 DS-11 的对应

- 不扫描 A-Z，不调用 net use 或 WMIC，不解析人类可读文本。
- 空注册表返回空列表，不推断空闲盘符。
- 只接受绝对本地路径；相对路径、UNC、文件与不存在的目标一律拒绝。
- 已登记根与新根存在父子或相同关系时拒绝，不静默扩大范围。
- 读、写权限分别探测；不可访问时拒绝登记，不当作可用空间。
- 重新校验区分只读与已消失；消失的根从允许列表移除。
- 写入失败不发布新根；快照带 generation，供后续晚到结果丢弃。

## 验证

| 命令 | 结果 |
| --- | --- |
| `npm run verify:local-roots` | 10 项：空表、登记、重叠、非法目标、写失败、删除代次、重启、拒绝访问、只读与消失、IPC 守卫 |
| `npm run verify:run-ipc-electron` | 真实 Electron + MinIO：未登记目录 SCOPE_DENIED；登记后预演、批准、执行、统计与清理通过 |

## 未完成

旧版两个设置页面尚未迁移到该服务，旧盘符入口未删除。
挂载归属保护（WP-19-C）与内部缓存操作退役（WP-19-D）未实施。
远程节点根发现未实现；当前只覆盖本机显式登记。
renderer 尚未提供登记界面。
