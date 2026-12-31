# 首轮推进与验证记录

版本：0.13。日期：2026-11-11。状态：新增连接模型与旧格式适配验证；生产迁移、UI 切换、MCP 和新任务执行仍未交付。

本机诊断增量：WP-21-A 已实现。15 项 CDP 合同检查、真实 Electron 的回环监听、关闭开关、DOM、截图、刷新及 preload 取消订阅已验证。打包默认行为仅有模型证据。跨平台及 MCP 待验证。详见 [CDP 诊断记录](validation/2026-11-11-cdp-diagnostics.md)。本轮未确定原始白屏根因，不用首次渲染日志替代可见内容验收。

UI 重构增量：用户已同意技术选型方案。隔离 Vue/Reka 工作台、双存储独立导航、两个列表窗口适配器及浏览器检查已实现。此结果不替代生产接线、Electron、真实 S3 或性能验收。详见 [重构启动记录](validation/2026-11-11-ui-reconstruction-start.md)。

连接模型增量：WP-04 的 S3 纯模型与旧格式适配切片已实现。27 项合同检查及 23 个隔离浏览器场景通过。旧前缀首尾斜杠存在归一化歧义时要求核对，不自动迁移。配置中心仅展示示例模型；真实凭据写入、批量迁移、节点绑定和保存尚未接线。详见 [连接模型记录](validation/2026-11-11-storage-connection-model.md)。连接分享继续后置。

## 1. 本轮已确认范围

- 用户最新决定：先完成 S3 协议。本地文件仅作为上传下载端，POSIX 专业迁移、SMB/Samba、NFS、FTP、SFTP 与 WebDAV 后置。
- 上传、下载和迁移统一采用 rclone。保留 SDK 的浏览、游标及专业读取，不保留默认双下载执行器。
- 本机和远程控制属于底座。裸 RC 与持久托管模式分开声明。
- 先验证执行与数据合同，再改页面。已有运行代码本轮未切换。
- 后续以固定 rclone 版本为支持基准，优先评估 SMB/Samba、NFS、FTP、SFTP、WebDAV。候选与安全边界见 07-protocol-roadmap.md，不提前进入当前 S3 迭代。

当前追踪基线包含 49 条功能需求、8 条非功能要求、12 个模块、10 个系统设计部分、18 个工作包和 68 个验收用例。

## 2. 新增可运行工具

入口：`npm run verify:rclone`。

实现：`scripts/rclone-contract.mjs`。使用说明：`scripts/rclone-contract.README.md`。工具只创建本机 loopback 服务和隔离临时夹具，不使用已有存储配置，不写入生产数据。

首轮使用仓库现有 rclone v1.74.1。平台为 Windows x64，Node 为 v20.20.2。引擎与脚本 SHA-256、代码基线、未提交状态、机器和执行耗时保存在报告中。

## 3. 保存的运行证据

| 报告 | 执行方式 | 结果 |
| --- | --- | --- |
| [windows-local.json](validation/2026-11-07-windows-local.json) | npm run verify:rclone | 15 项引擎合同通过，0 项失败，8 类环境/应用场景未执行 |
| [environment-isolation.json](validation/2026-11-07-environment-isolation.json) | 外部设置 RCLONE_CONFIG 为不存在路径，RCLONE_DRY_RUN=true，RCLONE_RC_NO_AUTH=true 后运行 | 相同 15 项通过；既有环境未改变真实写入和认证拒绝结果 |

第二份报告验证工具清除外部 rclone 配置影响。上述环境变量随后已恢复。两份报告的脚本哈希相同。报告整体均为 partial，releaseGatesPassed 均为 false。

以上两份引擎 JSON 是规范 0.2 的原始记录，保留不改写。后续规范版本不表示自动重新执行或通过产品验收。原报告中的 Linux/POSIX、Samba、NFS 未执行组不再是当前 S3 发布的阻断项；其余真实 S3、远程路线、预演和恢复证据缺口仍需补齐。

另验证不存在的 --binary：输出失败报告并以退出码 1 结束，没有假报成功。执行 `node --check scripts/rclone-contract.mjs` 和 `git diff --check`，结果通过。

`npm run build:app` 已通过，包含 renderer、主进程和 preload 构建。存在项目已有的 npm 配置、Vite CJS 与 PDF 依赖 eval 警告，本轮未处理。构建成功不代表协议、运行恢复或数据迁移通过。

## 4. 已得到的引擎证据

1. RC 版本可查询，受保护目录请求在无认证时被拒绝。
2. 引擎注册 s3、smb、local；未注册原生 nfs。注册存在不表示真实服务已验证。
3. 内联 local 配置可异步复制，夹具 SHA-256 一致。
4. dry run 未修改两端。当前简单调用的 job output 没有逐项计划字段；尚不能据此批准删除。
5. 并发 DryRun 和 IncludeRule 按调用隔离，统计组可分开；未证明独立限速等其他参数。
6. 源不存在产生失败，不会因为零传输而成功。
7. 慢模拟源可取消；另一个 copy 可以成功；未完成文件没有以最终名出现。
8. S3 模拟器支持内联配置上传/下载，无需预建 remote，内容哈希一致。
9. 单流 S3 模拟下载在一次中途断流后产生了非零 Range 请求，最终哈希正确。这是 R2 证据，不是 R3 证据。
10. 重跑可跳过已完成内容。S3 模拟路径之间的 copy 内容正确，但未证明其实际传输路线。
11. 裸 RC 完成记录可以过期。不同进程的首个 jobId 可以相同。运行必须绑定实例，不能只绑定数值 ID。
12. 工具报告未包含生成的哨兵秘密。未对应用库、播放器或所有崩溃材料作出脱敏通过声明。

初次执行曾暴露两个夹具问题：断流匹配没有剥离 S3 查询参数，以及正常合同共享了过短的 job 过期时间。工具已修正，短过期单独在专用实例测试。不能将这两项夹具失败记为 rclone 产品缺陷。

## 5. 后置 NFS 的兼容取舍

裸 RC 可以对 local 路径操作，但不能证明该目录背后的 NFS export 仍挂载。目录在卸载后仍可能存在。若继续写入，数据可能落入执行节点的下层文件系统。

因此保留 REQ-049 与 ADR-18：后续启用 NFS 时，写入必须具有节点侧挂载身份与执行路径保护。仅做 stat 或轮询 mountinfo 不足以消除竞态。WP-16 已按 ADR-19 后置；本轮不开发该保护，也不因此阻断 S3 发布。

这是本次范围确认后发现的架构约束，不是已完成实现。SMB 原生协议访问和 OS 已挂载 SMB 是两种接入模式，也必须独立说明身份和安全保证。

## 6. 未完成项与进入条件

| 项目 | 当前状态 | 进入条件与负责人角色 |
| --- | --- | --- |
| 真实 S3 | 未执行 | 环境负责人提供独立桶、身份、版本/加密与权限策略；存储开发执行 AT-028、AT-029、AT-060 |
| Linux/POSIX 专业迁移 | 后置，当前不适用 | 后续扩展时准备 Linux 身份和隔离根，执行 AT-061 |
| Samba | 后置，当前不适用 | 后续扩展时提供分享和身份，执行 AT-062 |
| NFS | 后置，当前不适用 | 后续扩展时提供挂载/export 与保护，执行 AT-063 |
| 远程 S3 路线 | 未执行 | 可信远程节点、受保护 RC 及流量/后端取证；执行引擎开发执行 AT-010、AT-011；AT-012 仅在开放严格策略时适用 |
| R3 与源变化 | 未证明 | 产品确认必要组合；执行引擎开发补充 AT-058 至 AT-060，不默认 SDK 兜底 |
| 完整逐项预演 | 未证明 | 执行引擎开发验证结构化动作清单；危险写入口继续禁用 |
| 持久任务与恢复 | 未实现 | WP-03/WP-11/WP-15 的应用或节点服务合同完成后故障注入 |
| GUI 大列表预算 | 未测量 | 前端和测试使用 F1/F2 及生产构建执行 AT-049 至 AT-052 |

不要求把真实凭据写入聊天或仓库。外部环境需要通过后续显式、安全、限定范围的配置入口接入。本机工具不会自动发现或使用当前已有账号。

## 7. 下一批实施顺序与完成标准

1. WP-03：以已验证的纯规格切片为基础，实现运行意图、有限 IPC 和数据库事务。多窗口只有一个执行所有者，失败不能由 UI 改写成功。
2. WP-04：实现连接修订、SecretBroker、节点能力与可信边界。加密失败拒绝持久化，内联秘密不入普通历史。
3. WP-05：以不可变 LocationRef 保留 S3 SDK 游标，并接入上传下载所需本地文件浏览。晚到请求不串扰双面板，不扩展 POSIX 专业能力。
4. WP-02 继续补充真实 S3、预演与远程执行合同；WP-16 不进入本轮。不得用模拟通过关闭真实 S3 待办。
5. 以上合同具备后进入 WP-08/WP-09 的本地与远程 copy 纵向闭环，再整合预演与任务中心。

G0 仍需登记真实 S3 服务、首批平台、S3 元数据兼容范围、R3 必要场景和 GUI 基准机器。现有性能预算保持不变，不能因收敛协议范围而降低 S3 验收标准。

## 8. WP-03 规格切片交付

实现：`electron/common/storage-workbench/copy-spec.ts`。验证入口：`npm run verify:copy-spec`。使用说明：`scripts/verify-copy-spec.README.md`。

[copy-spec.json](validation/2026-11-07-copy-spec.json) 保存本轮 52 项通过结果、TypeScript 版本、代码/验证器哈希、运行时间和边界。它关联 AT-065 的纯规格合同，不代表整个 REQ-008 的真实后端授权已完成。

已验证：严格 TypeScript 检查、属性顺序无关的稳定摘要、策略与版本变化、凭据修订变化、连接与桶/前缀权限、节点归属、字段白名单、错误不回显秘密、S3 精确名称、词法路径根、Windows 设备名/ADS、远程节点绑定、递归自复制阻止与不可变快照。

该纯函数切片当时没有实现 IPC sender 校验、服务唯一所有者、SQLite schema migration、真实 IAM/realpath 探测、SecretBroker、RC 转换提交和批准执行。后续服务增量见第 9 节。程序仍只生成无秘密规格，不替换或消费现有传输队列。不得将纯函数通过称为 G1/G2 通过。

本轮还重新运行 npm run verify:rclone，原 15 项引擎合同通过。原始运行报告仍为 partial，真实 S3 等环境组未执行。不会把后端注册和同机第二进程当作真实协议/远程路线证据。

## 9. WP-03 主进程准备服务增量

协议路线已统一为固定 rclone 版本能力基准，候选包括 SMB/Samba、NFS、FTP、SFTP 和 WebDAV。当前继续 S3，不提前实现候选协议。NFS 当前没有原生注册后端，后置方案仍要求可信节点挂载保护。

实现：electron/main/storage-workbench/copy-preparation.ts、electron/common/storage-workbench/ipc.ts，以及 main/preload 中的有限接入。主进程仅持有一个准备服务，不在窗口创建时重复注册处理器。旧队列不变。

验证入口：npm run verify:copy-preparation。说明见 [服务合同说明](../../../scripts/verify-copy-preparation.README.md)。[准备服务报告](validation/2026-11-07-copy-preparation.json) 保存 37 项通过结果、严格类型检查、版本、时间和源文件哈希，关联 AT-069。

已验证：窗口/frame/URL 模拟校验、hash 路由、旧窗口失效、无上下文默认拒绝、快照复制与不可变输出、节点撤销、连接/凭据/能力修订变化、renderer context 与秘密拒绝、固定错误码。准备结果始终标记 specificationOnly，不产生运行或批准。

生产注册表当前为空。尚未实现可信连接 Repository、真实节点探测、SecretBroker、SQLite 事务、持久运行、审计、RC 转换或提交。模拟 sender 不能代替真实 Electron 安全证据。既有高权限 renderer 配置仍需迁移，因此不宣称权限隔离或发布门禁完成。

规范检查入口：npm run verify:storage-specs。检查 UTF-8、定义唯一性、显式编号引用闭合、需求到验收关联、本地链接和围栏。该工具不检查远程链接、锚点或语义。新增 AT-069 后必须重新执行检查。

本轮复测：52 项纯规格合同、37 项准备服务合同通过。9 份规范的 186 个定义、784 次显式编号引用和 15 个本地链接检查通过。npm run build:app 的 renderer、main 和 preload 均构建成功。构建仍提示既有 CJS API 弃用及 PDF 依赖 eval 风险，本切片未修改对应依赖。package-lock.json 的原有修改保持不变。

下一步先完成 WP-03 的工作进程/原生 SQLite 兼容验证、schema migration 与运行意图事务。随后在 WP-04 建立可信连接/节点快照和凭据边界，再编译真实 rclone payload。上述合同未通过前，不启用准备快照，也不切换旧执行器。

## 10. 平台可靠性审计增量

用户补充后增加 [减法审计与替代合同](08-reliability-and-simplification.md)，新增 REQ-050 至 REQ-052、ADR-21、DS-11、WP-19 和 AT-070 至 AT-075。原有 S3 与后续协议范围不变。第 9 节的下一批顺序需同时遵守 WP-19 风险路径先收敛的规则。

实现：scripts/audit-platform-reliability.mjs。说明见 [风险复现说明](../../../scripts/audit-platform-reliability.README.md)。[平台审计报告](validation/2026-11-08-platform-audit.json) 保存 9 项既有模式复现、源码/脚本哈希、版本及范围。结果是 knownIssuesConfirmed，不是 passed，未关闭任何整改门禁。

已复现：发现失败转空列表、中文 net use 状态漏盘、原生成功仍依赖外部命令、包装器吞错、26 根同步扫描、无归属清盘请求、同名 rclone 被认领、非 Windows 未确认 PID 终止请求，以及 RC 200 非 JSON 被视为无错误。所有副作用使用替身，未真实清盘、杀进程、删缓存或读取生产凭据。

只读本机样本：仓库 v1.74.1 的 rc/list 返回 98 个方法，Windows GetLogicalDrives 返回非零位图。前者不等于根发现 API，后者不证明断开映射、热插拔或跨平台完整性。rcloneView 公开文档只用于职责与工作流参考，未取得其盘符算法源码。

生产平台和挂载代码本轮不改。不能在没有归属与待上传保护回归的情况下，直接删除整条旧链或换一种猜测。下一切片优先建立只读平台快照及两个页面共用合同，同时先关闭无归属副作用；SQLite 核心验证继续，但新增平台逻辑不再复制旧回退。

本轮验证：10 份规范、198 个定义、916 次显式编号引用、23 个本地链接通过结构检查。原有 52 项规格合同和 37 项准备服务合同复测通过。新增风险复现脚本确认 9 类既有模式，未把它们计入通过数量。本轮未修改应用运行代码，未重复执行 GUI 或打包验收。package-lock.json 原有修改保持不变。

## 11. 可靠性优先与 Flutter 核实补充

2026-11-10 核实 rcloneView 官方 Garuda Linux 文章，确认 Flutter/Dart 框架。Flutter 官方平台通道与 FFI 文档可证明原生接入方式，不能证明 rcloneView 的盘符算法、缓存保护或进程身份实现。来源及区别已补入 08-reliability-and-simplification.md。

新增 REQ-057、ADR-22 与 AT-085：无成熟可靠方案时收敛自动化或支持范围，不增加猜测回退；人工入口不能绕过安全条件，核心范围变化须明确批准。WP-19 增加验证期限、退出条件和各入口一致性要求。保留其他会话内保存、源 Tab 与布局规范，不回退现有 0.9 文档。

本轮只更新规范和依据，不变更应用框架，不安装新依赖，也未实际停用生产功能。AT-085 尚未执行，旧 9 类风险仍未关闭；不得将本次原则确认计为整改通过。

## 12. 持久临时任务、同步策略与台账设计增量

新增 11-durable-transfers-and-sync-policies.md、REQ-058 至 REQ-063、ADR-23、DS-13、WP-20 和 AT-086 至 AT-098。临时任务共用现有运行模型，持久接受后才显示入队；与不恢复未保存草稿的规则兼容。

静态复核确认已有 SQLite 队列与 UI 历史，不是从零新增持久化。当前 preload 启动消费、cwd 回退和 renderer 全量历史回填不满足目标恢复合同；本轮未改这些生产路径。

2026-11-10 核实 RcloneView 创建任务、Job Monitor 和执行历史资料，借鉴参数分组和活跃/历史分视图。核对固定 v1.74.1 sync/check/move/docs：logger 比较报告存在重复、未覆盖场景和预计动作边界，不能当最终成功台账。来源在新增文档中保留。

规格分开比较与校验，台账分 off/failures/full。标准校验、异常台账和强校验范围等默认值仍为拟议；容量/保留期及具体参数映射待验证。必需审计和恢复记录不能关闭。强要求缺少证据时不得静默降级。

本轮仅交付设计、关联需求、工作包和验收。未接入 IPC、执行器或数据库迁移，未运行真实上传/下载、重启恢复、同步或台账导出。新增验收状态均为 notRun，不降低旧安全门槛。文档结构验证结果见 [本批评审记录](validation/2026-11-10-durable-transfer-design-review.md)。

## 13. 持久 copy 仓库首个实现切片

2026-11-10，推进 WP-03 与 WP-20-A 的数据底座。新增无秘密 DTO、DurableCopyStore、独立工作线程入口和可复现检查工具；没有修改主窗口、preload、旧传输消费者或原型。

已实现独立初始 schema 1、外来/未来库拒绝、显式本机路径、WAL/FULL、规格摘要、可信批准记录绑定、原子接受、单阶段请求号、审计、按 actor 范围查询及 keyset 分页。错误只返回固定代码，数据库故障后停止处理，不回退 cwd 或内存。

执行 npm run verify:durable-copy-store：严格 TypeScript 与 33 项隔离检查通过。环境为 Windows、Electron 30.5.1、Node 20.16.0、ABI 123、SQLite 3.53.1。实际运行 worker_threads 与原生 SQLite，覆盖触发器故障回滚、并发去重、工作线程强杀、提交后无正常响应、整 Electron 子进程终止及重开记录。

报告见 [隔离仓库证据](validation/2026-11-10-durable-copy-store.json)。工具边界见 [检查说明](../../../scripts/verify-durable-copy-store.README.md)。批准来源为合成夹具；recordApproval 只是内部落库，不实现用户批准、预演完整性或真实授权。

尚未交付：可信连接/节点仓库与 SecretBroker、真实预演批准、清单定稿、业务 IPC、唯一执行领取、rclone 提交、终态、引擎核对、UI 查询、旧库迁移及工作线程打包。当前只支持 queued/notSubmitted，不能显示为已交付重启续传。没有声称断电持久性或其他平台兼容。

AT-086、AT-087、AT-096、AT-098 仅取得部分底座证据，完整运行验收仍为 notRun。下一切片先完成批准/可信引用与工作线程受控接线，再开放接受和只读运行查询；不让 renderer 传入 context 或 actorId 充当授权。

本批回归：原有 52 项 copy 规格合同、37 项准备服务合同通过；规范检查为 13 份文档、237 个定义、1291 次引用和 45 个本地链接。Git 已跟踪差异检查通过。package-lock.json 原有哈希保持不变，未安装依赖。未执行 GUI、全应用构建、打包、真实迁移及十万条性能验收。

## 14. 前端完整 Demo 优先

用户最新决定替代上一节的下一切片顺序。先完成浏览器中的完整前端 Demo，再在 Electron 中接入业务。
本批新增任务、预设、预演、传输详情、文件确认、全屏配置、节点、挂载、审计及异常状态流程。
本批保留 v0.4 独立导航和所有既有会话、缓存、竞态及键盘断言。
浏览器回归为 23 组工作区与 10 组产品流程。相关领域合同 113 项通过。当前 4350 服务 smoke 通过。
本批没有把模拟状态作为真实执行、权限或恢复证据。生产验收状态不因 Demo 通过而改变。
页面映射和后续门禁见 [前端合同](14-frontend-demo-contract.md)。截图与报告见 [本批证据](validation/2026-11-11-frontend-demo.md)。

## 15. 前端分阶段补齐

用户同意先处理旧前端与设计稿的剩余缺口，再接线 Electron。
阶段 A 修复路径、范围根、默认位置与全部 Bucket 浏览。
阶段 B 补齐连接标志、系统设置与插件路径。阶段 C 补齐上传入口、反选、Tab 菜单与缓存排序。
阶段 D 的最终检查、截图和证据边界见 [补齐记录](validation/2026-11-11-frontend-completion.md)。
本批继续使用内存模拟，不改变真实功能验收状态。

## 16. Electron 可观测性设计增量

用户要求将旧版 Node 网络与已捕获错误不可见问题、debug 预留、传输指标及后端 quota 纳入重构设计。
新增 [跨进程诊断、指标与配额合同](15-observability-metrics-and-quota.md)，并同步需求、模块、系统设计、计划、CDP 边界和验收。
首个 Electron 可观测性切片已在 S3 preload 浏览路径增加脱敏请求生命周期日志，并扩展 S3 browse mock 合同。13 项 SDK stub 合同通过，其中包含成功/失败关联及路径不泄漏检查。该结果不复现用户的具体控制台故障，也不代表真实 Electron 窗口日志采样通过。
结构化诊断查询 IPC、诊断 UI、传输 metrics、quota 查询和真实 Electron 请求检查仍未实现。AT-105 至 AT-111 均待完整验收。后端不支持 quota 不等于此类查询已通过。

## 17. 主进程只读浏览边界

主进程已新增受限浏览 IPC、独立 S3 客户端及只读会话服务。旧 renderer 仍经 preload 使用旧连接，不能把旧 localStorage 明文/解密连接直接发布成可信主进程快照。新主进程服务默认无连接并拒绝打开会话。
`pnpm run verify:main-browse` 使用 fake SDK 测试 13 项：空仓库、脱敏摘要、独立客户端、窗口归属、范围、游标、分页、诊断、故障脱敏、晚到响应和适配器响应边界。该验证不代表真实 Electron 窗口、凭据仓库或 S3 服务已通过。
证据与限制见 [主进程浏览记录](validation/2026-11-11-main-browse-slice.md)。

## 18. 主进程新配置加密仓库

2026-11-12 新增独立配置仓库、严格 safeStorage 包装、原子文件替换、受限保存 IPC 与启动发布。
15 项仓库合同通过。Windows Electron 30.5.1 的真实 safeStorage 写入与另一进程正常启动回读通过，使用隔离 profile 和虚构凭据。
测试发现立即 app.exit 无法完成该 profile 的必要退出处理；正常清理路径已改用 app.quit。该验证不覆盖强制退出、更新安装与断电。
旧配置不自动导入。新版设置 UI 仍未调用保存接口。真实 S3、跨平台、完整诊断页、传输指标和 quota 不在本批证据范围内。
入口：`pnpm run verify:connection-repository` 与 `pnpm run verify:connection-repository-electron`。详细结果见 [本批记录](validation/2026-11-12-connection-repository.md)。

## 19. S3 高级配置与独立凭据设计

已核对仓库内 rclone v1.74.1，形成 78 个 S3 字段及 51 个 provider 示例的目录基准。
`npm run verify:s3-config-catalog` 已通过字段覆盖、类型、默认值、分组和敏感保存分类检查。
新增 [高级配置与凭据管理合同](16-s3-configuration-and-credentials.md)，同步 REQ-069 至 REQ-071、DS-16、WP-23 和 AT-112 至 AT-120。
本批只交付 WP-23-A 和 AT-112 的目录证据。独立凭据服务、原子轮换、schema v2、表单和适配器映射尚未实现。
运行中的 schema v1 仓库及保存接口未变更。真实供应商、远程身份和传输没有新增验收结论。
详细范围见 [目录核对记录](validation/2026-11-12-s3-configuration-catalog.md)。

## 20. 独立凭据仓库与主进程 IPC 切片

静态 AK/SK 凭据已从主进程连接记录中独立出来，持久文件升级至 schema v2。
连接按固定修订引用实体，轮换只更新显式选择的连接；失败不发布部分状态。
新增受限的凭据列表、新建、改名、轮换和删除 IPC，并保留旧连接保存接口。
旧 v1 文件首次读取时先备份再重加密迁移；不读取旧 localStorage。
20 项仓库合同及 Windows Electron safeStorage 跨进程和迁移夹具通过。
连接公共模型仍是 schema v1。真实运行引用、远程节点租约、高级字段、配置中心 UI 和供应商验证均未完成。
证据与删除能力限制见 [凭据仓库 v2 验证](validation/2026-11-12-credential-repository-v2.md)。

## 21. 配置中心 S3 高级配置与凭据管理 Demo

保留四个配置中心顶级分类和原连接编辑布局。连接管理内增加凭据二级入口。
供应商选择列出固定版本 51 个示例；切换模板不会覆盖已填端点和区域。
高级配置按 10 组折叠，展示 78 项固定版本字段。可搜索；秘密、节点和未验证认证字段不可编辑。
凭据页演示引用选择、创建元数据、改名、被引用禁止删除和选定连接轮换修订。
没有输入真实秘密，没有接入 Electron 凭据仓库。高级覆盖仅在 Demo 会话内存在，不进入 SDK、rclone 或主进程。
`npm run test:demo` 通过旧流程及新 S3/凭据交互浏览器回归，`node scripts/verify-s3-catalog.mjs` 对照固定规范。
真实字段映射、认证、持久保存、原子轮换、运行引用和远程节点仍待 WP-23-C 与 WP-23-D2 验证。
证据见 [配置中心 Demo 记录](validation/2026-11-12-s3-config-ui-demo.md)。

## 22. 本地可验收预览与表单校验

本地开发入口为 `http://127.0.0.1:14350/`，已确认返回 200 并在 Orca 浏览器加载。
配置中心增加高级字段中文说明、可读默认值、单位校验、错误分组展开与焦点定位。
普通连接保存不自动升级未参与轮换的凭据修订；关闭、零值、自动和恢复默认分别验证。
新增浏览器回归和 [本地验收清单](../../../tools/ui-lab/ACCEPTANCE.md)。
实现仍为前端 Demo，不扩大真实供应商、SDK、rclone 或 Electron 凭据服务的支持范围。
详情见 [本地预览记录](validation/2026-11-12-local-ui-acceptance.md)。

## 23. 真实执行器纵切与 MinIO 复制

RcdService、SpecCompiler、CopyRunner 与运行状态机切片已交付。持久库升级至 schema v2，支持原子领取、进度、终态与中断转 unknown。
在 `testmos` 上完成真实复制：本地目录经 rcd `sync/copy` 上传至 `vod-mcptest01` 独立前缀，进度轮询、终态、远端列举、回读与清理通过。
真实环境确认：必须显式区域 `cn-changsha-test`；目录复制方法是 `sync/copy`；服务端不返回可用校验值，需下载比对。
应用 IPC、预演 dry-run、取消、逐文件结果和 UI 接线仍未交付。
详情见 [执行器纵切验证](validation/2026-11-28-runner-real-s3.md)。

## 24. 预演、取消与执行服务组合

新增 CopyService，组合预演、执行与取消。预演按 dry-run 加真实枚举生成逐文件清单，500 项上限并显式标记不完整。
取消进入 `cancelling` 后由 Runner 调用 `job/stop`，终态为 `cancelled`。已写入对象保留，不提供回滚。
`npm run verify:preview-cancel` 6 项通过：真实清单、截断、失败关闭、取消终态、服务组合。
应用 IPC、UI 接线、并发与限速参数、逐文件结果尚未交付。

## 25. 运行 IPC 与 Electron 端到端

新增运行 IPC、主窗口守卫处理器、持久库客户端与 preload `window.workbenchRuns`。
主进程惰性装配 rcd、仓库与执行服务，退出时停止运行并关闭进程与数据库。
`start` 只接受预览标识与请求号，规格由主进程重建并核对摘要，renderer 不能注入参数。
真实 Electron 加 MinIO 完成预演、批准、执行、终态、统计与持久查询，随后清理远端夹具。
修复瞬间完成任务统计为 0 的缺陷：终态前按 job 与全局两级采样。
renderer UI 接线、受控本地根发现、并发限速参数与逐文件结果仍未交付。
详情见 [运行 IPC 验证](validation/2026-11-29-run-ipc.md)。

## 26. 受控本地根发现

新增本地根注册表、IPC 与系统目录选择。复制上下改用已登记根，不再使用 userData 占位。
不扫描盘符，不解析人类文本；相对路径、UNC、文件、缺失与不可访问目标一律拒绝。
父子重叠拒绝，写失败不发布，快照带代次，重新校验区分只读与消失。
10 项合同通过；真实 Electron 验证未登记目录被 SCOPE_DENIED，登记后完整复制通过。
旧页面迁移、挂载归属保护与远程根发现仍未交付。
详情见 [受控本地根验证](validation/2026-12-01-local-roots.md)。

## 27. Electron 新工作台迁移与端到端接线（WP-24）

2026-12-10 完成 `tools/ui-lab/src` 向 `src/` 的直接迁移与主进程真实接线，默认 `/` 路由切换为 `WorkbenchApp.vue` 并保留 `/legacy` 回退入口与 `App.vue` 壳层保护。
主进程与 Preload 补齐受控本地目录只读枚举（`LOCAL_ROOT_IPC.listEntries`）、安全连接删除（`CONNECTION_IPC.remove`）及 `RunBridge.preview` 脱敏清单返回。
本轮通过真实 Electron + Playwright UI 回归与真实 MinIO 闭环定位并修复了 `SettingsDialog.vue` 异步标签回弹竞态、主进程 `ensureRcloneBinary()` 缺参与未打包 `resourcesDir` 解析缺陷。
`vue-tsc`、`build:app`、规范检查、主进程/前端 9 项合同测试与 Electron 跨进程 UI 端到端验证（AT-121 至 AT-125）全部通过；UI 中途取消操作与双面板并发错序专项压测仍待补充。
详情见 [WP-24 接线验证](validation/2026-12-10-wp24-electron-ui-wiring.md)。

## 28. S3 安全写操作、多选复制与只读预览交付（WP-25）

2026-12-11 完成 `DS-18`（REQ-076 至 REQ-079 / WP-25）全量实施与验证：
1. 复制链路扩展单文件 `operations/copyfile` 与同目录 1..1000 项 `items`（字面量通配符转义 `IncludeRule`），延续一次消费预演批准并拒绝 `local <-> local`、跨目录及超限提交。
2. 新增主进程 `S3ObjectOperationService` 与 `window.workbenchS3Ops`（`createDirectory`、两阶段 `previewDelete` + `executeDelete`（`Quiet: false`）、`signReadUrl`）及本地根只读预览 `LOCAL_ROOT_IPC.resolvePreviewFile`；`S3ReadOnlyClient` 隐藏 `__XLDIR__` 标记并接入 `PreviewApp.vue`（`canSaveText: false`）。
3. 联调中定位并修复了 `DurableCopyStore` 缺少 `'cancelling'` 审计动作约束（升级至 schema v3）、`TransferDrawer.vue` 确认弹窗外点击关闭、`CopyRunner` 提交态取消竞态、MinIO `DeleteObjects` 缺 `Content-Md5` / `__XLDIR__` 列表隐藏缺陷，以及 `allAuthorizedBuckets` 复制预演 `SCOPE_DENIED` 阻断，所有修复均已沉淀回归测试。
4. `vue-tsc`、`build:app`、10 项主进程合同与 `scripts/verify-electron-workbench-ui.mjs`（21 项检查覆盖 AT-121 至 AT-130 与真实 MinIO 闭环）全部通过。
详情见 [WP-25 验证记录](validation/2026-12-11-wp25-s3-writes-multicopy-preview.md)。

## 29. 快捷传输、同步策略、任务复用与 S3 高级配置交付（WP-26）

2026-12-14 完成 `DS-19`（REQ-080 至 REQ-083 / WP-26）全量实施与验证：
1. 快捷传输与会话临时授权（AT-131）：新增内存级 `SessionLocalGrant` 与 `LOCAL_ROOT_IPC.pickUpload`/`pickDownloadDir`/`authorizePaths`、`extractDropPaths`，支持从 `StorageView.vue` 与 `FileContentView.vue` 发起文件/目录上传（含拖拽）及一键下载；严格限定只读/只写范围与单文件范围不扩权，不写入 `workbench-local-roots.json` 并在退出后清空。
2. 移动/同步模式与传输控制参数（AT-132、AT-133）：`CopyExecutionSpec` 升级支持 `copy`/`move`/`sync` 与 `transfers`（1..16）、`bwlimitKbps`（64..1048576 或不限速）、`conflictPolicy`（`overwrite`/`skipExisting`/`updateNewer`）；`SpecCompiler` 映射为对应 rclone RC 方法与 `_config`；`copy-preview.ts` 标识 `add`/`update`/`skip`/`delete` 动作统计；主进程 `run-handler.ts` 与前端双重阻断空源 `sync`（`SYNC_EMPTY_SOURCE_BLOCKED`）。
3. 持久化任务定义与策略预设（AT-134）：`DurableCopyStore` 升级至 `SCHEMA_VERSION = 4`（含 v3->v4 迁移、`task_definitions`、`policy_presets` 及 `JobRun` `origin: 'savedDefinition'` 归属），通过 `window.workbenchTasks` 提供 CRUD 与按实时连接凭据生成一次性预演运行，拒绝保存明文凭据或会话临时路径（`SESSION_GRANT_NOT_PERSISTABLE`）。
4. S3 供应商目录模板与白名单高级参数（AT-135）：接入 rclone v1.74.1 的 51 个供应商目录与非破坏性差异提示，`ConnectionRepository`、`SpecCompiler`、`S3ReadOnlyClient` 与 `S3ObjectOperationService` 支持并校验白名单高级字段，显式锁定高风险未验证配置，延续独立凭据创建/改名/选择性轮换与引用保护删除。
5. 联调中定位并修复了单文件隔离编译兼容性、`CopyStoreClient` 任务/预设单参数透传错位、MinIO `DeleteObjects` 偶发漏回执时基于 `HeadObject` 的安全二次核销逻辑，以及 `AT-126d`/`AT-129` 端到端时序稳定性问题；全量回归含 `vue-tsc`、`build:app`、13 项主进程/前端/目录合同与 `scripts/verify-electron-workbench-ui.mjs`（25 项检查覆盖 AT-121 至 AT-135 与真实 MinIO 闭环）全部通过。
详情见 [WP-26 验证记录](validation/2026-12-14-wp26-quick-transfer-tasks-s3-advanced.md)。

## 30. 默认配置锁定、受控解锁、历史恢复与 WSL 隔离大规模验证交付（WP-27）

2026-12-16 已依据 `DS-20`（`REQ-084` 至 `REQ-088` / `WP-27` / `AT-136` 至 `AT-142`）完成 WP-27-A、WP-27-B 与 WP-27-C 全量实施与端到端验收，并同步更新 `00`、`01`、`04`、`05`、`16`、`18`、`20`：
1. WP-27-A/B：完成 `configLocked`（默认 `true`，仅锁配置与删除/恢复/凭据重绑）与 `dataReadOnly` 权限模型分离、`workbench-connections.json` schema v3 同文件原子 20 条历史/墓碑、历史引用凭据确认删除与 SQLite 运行台账核验、`displayName` 主进程挑战解锁与保存自动重锁，以及设置页“迁移与修复”旧版 `item.id` 命名白名单原子回填；已通过 `[Bot: CV-小冰]` 阻塞项复验与放行。
2. WP-27-C：定位并修复 `rclone rcd` `_config.BwLimit` 未实时限速的缺陷（改为 `RcdService` 引用计数 `core/bwlimit` 动态下发）；基于 WSL 隔离双节点 MinIO（固定 SHA-256 digest）完成 1,020+ 文件 `local<->s3`、`s3<->s3` 同端多桶/跨实例、冲突策略、真实限速、取消恢复、容器重启、授权过期及符号链接负例全部验收，实测 10,050 对象列表（51 页，P95 20.5ms）与 1,061 条 `JobRun`（22 页，P95 0.9ms）分页性能并接入 `RunDiagnosticReport` 最小脱敏诊断；全量 11 项回归测试 + 25 项 Electron 实机 UI 检查全部通过且 Docker 容器/网络零残留。
详情见 [WP-27 验证记录](validation/2026-12-15-wp27-lock-history-bulk.md)。

## 31. 目录浏览体验迁移与连接只读连通性测试交付（WP-28）

2026-12-16 已依据 `DS-21`（`REQ-089` 至 `REQ-092` / `WP-28` / `AT-143` 至 `AT-146`）完成 WP-28 全量实施与端到端验收：
1. WP-28-A：在 `ConnectionRepository`、`connection-handler.ts` 与 `s3-read-only-client.ts` 新增受主窗口守卫保护的只读连通性测试（`testConnection`，仅执行 `ListBuckets`/`ListObjectsV2 MaxKeys=1`）及修订校验的 `legacyLockReview` 确认清除入口（`clearReviewFlag`，保留锁定与密文），并接入 `SettingsDialog.vue`。
2. WP-28-B/C：新增 `directory-display-format.ts`、`directory-chain-fold.ts` 与 `DirectoryNameLabel.vue`，在 `NavigationTree.vue` 与 `FileContentView.vue` 实现局部聚类中间省略/差异高亮、非阻塞多级空目录后台折叠（不篡改底层 `objectName` 且支持直达与写/切换失效）以及目录行内轻量 `>` 透视与安全三角级联浮层；全量单测、TS 检查、`build:app` 与隔离 WSL MinIO + Electron UI 实机套件（8 项批量 + 26 项 UI，覆盖 AT-121 至 AT-146）全部通过。
详情见 [WP-28 验证记录](validation/2026-12-16-wp28-directory-ux-connection-probe.md)。

## 32. 平台退役收敛、跨进程可观测性与 G3 发布门禁闭环（WP-19 / WP-13 / WP-22 / WP-18）

2026-12-17 已完成 `04-development-plan.md` 中 G3（S3 基础发布门禁）剩余全部工作包实施与验证：
1. **WP-19-B/C/D 与 WP-13 平台减法退役**：移除 `net use` 文本回退、同步 `A-Z` 根目录扫描、盘符 `[]` 成功伪装、`removeWindowsDriveMapping`/`cleanupGhostDrive`、VFS 内部磁盘缓存手工清理、`--rc-no-auth`、`deleteVfsDiskCache` / `preMountCleanup`（统一拒绝为 `RETIRED_UNSAFE_OPERATION`）、`secret-crypto` / Pinia 序列化明文回退、`transfer.ts` `cwd` 数据库兜底及 `mpv` 隐藏 `winget`/`brew` 安装；挂载切至环境注入 + 回环 `--rc-user`/`--rc-pass` 鉴权，并按 `08-reliability-and-simplification.md` §8 将审计脚本转为正向退役合同（`verify:platform-retirement`、`audit:platform-reliability` 5 项全过）。
2. **WP-22-A/B/C/D 跨进程诊断、指标与配额**：新增 `DiagnosticsService`、`MetricsService` 口径（基于单调时钟速率、回退清基线、15s `stale`）与 `QuotaService` 60 秒共享缓存合同；在 S3 SDK 只读/写操作、Browse IPC、Run/CopyService、Connection 探针及 Preload/Renderer 异常出口全面接入脱敏采样；在 `SettingsDialog.vue`（「系统设置」内按需订阅面板 + 「连接管理」Quota 卡片，无永久一级导航）及 `TransferDrawer.vue` 完成 UI 闭环；`verify:diagnostics` 6 项合同通过。
3. **WP-18 构建打包与全量门禁回归**：通过 `verify:release-version`（`v1.0.18`）、Win x64 zip/Manifest 本地打包（`after-pack-prune.js` 与 `generate-latest-yml.js`）、`vue-tsc`（0 errors）、`build:app`、全部 17 套核心/主进程/Electron 合同脚本与 `node scripts/verify-bulk-migration-minio.mjs --with-ui`（8 项 WSL 双节点 MinIO 批量回归 + 27 项实机 Electron UI 全检，零 SKIP 且 Docker 容器/网络零残留）。
详情见 [WP-19/WP-18 退役记录](validation/2026-12-17-wp19-platform-retirement.md) 与 [WP-22 诊断指标记录](validation/2026-12-17-wp22-diagnostics-metrics-quota.md)。

## 33. 目录透视锚点修复、WP-13 受控挂载与传输续传/故障闭环（2026-12-21）

2026-12-21 完成三项能力收口与故障专项验证：
1. **目录合并行 `>` 透视悬停错位修复（WP-28 / AT-143 / AT-144）**：修复 [FileContentView.vue](../../../src/workbench/components/FileContentView.vue) 在折叠链 `/a/b/c` 上悬停右侧 `>` 仍请求 `a/` 而非目标末端 `a/b/c/` 的缺陷，并补充 E2E 回归断言。
2. **WP-13 受控挂载集成（AT-030、AT-031、AT-036）**：落地主进程 `MountService`、`MOUNT_IPC`、`window.workbenchMounts` 与 `SettingsDialog.vue`「挂载」管理及 `WorkbenchApp.vue` 侧栏快捷入口，支持环境凭据注入、只读强制、盘符与范围守卫、脏缓存卸载拦截及 S3 写后异步定向 VFS 刷新，并修复前缀限定连接留空挂载前缀未自动回填的缺陷。
3. **传输耐久性与 R1/R2/R3 续传故障门禁（AT-057 至 AT-060）**：`DurableCopyStore` 升级至 `SCHEMA_VERSION = 5` 新增 `parent_run_id` 关联，修复 v4→v5 迁移版本白名单遗漏，接入 `RUN_IPC.previewResume`、`SpecCompiler` 原子 `.partial` 与重试配置以及 `TransferDrawer.vue` R1 续传入口，并通过 `npm run verify:transfer-resume`（5 checks passed）、`npm run verify:mount-service`（4 checks passed）、全部 19 套独立合同脚本与 `node scripts/verify-bulk-migration-minio.mjs --with-ui`（8 项批量 + 29 项 Electron UI 全检，零 SKIP 且 Docker 零残留）。
详情见 [WP-13 与续传验证记录](validation/2026-12-21-wp13-mount-and-transfer-resume.md)。

## 34. Windows 挂载修复、文件夹拖拽上传、存储桶自动列举与连接分组主题交付（WP-29）

2026-12-22 已依据 [22-mount-drop-bucket-groups.md](22-mount-drop-bucket-groups.md)（`DS-22` / `REQ-093` 至 `REQ-096` / `AT-147` 至 `AT-150`）完成 WP-29-A 至 WP-29-D 全部实施、缺陷闭环与端到端验收：
1. **Windows 挂载修复与错误摘要**：定位本机运行日志 `CRITICAL: --config: Failed to set "\\\\.\\nul" as config path` 并替换 [mount-service.ts](../../../electron/main/storage-workbench/mount-service.ts) 中的 `os.devNull` 为运行时空占位文件 `empty.conf`，实现早退立即中断轮询及脱敏 `ERROR`/`CRITICAL` 摘要回显。
2. **文件夹批量拖拽上传**：重构 `LocalRootRegistry.authorizeSessionPaths` 支持单/多文件夹及盘符根目录直属子项并保留最外层目录名，`copy-preview.ts` 对 `items` 逐目录受限列举避免扫描整盘，[FileContentView.vue](../../../src/workbench/components/FileContentView.vue) 增加容器、目录行与虚拟桶行拖拽高亮及精确定位投放。
3. **存储桶自动列举与模糊 ComboBox**：新增 `CONNECTION_IPC.listBuckets` 与共享组件 [BucketComboInput.vue](../../../src/workbench/components/BucketComboInput.vue) 统一接入 [SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 与 `CopyWorkbenchView.vue`，修复 `createS3ReadOnlyClient` 参数类型错位。
4. **侧栏连接分组与 8 色主题区分**：schema v3 扩展独立持久化的 `groups[]` 与 8 套浅/深主题色，[WorkbenchApp.vue](../../../src/workbench/components/WorkbenchApp.vue) 支持右键添加到/新建分组、分组换色及连接拖拽换组（锁定连接可直接整理并记录 `'edit'` 历史）；全量通过 `vue-tsc`、`build:app`、全部 19 套独立合同脚本与隔离 WSL MinIO + Electron UI 回归（8 项批量 + 31 项 UI 零 SKIP，Docker 零残留）。
详情见 [WP-29 验证记录](validation/2026-12-22-wp29-mount-drop-bucket-groups.md)。

## 35. 协议能力门控、S3 右键精细化动作与 UI P0 收口交付（WP-30）

2026-12-24 已依据 [23-s3-context-actions-capabilities.md](23-s3-context-actions-capabilities.md)（`DS-23` / `REQ-097` 至 `REQ-100` / `AT-151` 至 `AT-154`）完成 WP-30-A 至 WP-30-C 实施、UI 对照评审 P0 修复与端到端验收：
1. **主进程 S3Ops 扩展与协议能力门控**：[S3ObjectOperationService](../../../electron/main/storage-workbench/s3-object-ops.ts) 新增 `headObject`、`renameObject`（先 `HeadObject` 防覆盖再 `CopyObject` + `DeleteObjects(Quiet:false)` 并联动定向 VFS 刷新）及可调有效期（`60..604800s`）/下载处置头的 `signReadUrl`；新增 [endpoint-capabilities.ts](../../../src/workbench/endpoint-capabilities.ts) 严格按 `provider === 's3'` 门控分享、ObjectKey 复制、元数据详情、重命名与桶挂载快捷入口。
2. **文件右键矩阵、弹窗与轻量 Toast**：[FileContentView.vue](../../../src/workbench/components/FileContentView.vue)、[WorkbenchModals.vue](../../../src/workbench/components/WorkbenchModals.vue)、[workbench-app.ts](../../../src/workbench/workbench-app.ts) 与 [SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 补齐预签名分享弹窗、对象元数据详情弹窗、重命名弹窗、单/多选 `ObjectKey` / `Bucket/Key` / `s3://` 复制子菜单、虚拟桶挂载预填快捷入口与 2.5 秒非阻断 `.bv-toast`；同步关闭 `UI 小多` Ardot 对照评审提出的设置页/抽屉顶部 `32px` 露底、5-Tab 溢出、双栏列溢出、`.wb-status.ok` 缺失、`BucketComboInput` 抢焦与 Secret 逐字探测等全部 P0 问题。
3. **全量验证通过**：`vue-tsc`（0 errors）、`build:app`、全部 19 套独立合同脚本（含 `verify:s3-ops` 12 项）及隔离 WSL 双节点 MinIO + Live Electron UI 回归（8 项批量 + 35 项 UI，含 `AT-151` 至 `AT-154` 零 SKIP 且 WSL Docker 零残留）全数通过；详见 [WP-30 验证记录](validation/2026-12-24-wp30-s3-context-actions.md)。

## 36. 文件列表后缀列、格式图标与工作台 UI P1/P2 收口（2026-12-26）

2026-12-26 完成文件格式识别、列表扩展名列及对照 Ardot 设计稿评审剩余 P1/P2 交互与视觉优化：
1. **后缀列与格式分类图标**：新增 [file-format.ts](../../../src/common/file-format.ts)，在 [FileContentView.vue](../../../src/workbench/components/FileContentView.vue) 单栏与双栏表格统一新增可排序「后缀」列（胶囊展示扩展名并保持目录/存储桶优先排序）与 13 类语义着色图标；同步补充 [verify-directory-ux.mjs](../../../scripts/verify-directory-ux.mjs) 单测（5 checks）及 [verify-electron-workbench-ui.mjs](../../../scripts/verify-electron-workbench-ui.mjs) UI 断言。
2. **P1/P2 视觉与交互降噪**：还原连接与表头字重、填充型 `.bv-folder-icon`；在 [StorageView.vue](../../../src/workbench/components/StorageView.vue) 落地深路径面包屑折叠与占位提示精简；在 [WorkbenchApp.vue](../../../src/workbench/components/WorkbenchApp.vue) 双栏底栏补充选中项计数；将 [SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 连接编辑区拆分为「连接配置与参数 / 配置修改历史」双子页签；优化 `TransferDrawer.vue` 方向标题、实时进度及折叠诊断明细；在文件列表补充骨架加载、空目录快捷操作、同前缀目录差异高亮及行级键盘导航；详见 [UI 打磨与后缀列验证记录](validation/2026-12-26-wp31-ui-polish-file-extensions.md)。

## 37. 阿里云 OSS 分享链接与 Windows 卸载断连残留修复（2026-12-28）

2026-12-28 完成两项现网缺陷根因定位、修复与回归测试沉淀：
1. **阿里云 OSS 预签名分享报错（`0017-00000902`）**：修复 [s3-object-ops.ts](../../../electron/main/storage-workbench/s3-object-ops.ts) 与 [workbench-app.ts](../../../src/workbench/workbench-app.ts) 对外部分享链接及阿里云 OSS（`s3Provider === 'Alibaba'` 或 `*.aliyuncs.com`）无条件附加 `ResponseContentType` 的问题；保留 `signReadUrl` 对 `responseContentType: 'omit'` 的支持并补充 [verify-s3-ops.mjs](../../../scripts/verify-s3-ops.mjs) 回归断言。
2. **Windows 卸载挂载盘仍显示断连**：定位并修复 [mount-service.ts](../../../electron/main/storage-workbench/mount-service.ts) 在 Windows 强制注入 `--network-mode` 以及 `core/quit` 后仅等 250ms 即调用 `kill('SIGTERM')`（Win32 `TerminateProcess`）强杀进程导致 WinFsp 留下断连网络盘符的缺陷；补充 [verify-mount-service.mjs](../../../scripts/verify-mount-service.mjs) 优雅退出与参数断言；详见 [OSS 分享与挂载卸载修复记录](validation/2026-12-28-oss-share-and-mount-unmount-fixes.md)。

## 38. 1.0 生产级交互减负、双栏协同、设置扁平化与 S3 对象编辑闭环交付（WP-32 至 WP-35）

2026-12-29 已依据 [24-v1-production-ux-redesign.md](24-v1-production-ux-redesign.md)（`DS-24` / `REQ-101` 至 `REQ-104` / `AT-155` 至 `AT-158`）完成 1.0 生产级交互改造全量实施、原型归档与实机验收：
1. **WP-32（轻重传输分流与去黑话清洗，AT-155）**：新增主进程受控 `defaultDownloadDir` 独立持久化与一键写入授权、[MiniTransferBar.vue](../../../src/workbench/components/MiniTransferBar.vue) `46px` 常驻迷你进度条、[QuickTransferPreflightDrawer.vue](../../../src/workbench/components/QuickTransferPreflightDrawer.vue) `440px` 右侧冲突预演抽屉与分裂下载按钮；无覆盖无删除的增量 `copy` 后台自动批准入队不跳离浏览页，并完成全界面内部工程黑话清洗。
2. **WP-33（双栏差异对比、跨栏拖拽、远端递归检索与路径书签，AT-156）**：新增 `36px` 双栏差异对比筛选条与独立 MIME `application/x-bv-entries` 跨栏拖拽投放、主进程 `BROWSE_IPC.search` / `cancelSearch` 有界递归检索（单批 `5000` 扫描上限与 `500` 匹配上限）以及持久化路径书签 `BookmarkStore`（含连接/本地根清理联动）。
3. **WP-34（四栏扁平配置中心与侧栏挂载/锁状态前置，AT-157）**：将 [SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 收敛为 `196px` 四项扁平纵向导航与 5 大云服务商快捷预设卡片，高级参数与历史默认折叠；新增 `MOUNT_IPC.openInExplorer`，在主窗侧栏前置已挂载盘符绿标并分离 `configLocked` 锁图标与 `dataReadOnly` 琥珀色只读胶囊。
4. **WP-35（S3 元数据编辑、预览窗文本回写、批量分享与传输过滤规则，AT-158）**：新增 `S3_OPS_IPC.updateObjectMetadata` 与 `putTextObject`（`<= 2 MiB` 且强制 `expectedETag` 并发冲突拦截 `ETAG_CONFLICT`），打通 [PreviewApp.vue](../../../src/preview/PreviewApp.vue) 文本编辑保存回写、多选 `1..100` 文件批量预签名分享及传输 `includePatterns` / `excludePatterns` 过滤预设；联调中同步修复了 `WorkbenchContextMenu` 内联 `:scope` 引用抖动误关菜单、`MiniTransferBar` 新预演期短暂残留旧完成态及远端检索返回列表残留过滤词问题；全量通过 `ste-lint.py`、`vue-tsc`、`build:app`、全部 18 套独立合同脚本与隔离 WSL 双节点 MinIO + Electron UI 回归（8 项批量 + 39 项 UI 零 SKIP，`runUuid=79b24025`，WSL Docker 零残留）；详见 [1.0 生产级交互升级验证记录](validation/2026-12-29-wp32-wp35-v1-production-ux-redesign.md)。

## 39. 统一传输中心、逐文件执行台账与可视化传输管道交付（WP-36 至 WP-38）

2026-12-30 已依据 [25-transfer-center-ledger-pipeline.md](25-transfer-center-ledger-pipeline.md)（`DS-25` / `REQ-105` 至 `REQ-108` / `AT-159` 至 `AT-162`）完成传输中心与可视化创建体验全量重构、原型归档与实机验收：
1. **WP-36（Schema v6 逐文件台账、历史人话摘要回填与安全记录清理，AT-159 / AT-160）**：`DurableCopyStore` 升级至 `SCHEMA_VERSION = 6` 新增 `run_ledger_items`（单次运行上限 `5000` 条、失败项优先保留、崩溃恢复未决项标为 `unconfirmed`），`listRuns` 联表 `execution_specs` 与 `task_definitions` 自动还原所有旧历史记录真实文件/目录名（1,061 条分页查询 P95 `1.2 ms`）；`CopyRunner` 通过 `core/transferred (group: job/<jobId>)` 实时对账逐文件成败并映射中文错误原因；`RUN_IPC` 新增 `listLedger`、防公式注入 `exportLedgerCsv`、外键安全的终态 `deleteRun` / `clearFinishedRuns`（严拒删除活跃与 `unknown` 运行）及 `openDestination`。
2. **WP-37（统一「传输中心」一级页面、主从台账视图与 `⋯` 技术抽屉，AT-161）**：移除半屏抽屉 `TransferDrawer.vue` 与旧表单页 `CopyWorkbenchView.vue`，将左栏导航收敛为「文件浏览」与「传输中心（活跃角标）」，新增 [TransferCenterView.vue](../../../src/workbench/components/TransferCenterView.vue)（顶栏 `运行与台账 | 新建传输 | 常用模板` 三段切换、左 `360px` 四要素任务队列 + 右详情与逐文件台账同屏分栏、一键「打开目标位置」与「继续未完成文件」），主界面实现零 UUID、零 JSON、零 `（快照）`、零内部错误码，排错参数全部收进 `⋯ -> 技术参数与诊断` 二级抽屉。
3. **WP-38（三栏可视化传输管道创建器与渐进式策略栏，AT-162）**：新增 [TransferPipelineCreator.vue](../../../src/workbench/components/TransferPipelineCreator.vue)，以「源端 · 传什么 ── 流向动作中枢 ──▶ 目标端 · 传到哪」三栏管道舞台取代原 18 项平铺表单并移除禁用「执行节点」框，内嵌目录/文件点选器、目标端行内新建文件夹、受限桶面包屑直填路径回退与「从当前文件浏览页一键带入」，收敛单行同名策略胶囊与默认折叠高级参数，支持无冲突增量 `copy` 一键直达台账页；全量通过 `ste-lint.py`、`vue-tsc`、`build:app`、全部 18 套独立合同/故障脚本与隔离 WSL 双节点 MinIO + Electron UI 回归（8 项批量 + 43 项 UI 零 SKIP，`runUuid=855caf8d`，WSL Docker 零残留）；详见 [统一传输中心与可视化管道验证记录](validation/2026-12-30-wp36-wp38-transfer-center-ledger-pipeline.md)。

## 40. 首屏分包与运行时性能优化及 macOS Apple Silicon 实机部署验收交付（WP-39 至 WP-41）

2026-12-30 已依据 [26-performance-and-macos-adaptation.md](26-performance-and-macos-adaptation.md)（`DS-26` / `REQ-109` 至 `REQ-112` / `AT-163` 至 `AT-166`）完成全链路性能优化、macOS 平台与打包兼容适配，并在远程 `macstudio`（Apple M2 Max, macOS `26.5.1`, `darwin-arm64`）与本地 Windows 11（`win32-x64`）双端完成构建部署与全量实机验收：
1. **WP-39（首屏分包瘦身、Preload 旧版队列惰性化与热路径优化，AT-163）**：主工作台 `/` 剥离全局 `ant-design-vue` 与 `lodash` 同步引入，通过异步路由壳 [LegacyRouteShell.vue](../../../src/views/LegacyRouteShell.vue) 隔离 `/legacy` 并对 `TransferCenterView`、`SettingsDialog`、`QuickTransferPreflightDrawer`、`WorkbenchModals` 与 `ImageGallery` 实施按需分包，`dist/index.html` 初始 JS 从 `2,556.67 KiB` 降至 `535.45 KiB`（`-79.1%`）、初始 CSS 缩减 `62.1%`、`preview.html` 初始 JS 缩减 `74.4%`；Preload 惰性化旧版 `S3Storage`/`Transfer`/`Fuse` 构造，渲染层挂载耗时（`preload-ready -> renderer-app-created`）提速 `5.2x`（Windows `129 ms -> 25 ms`，Apple M2 Max `14 ~ 16 ms`）；`DurableCopyStore` 增加预编译 SQLite 语句缓存，`LocalRootRegistry.listEntries` 先按 `fs.Dirent` 排序切片再按页 `stat`（1,000 项混合目录首页 `stat` 从 `501` 次降至 `1` 次，耗时提速 `7.2x`）。
2. **WP-40（macOS 窗口红绿灯、标准菜单、FUSE 探测与 `darwin-arm64` 打包适配，AT-164 / AT-165）**：在 `darwin` 启用 `hiddenInset` + `78px` 红绿灯安全左边距并禁止调用 `setTitleBarOverlay`（消除预览窗与切主题异常），补齐标准 macOS 应用/编辑/窗口菜单（`Cmd+C/V/X/A/Z/Q`），隔离 `winreg` 调用，新增 `detectHostFuseDriver()` 真实检测 `macFUSE` / `FUSE-T` 与 `MOUNT_IPC.pickDirectory` 目录型挂载点选择，并升级 `electron-builder.json5`、[after-pack-prune.js](../../../scripts/after-pack-prune.js) 与 [generate-latest-yml.js](../../../generate-latest-yml.js) 支持原生 `darwin-arm64` 打包。
3. **WP-41（`macstudio` 部署打包、实机 Aqua E2E 与 Windows 全量回归，AT-165 / AT-166）**：在 `macstudio`（`/Users/kb/bucketview-workspace`）完成依赖与 Electron 30 `arm64` 原生模块构建，打包产出 `release/BucketView_1.0.18_darwin_arm64.zip`（`90 MiB`）、`BucketView_1.0.18_darwin_x64.zip`（`95 MiB`）与 `release/mac-arm64/BucketView.app`（Aqua 实测 `383 ms` 冷启动出窗）；双端均全量通过 `vue-tsc`、`build:app`、19 套独立合同测试及双节点回路 MinIO + 43 项 Electron UI 端到端回归（`macstudio` `runUuid=342086ee`，Windows `runUuid=7fa70811`，零 SKIP、零进程或容器残留）；详见 [性能优化与 macOS 适配验证记录](validation/2026-12-30-wp39-wp41-performance-and-macos.md)。

## 41. 侧边栏与窗口平滑拖拽、全局细滚动条及顶栏控制区避让修复（2026-12-30）

2026-12-30 在 [WorkbenchApp.vue](../../../src/workbench/components/WorkbenchApp.vue)、[tokens.css](../../../src/workbench/tokens.css)、[workbench.css](../../../src/workbench/workbench.css)、[views.css](../../../src/workbench/views.css)、[setting.ts](../../../src/store/setting.ts)、[App.vue](../../../src/App.vue)、[PreviewApp.vue](../../../src/preview/PreviewApp.vue) 与 [electron/main/index.ts](../../../electron/main/index.ts) 完成侧边栏与窗口平滑拖拽、全局细滚动条、顶栏窗口控制按钮避让及窄屏搜索框修复：
1. **侧边栏本地响应式 `ref` + `requestAnimationFrame` 跟手调宽与 HMR 兼容**：在 `aside.connection-sidebar` 与 `main.workbench-main` 之间新增 `10px` 零布局偏移热区的无障碍分割条（`role="separator"`），拖拽期间以组件本地 `ref` 配合 `requestAnimationFrame` 帧合并更新 DOM 宽度并在松手时统一落盘至 `useSettingStore` / `localStorage`（同时补齐 Pinia `acceptHMRUpdate`）；支持 `< 96px` 吸附折叠并保留收起前宽度、双击重置 `176px` 与键盘调节。
2. **主窗口缩放边界、标题栏边缘热区与全屏浮层避让**：将 [electron/main/index.ts](../../../electron/main/index.ts) 主窗口初始尺寸升级为 `1240 × 800` 且最小尺寸放宽至 `840 × 540`；在 [App.vue](../../../src/App.vue) 非 macOS 自定义标题栏顶/左侧预留 `4~5px` `-webkit-app-region: no-drag` 缩放保护带与右侧 `146px` 控制区安全内边距；通过 `html:has(.app-custom-titlebar) { --bv-titlebar-offset: 32px }` 统一约束 `.workbench-settings`、`.bv-preflight-drawer`、`.workbench-drawer` 与弹窗遮罩顶部起点，彻底消除配置中心右上角「完成」按钮与 Windows `— □ ×` `titleBarOverlay`（及 macOS 红绿灯）的重叠。
3. **全局纤细胶囊滚动条（含 `Teleport / Portal` 浮层与独立预览窗）及窄屏搜索框防挤压**：在 [tokens.css](../../../src/workbench/tokens.css) 与 [PreviewApp.vue](../../../src/preview/PreviewApp.vue) 将无三角按钮悬浮胶囊滚动条升级为全局规则，完整覆盖挂载于 `<body>` 的悬停目录窥视浮层 `.bv-peek-list`（`5px` 超细滑块）、下拉菜单、弹窗及独立预览窗口；修复 `@media (max-width: 1180px)` 下 `.search-field.has-remote-toggle` 被压回 `160px` 导致输入框文字截断的问题。
4. **自动化回归与双端同步**：在 [verify-electron-workbench-ui.mjs](../../../scripts/verify-electron-workbench-ui.mjs) 补充拖拽拉宽、旧 Store 单例缺失方法兜底、侧栏与 `<body>` 窥视浮层细滚动条槽宽（`<= 8px` / `<= 6px`）、配置中心标题栏避让坐标（`y >= 32px`）、窄窗搜索输入框最小可读宽度（`>= 72px`）、重载持久化与双击恢复默认宽度断言，Windows 与远程 `macstudio`（`darwin-arm64`）同步通过构建与 Electron UI 验收。

## 42. 独立一级「磁盘挂载」工作区与单行紧凑状态胶囊收敛（2026-12-30）

2026-12-30 依据交互对齐结论完成挂载入口信息架构升级与状态列去工程化精简：
1. **升级左侧顶部一级导航「磁盘挂载」并移除配置中心重复入口**：新增按需懒加载的独立工作区 [MountCenterView.vue](../../../src/workbench/components/MountCenterView.vue)，在 [WorkbenchApp.vue](../../../src/workbench/components/WorkbenchApp.vue) 将「磁盘挂载」由侧栏底部移至顶部主导航（与「文件浏览 / 传输中心」并列，活跃挂载显示绿色计数角标），点击或从连接/存储桶右键菜单发起「配置本地磁盘挂载…」均直接切换主工作区而不弹出 `配置中心`；同步从 [SettingsDialog.vue](../../../src/workbench/components/SettingsDialog.vue) 移除重复的「磁盘挂载管理」页签，配置中心收敛为三栏纯粹偏好与环境设置。
2. **状态列单行紧凑展示与工程说明文案清洗**：在 [mount-service.ts](../../../electron/main/storage-workbench/mount-service.ts) 移除正常挂载态写入的 `"已挂载（受控独立生命周期）"` / `"已挂载（数据只读保护：--read-only）"` 冗余说明，在 [MountCenterView.vue](../../../src/workbench/components/MountCenterView.vue) 将挂载状态与读写权限合并为单行横向胶囊（`已挂载` + `可读写 / 只读`），仅在存在异常或连接变更告警时附带提示。
3. **回归验证与双端同步**：更新 [verify-electron-workbench-ui.mjs](../../../scripts/verify-electron-workbench-ui.mjs)（新增 `AT-123b` 一级挂载导航防跳配置中心断言及 `AT-030/AT-031`、`AT-153` 联动回归），Windows 与远程 `macstudio` 均全量通过 `verify:mount-service`（6 项）、`verify:storage-specs`、`vue-tsc`、`build:app` 与 17 项 Electron UI E2E。

## 43. macOS 零第三方驱动原生 `rclone nfsmount` 挂载适配与实机 `.dmg` 发行闭环（2026-12-30）

2026-12-30 针对 macOS 未安装 `macFUSE / FUSE-T` 时提示缺失驱动及 Apple Silicon 内核扩展限制问题，依据更新后的 [26-performance-and-macos-adaptation.md](26-performance-and-macos-adaptation.md)（`DS-26` `ste-lint.py` 0 违规）与 [05-acceptance.md](05-acceptance.md)（`AT-164`）完成 macOS 原生 `nfsmount` 零驱动挂载改造、实机读写验收与 `.dmg` 重打包：
1. **原生 `/sbin/mount_nfs` 检测与 `rclone nfsmount` 架构升级**：在 [winfsp-bin.ts](../../../electron/common/winfsp-bin.ts) 将 `darwin` 宿主挂载组件检测切换为系统内置 `/sbin/mount_nfs`（`label: '系统原生 NFS'`），[MountCenterView.vue](../../../src/workbench/components/MountCenterView.vue) 顶栏直接呈现绿色「系统原生挂载已就绪」胶囊，不再要求用户进入恢复模式降级安全性安装 `macFUSE` 或额外安装 `FUSE-T`；在 [mount-service.ts](../../../electron/main/storage-workbench/mount-service.ts)（及旧版兼容层 [fuse.ts](../../../electron/preload/storage/fuse.ts)）对 `darwin` 统一采用内置 `rclone v1.74.1 nfsmount` 子命令，并对可读写 `darwin` 挂载自动将 `vfsCacheMode: 'off'` 提升至 `'writes'`（UI 同步在可读写 POSIX 挂载下禁用 `off` 选项），防止 `nfsmount` 无缓存时静默退化为只读挂载。
2. **`~/BucketMounts/<名称>` 默认预填、非空目录防遮盖守卫与 `st_dev` 内核挂载点同步**：`MountEnvironmentSnapshot`（[mount-ipc.ts](../../../electron/common/storage-workbench/mount-ipc.ts)）新增 `defaultMountRoot`（`~/BucketMounts`），[MountCenterView.vue](../../../src/workbench/components/MountCenterView.vue) 根据挂载显示名或存储桶自动预填无冲突目录（保留手动编辑与「浏览…」选目录）；[mount-service.ts](../../../electron/main/storage-workbench/mount-service.ts) 与 [mount-handler.ts](../../../electron/main/storage-workbench/mount-handler.ts) 新增 `MOUNT_POINT_NOT_EMPTY` 白名单拦截（在启动 `rclone` 前拒绝非空目录及符号链接，严防遮盖本地已有文件），并通过父子目录 `st_dev`（`statSync(target).dev !== statSync(parent).dev`）精确判定 POSIX 内核挂载就绪与卸载脱离，消除预先 `mkdirSync` 导致的早退假阳性及重挂载竞态。
3. **双端回归、`macstudio` 无驱动实机读写与 `.dmg` / `mpv` 发行验证**：Windows 11 与 `macstudio`（Apple M2 Max, macOS `26.5.1`, 无 `macFUSE` / 无 `FUSE-T`，已部署原生 `/Applications/mpv.app` `v0.42.0`）全量通过 `verify:storage-specs`（28 文档 / 390 定义）、`verify:mount-service`（6 项）及 `macstudio` Aqua 实机回路 MinIO + Electron UI 端到端回归（**45 checks passed**，零 SKIP，验证非空目录拦截、原生 `nfsmount` 挂载写入同步回 MinIO S3 与卸载后 `ZERO_LINGERING_NFS_MOUNTS`）；同步产出通过 `codesign -vvv --deep --strict` 与 `hdiutil verify` 校验的 `BucketView_1.0.18_darwin_arm64.dmg` / `.zip` 并更新 `/Applications/BucketView.app`。

## 44. `v2.0.0` 全平台正式发版与 `DS-27` 方向 A 品牌图标 + 无闪屏启动重构（2026-12-31）

2026-12-31 完成 `BucketView v2.0.0` GitHub Release 全平台正式发布，并依据 [27-brand-icon-and-launch-ui.md](27-brand-icon-and-launch-ui.md)（`DS-27` / `REQ-113` / `REQ-114` / `WP-42` / `AT-167` / `AT-168`）完成品牌图标纯矢量焕新与无闪屏启动界面改造（随 `v2.0.1` 发布）：
1. **`v2.0.0` 全平台正式发版**：代码提交合入 `main`（`94fd5cc` / `c803588`），[release.yml](../../../.github/workflows/release.yml) 切至 `macos-15-intel` 交叉构建 `arm64 + x64` 双架构包后，Run `52891833989` 全部 4 个任务（Windows x64 / macOS arm64+x64 DMG+ZIP / Linux x64 / Publish GitHub Release）绿灯发布。
2. **方向 A（双层晴空存储舱）纯矢量图标与多平台派生**：替换原内嵌 `347×357` Base64 PNG 的伪矢量 SVG，新增纯矢量 [favicon.svg](../../../public/favicon.svg)（`3,088 B`，`1024×1024` viewBox）与 `16px` 专用光学微缩标 [logo-mark.svg](../../../public/logo-mark.svg)（`490 B`，`24×24` viewBox）；派生 `favicon.png`（`1024×1024`）、`tray-icon.png`（`64×64`）、7 帧多分辨率 `favicon.ico`（`16/24` 采用微缩标，`32..256` 采用主标）与原生 macOS `iconutil` 构建的 `favicon.icns`；清理冗余的 `favicon_b.*` / `favicon_w.*`。
3. **无闪屏同主题直出与暗色对比度缺陷修复**：删除 `electron/main/loading.ts` 与独立 `#141414` 黑底 `loadingWin`；[electron/main/index.ts](../../../electron/main/index.ts) 读取持久化 `app.themeMode` 预设主窗 `backgroundColor`（`#f1f3f6` / `#181d25`）并暴露 `'set-theme-mode'` 同步更新非 macOS `titleBarOverlay`（`darwin` 继续跳过）；[index.html](../../../index.html) 增加首帧内联主题底色脚本；[App.vue](../../../src/App.vue) 升级 `.titlebar-logo` 至 `16×16`、`160ms` 轻量淡入（兼容 `prefers-reduced-motion`），并顺带修复截图复核发现的 `--bv-bg` / `--bv-text-secondary` / `--bv-text-muted` / `--bv-surface-hover` 未定义变量导致的暗色「关于」弹窗与标题栏低对比度缺陷；补充 [verify-brand-launch.mjs](../../../scripts/verify-brand-launch.mjs) 与 UI 回归断言，冷启动 `main-window-shown` 中位耗时 **`459 ms`**（最快 `414 ms`，零 `splash-ready`）。
