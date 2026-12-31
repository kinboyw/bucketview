# rclone 引擎合同验证

本工具落实存储工作台规范 WP-02 的首批本机合同。它不是应用任务中心、可信审计或真实后端的验收替代品。

当前规范 0.3 已收敛为 S3 优先。工具保留 0.2 引擎合同及原始报告格式，不因范围调整重写历史证据。SMB 注册检查只是已有引擎信息；Linux/POSIX、Samba、NFS 的未执行组不是当前 S3 发布依赖。当前只推进真实 S3、必要的 local 文件端点和远程 S3 执行验证。

## 运行

要求 Node.js 20.20 或更高版本，并使用 rclone v1.74.1。Windows x64 默认使用仓库现有 `bin/rclone-win32-x64.exe`。其他平台先检查对应仓库二进制，再从 PATH 查找。工具不下载软件、不访问生产连接，也不使用用户的 rclone 配置。

```powershell
npm run verify:rclone
npm run verify:rclone -- --binary C:\tools\rclone.exe --output C:\temp\bucketview-contract
```

真实环境转移烟测（需要授权的 MinIO profile，不再使用模拟器）：

```powershell
npm run verify:real-s3-transfer
node scripts/verify-real-s3-transfer.mjs --endpoint URL --region REGION --bucket BUCKET --prefix PREFIX --mc-profile PROFILE
```

脚本读取 WSL `~/.mc/config.json`，用随机子前缀隔离每次运行，从进程环境把凭据交给 rclone。
它不把凭据写入参数、报告或仓库；结束后删除远端夹具前缀和本地临时目录。

所有服务仅监听 `127.0.0.1` 的随机端口。RC 与 S3 模拟器使用运行时生成的测试凭据。凭据通过子进程环境和 RC 请求体传递，不进入命令行参数。工具清除继承的 RCLONE_* 配置，并使用独立空配置与缓存。

工具创建独立 fixture 子目录，不递归删除目录。默认输出系统临时目录。执行结束后关闭自己创建的服务和子进程，保留 report.json 与夹具用于核对。指定 --output 时，目录内 report.json 会被本次报告覆盖，fixture 仍使用唯一子目录。

退出码 0 仅表示已执行的本机合同没有失败。报告整体仍为 partial，因为真实环境组为 notRun。退出码 1 表示合同失败、引擎不兼容或运行中断。任何退出码都不自动批准发布。

## 覆盖范围

| 合同 ID | 实际验证 | 不代表 |
| --- | --- | --- |
| RC-VERSION、RC-AUTH | 固定版本与本地认证拒绝 | TLS、远程权限和 IPC 已安全 |
| BACKEND-INVENTORY | s3/smb/local 注册，未注册 nfs | Samba、NFS 或 POSIX 行为通过 |
| INLINE-LOCAL-COPY | 内联 local、异步接受、结束及 SHA-256 | 应用持久任务已经完成 |
| DRY-RUN-NO-WRITES | 不改变两端夹具，记录输出字段 | 完整逐文件计划、批准和危险操作安全 |
| PER-CALL-CONFIG-FILTER | 并发 DryRun/IncludeRule 隔离、独立统计组 | 所有 per-call 参数都已验证，或全局限速已变成独立限速 |
| MISSING-SOURCE-FAILS | 源不存在不会以零传输报成功 | 所有逐项错误分类正确 |
| CANCEL-ISOLATED-JOB | 慢 HTTP 模拟源取消，随后无关 copy 成功，未完成文件不成品化 | S3 multipart 或跨进程恢复 |
| S3-INLINE-ROUNDTRIP | 无预建 remote，S3 模拟上传/下载内容一致 | AWS/MinIO/KMS、multipart 和真实生产兼容 |
| S3-READ-INTERRUPTION-R2 | 单流一次断流后出现非零 Range，最终 SHA-256 正确 | 多线程、错误 Range、源变化或 R3 已通过 |
| R1-SKIP-COMPLETED | 引擎重跑时已完成项无新增传输字节 | 应用的重试关联和部分失败流程通过 |
| S3-COPY-CONTENT | S3 模拟路径之间复制内容正确 | 实际服务端复制或严格路线已证明 |
| RC-JOB-EXPIRY | 裸 RC 短保留期后无法查询结果 | 可以从裸 RC 恢复永久历史 |
| RC-INSTANCE-JOB-ID-REUSE | 不同 rcd 进程的 jobId 可以相同 | 地址/版本能证明实例身份，或真实远程重启已验收 |
| REPORT-SECRET-SCAN | 本工具结构化报告不包含生成的哨兵秘密 | 应用数据库、日志和全部崩溃材料已脱敏 |

`rclone serve s3` 是实验性模拟器，使用同一引擎的两端可能掩盖共同错误。测试刻意关闭 multipart。它提供 M/L 证据，不提供真实 S3 的 R 证据。

每个报告记录引擎哈希、脚本哈希、代码提交、工作区是否有未提交内容、机器与 Node 版本、每项耗时、结果和未执行组。合同 ID 关联 AT 仅表示覆盖该用例的一部分，不能据此把整个 AT 标为 passed。

## 当前 S3 与后续扩展环境

先由环境负责人准备以下隔离资源，再按 `docs/specs/storage-workbench/05-acceptance.md` 执行。不得将真实密钥提交进仓库。

1. 独立 S3 测试桶与最小权限测试身份，注明版本控制、加密、multipart 与服务端复制条件。
2. Linux 非特权执行身份和独立 POSIX 根目录，提供只读、权限、符号链接与特殊文件夹具。
3. 独立 Samba 分享、测试用户/域及协议、签名、加密策略；提供拒绝权限与锁冲突条件。
4. 已挂载的独立 NFS export，记录 mountpoint、挂载来源、身份映射与只读状态；由环境负责人控制卸载与 stale-handle 注入。
5. 可信远程节点及受保护 RC 通道，允许对其网络流量和后端请求取证。不能只用同机第二进程证明服务器迁移。

当前仅准备第 1、5 项，以及 S3 上传下载所需隔离 local 目录。第 2、3、4 项属于后续扩展，不在本轮实施或 S3 发布门禁中。

这些真实环境尚未接入自动 runner。准备就绪后，应新增显式、受范围约束的外部验证入口，不能把本机工具改成默认扫描或写入已有连接。
