# 执行器纵切与真实 MinIO 复制验证

日期：2026-11-28。环境：Windows，rclone v1.74.1，MinIO `testmos`。
关联 WP-08、WP-20-A/WP-20-B 的切片；验收 AT-010、AT-018、AT-028 的部分证据。
本文不表示应用 IPC、GUI 批准流程或生产授权已交付。

## 新增部件

| 部件 | 文件 | 职责 |
| --- | --- | --- |
| RcdService | electron/main/storage-workbench/rcd-service.ts | 唯一本机 rcd，回环随机端口、Basic 认证、版本核对、调用与销毁 |
| SpecCompiler | electron/main/storage-workbench/spec-compiler.ts | 规格 → 内联 srcFs/dstFs，秘密只在内存，日志脱敏 |
| CopyRunner | electron/main/storage-workbench/copy-runner.ts | 领取 → 提交 → 轮询 → 终态，丢失按 unknown 处理 |
| 运行状态机 | durable-copy-store.ts（schema v2） | queued→submitting→running→终态，原子领取、中断恢复 |
| CopyService | electron/main/storage-workbench/copy-service.ts | 组合预演、执行与取消，单一活动运行表 |
| 预演 | electron/main/storage-workbench/copy-preview.ts | dry-run 验证 + 逐文件枚举，15 分钟有效期 |

## 真实环境事实

`testmos` 要求显式区域 `cn-changsha-test`。缺少区域时 S3 返回 400 AuthorizationHeaderMalformed。
该 MinIO 上传后不返回可用于校验的 MD5/ETag，完整性验证必须下载比对。
rclone v1.74.1 的目录复制 RC 方法是 `sync/copy`。`operations/copy` 不存在；`operations/copyfile` 仅用于单文件。
`core/version` 只接受 POST。GET 返回 404。

## 验证入口与结果

| 命令 | 结果与范围 |
| --- | --- |
| `npm run verify:real-s3-transfer` | 直连 rclone：上传、下载比对、清理通过 |
| `npm run verify:copy-runner` | 6 项：编译、脱敏、错误拒绝、rcd 启停 |
| `npm run verify:runner-real-s3` | 6 项：经 rcd 与状态机的真实复制、远端列举、回读、清理 |
| `npm run verify:durable-copy-store` | 40 项：含原子领取、状态跃迁拒绝、中断转 unknown |
| `npm run verify:preview-cancel` | 6 项：真实预演清单、截断标记、失败关闭、取消终态 |

仅使用 `vod-mcptest01/bucketview-smoke-20261128/` 独立前缀，运行结束自动清理。
凭据来自 WSL `~/.mc/config.json`，只经进程环境传给 rclone，不写入参数、报告或仓库。

## 未完成

应用内 IPC 与 UI 接线（运行创建、批准、进度订阅、取消）尚未交付。
真实预演 dry-run、Server-side copy 判定、settings 驱动的并发/限速/重试参数、取消通道与逐文件结果未实现。
远程节点、托管 history、quota 与 metrics 未验证。
连接公共 schema v2 与高级字段仍未接线。

## 预演与取消补充（同日）

预演使用一次 `sync/copy --dry_run` 验证可行性，再用 `operations/list` 递归枚举真实源清单。
清单超过 500 项时标记 `incomplete` 并截断展示，不静默缩短计划。
取消通过持久库 `requestCancel` 进入 `cancelling`，Runner 轮询发现后调用 `job/stop` 并等待引擎结束。
**取消只停止后续传输，已写入的对象保留。** 界面与文档不得声称回滚。
本机实测确认：`operations/list` 的 `fs` 必须包含 bucket，只写 remote 名称会返回 directory not found。
`config/create` 的 `parameters` 不得重复包含 `type`。
