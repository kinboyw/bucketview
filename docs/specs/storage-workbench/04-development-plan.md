# 开发计划与阶段门禁

版本：0.14。日期：2026-11-12。状态：Electron 接线分阶段推进；增加 S3 配置与独立凭据工作包，不提前启用未验证字段。

## 1. 实施规则

每个工作包必须交付实现、合同、相关测试、证据和文档变更。负责人角色可由同一人承担。排期前必须结合人员、远程环境和后端权限估算，不能将本文顺序当作工期承诺。

先在隔离浏览器入口交付可验证的前端闭环。界面评审后再接入 Electron。前端模拟不替代执行、数据与恢复合同。本地与远程 copy 的生产交付仍须满足同一基础阶段门禁。

前端合同见 [前端 Demo 交付合同](14-frontend-demo-contract.md)。前端评审后已开始 Electron 主进程浏览与新配置加密仓库接线。旧配置迁移和真实传输仍未交付。既有安全整改不回退，既有纯模型和服务检查继续保留。

当前只开发 S3 和上传下载所需 local 端点。WP-16 后置，不消耗当前迭代工作量，不作为 G3 发布依赖。保留其编号、需求和安全条件供后续扩展使用。

连接分享创建与导入后置。AT-043 不参与本轮发布门禁。旧配置和已导入分享连接的迁移仍适用 AT-041。WP-04 必须先固定连接、范围、默认位置和节点绑定合同，WP-05 再接入每侧显式位置，不在 UI 中继续扩展旧全局活动上下文。

WP-19 属于当前质量底座，不是多协议扩展。先关闭挂载中无归属的自动修复，再增加能力。WP-03 的数据验证可以继续，平台发现与挂载入口必须同时遵守 DS-11。不得以等待界面重画为由推迟高风险副作用整改。

## 2. 工作包

### WP-01 现状基线与评审合同

- 负责人：产品、架构、测试。依赖：无。
- 交付：签署保留/替换/退役清单，固定术语、数据夹具、平台范围、基准机器和性能预算。
- 实施：核对 BL-01 至 BL-24；补录旧下载行为、平台风险与迁移数据样本，不改写成已通过的新引擎保证。
- 验收：AT-047、AT-048、AT-049、AT-056。设计：DS-01、DS-10。
- 回退：只修改规范，无运行切换。

### WP-02 固定版本 rclone 合同验证

- 负责人：执行引擎开发、测试。依赖：WP-01。
- 交付：v1.74.1 本机与远程 RC 夹具，内联配置、异步作业、统计分组、取消和 per-call 隔离证据。
- 实施：验证逐项 dry run 和真实结果来源、实例变化、结果过期、复制路径强制能力及 payload 脱敏。无法取得完整逐项计划时记录降级范围。
- 验收：AT-006、AT-007、AT-009、AT-011 至 AT-015、AT-018、AT-055。
- 设计：DS-04、DS-05、DS-06。回退：关闭尚未验证的能力开关。

### WP-03 服务、IPC 与数据库骨架

- 负责人：桌面与数据开发。依赖：WP-01。
- 交付：主进程唯一所有者、有限 preload 合同、工作进程选择、SQLite schema migration 和 Repository。
- 实施：先实现规格、运行意图、终态及审计的事务边界；验证工作进程加载原生 SQLite 模块；提供快照与增量订阅。
- 当前切片：已实现无秘密 copy 规格、稳定摘要、主进程准备服务和有限 IPC。执行 npm run verify:copy-spec 与 npm run verify:copy-preparation 检查严格类型、纯函数和模拟 sender 合同。生产可信快照未接入，默认拒绝准备。此结果不代表数据库、真实窗口权限或运行唯一消费已完成。
- 持久化切片：新增独立 DurableCopyStore 与工作线程入口。已验证 Windows / Electron 30.5.1 原生 SQLite、原子接受、去重、分页和隔离进程终止后回读。recordApproval 仅为内部存储接口，生产批准服务未实现；没有注册运行 IPC、切换旧队列或交付打包。执行 npm run verify:durable-copy-store；不能把隔离仓库检查计为真实任务恢复通过。
- 验收：AT-017、AT-023、AT-037、AT-041、AT-053、AT-055、AT-065、AT-069。
- 设计：DS-01、DS-02、DS-07。回退：新库独立，旧队列仍由原所有者管理。

### WP-04 连接、凭据与节点身份

- 负责人：安全与桌面开发。依赖：WP-02、WP-03。
- 交付：StorageConnection、SecretBroker、ExecutionNode、连接修订和系统保护存储；S3 配置、范围、默认位置及节点绑定分离。
- 实施：先拒绝明文降级；保留仅会话选项；支持内联与已有 remote；建立 TLS/隧道及实例身份策略。
- 迁移：保留连接 id、桶 / 前缀范围与挂载位置。readonly 仅迁为配置锁定；已保存的分享连接不丢失，temporary 不进入持久配置。使用旧格式适配层，不把全局活动路径迁入连接。
- 当前切片：新配置加密仓库、受限保存接口及启动恢复已接主进程浏览。隔离合同与 Windows Electron safeStorage 正常退出回读通过。旧数据迁移、解锁/删除 UI、完整 SecretBroker 和跨平台恢复仍待实现，不能据此完成整个工作包。见 [仓库记录](validation/2026-11-12-connection-repository.md)。
- 验收：AT-007、AT-008、AT-009、AT-025、AT-026、AT-053。
- 设计：DS-02、DS-05、DS-10。回退：停用新连接写入，恢复备份配置，不导出明文。

### WP-05 显式位置与浏览适配

- 负责人：存储开发。依赖：WP-03、WP-04；本地根发现入口还依赖 WP-19-B 合同。
- 交付：BrowserService、S3BrowserAdapter、LocalBrowserAdapter 和能力路由。
- 实施：移出全局活动 S3 上下文；保留 SDK ContinuationToken、桶/前缀范围与已有专业读取；错误与空目录分开。
- 验收：AT-001、AT-002、AT-004、AT-029、AT-033、AT-034。
- 设计：DS-02、DS-03。回退：浏览入口开关切回旧视图，不触发写运行。

### WP-06 枚举、索引与有界列表

- 负责人：数据与前端性能开发。依赖：WP-05。
- 交付：游标查询、取消、临时磁盘索引、缓存上限和列表虚拟窗口组件。
- 实施：本地增量枚举；测量 RC 上游全量峰值；全局排序不阻塞 renderer；明确超限行为。
- 验收：AT-005、AT-022、AT-034、AT-035、AT-049、AT-050、AT-052。
- 设计：DS-03、DS-07。回退：保留有界传统分页，禁止恢复无限瀑布作为临时优化。

### WP-07 导航两栏与按需双面板闭环

- 负责人：交互与前端开发。依赖：WP-05、WP-06。
- 交付：保留独立 Connection 连接栏；仅在存储 Tab / 工具栏下的数据视图内部拆为左多层目录树 / 右当前目录直接子项，保留既有多 Tab、按需本地/S3 目标面板、选择、对比与方向确认。 双存储各自包含完整目录导航与内容，不使用共享树或导航切换 Tab。
- 实施：先建立 WorkspaceSession 和源 Tab 引用。每侧 StorageView 读取自己的 PaneSession。顶部 Tab 只切源。目标导航、路径、搜索和收起保持独立。树分支与内容列表使用不同请求代次。
- 切片：按 [详细系统设计](10-ui-system-design.md) 的 UI-01 至 UI-04 推进。UI-01 必须交付同连接多 Tab 的独立身份和状态。重启不恢复工作区。
- 验收：AT-003、AT-004、AT-005、AT-035、AT-046、AT-076、AT-079、AT-080、AT-082、AT-083。
- 设计：DS-02、DS-03、DS-12。回退：视图开关回退。位置和选择会话不作为执行事实。

### WP-08 本机 rclone 传输与下载保障

- 负责人：执行引擎与存储开发。依赖：WP-02、WP-03、WP-04。
- 交付：SpecCompiler、Runner、本地 copy、上传/下载同模型、完整性策略与最小运行持久化。
- 实施：按 DS-08 验证源变化、传后校验、Range 瞬断、临时文件和残留处理；建立 R1/R2/R3 能力表，不默认实现 SDK 下载兜底。
- 2026-11-28 切片：RcdService、SpecCompiler、CopyRunner、CopyService 与 schema v2 运行状态机已实现；真实 MinIO 上传复制、进度、终态、预演清单与取消通过。
- 2026-11-29 切片：运行 IPC、preload 桥与主进程装配已交付，真实 Electron 端到端通过。UI 接线、受控本地根发现、并发限速参数和逐文件结果未交付。
- 验收：AT-010、AT-016、AT-018、AT-028、AT-029、AT-057 至 AT-060。
- 设计：DS-04、DS-06、DS-08。回退：先停止新提交，排空新运行，再通过版本级回退处理；不跨引擎继承状态。

### WP-09 远程执行纵向闭环

- 负责人：节点与执行引擎开发。依赖：WP-04、WP-08。
- 交付：远程裸 RC copy、内联连接、已有 remote、实例核对和连接丢失流程。
- 实施：明确浏览与执行节点；验证远程任务内容不经桌面；响应丢失不自动重发；服务端复制与节点中转分别报告。
- 验收：AT-006 至 AT-012、AT-019、AT-021、AT-031、AT-054。
- 设计：DS-04、DS-05。回退：禁用新远程提交，保留已接受运行的核对入口。

### WP-10 预演与危险操作批准

- 负责人：任务平台与交互开发。依赖：WP-07、WP-08、WP-09。
- 交付：PreviewPlan、动作明细、摘要、完整性、失效与批准流程。
- 实施：预演与执行共用编译器；变更后重新预演；先开放 copy，再按完整计划与范围保护开放 sync/move/delete。
- 验收：AT-013 至 AT-016、AT-020、AT-034。
- 设计：DS-04、DS-06。回退：禁用危险操作，不绕过批准恢复旧新写入口。

### WP-11 任务管理器、预设、恢复与进度投影

- 负责人：任务平台与前端开发。A 批定义 / 预设依赖 WP-03、WP-04；B 批运行接线依赖 WP-06、WP-08、WP-09、WP-10。
- 交付：A 批任务列表、源目标编辑、传输参数、预设保存 / 套用；B 批运行、文件结果、失败重试、取消确认、分页历史和多窗口订阅。
- 实施：先建立 TransferPreset / JobDefinition 白名单与修订隔离；保存不执行，套用不复用批准，引用失效阻止运行。运行复用 SpecCompiler / PreviewPlan 门禁；服务持久化事实，重启先核对，固定活跃工作集。
- 参数门禁：现有规格仅支持目录或单文件 copy。多选、并发、带宽、重试、同名与过滤必须先扩展版本化规格。能力未接线时，定义显示不可运行。禁止忽略参数提交。
- 草稿门禁：从浏览创建时固定快照。后续源 Tab 变化不得改写草稿。未保存草稿只存窗口内存。UI-05 不开发草稿跨重启恢复。已保存定义和预设仍持久化。
- 临时任务增量：与 WP-20 共用服务；已接受的临时上传下载不是草稿。运行记录页签及 TransferDrawer 展示同一 runId。不得另建消费者。
- 验收：AT-017 至 AT-022、AT-037、AT-046、AT-050、AT-051、AT-054、AT-077、AT-078、AT-081、AT-082、AT-083、AT-084。
- 设计：DS-06、DS-07。回退：禁用提交但保留只读历史；不同时启动两个消费者。

### WP-12 审计查询、保留与脱敏

- 负责人：数据与安全开发。依赖：WP-03、WP-10、WP-11。
- 交付：服务审计、按运行时间线、过滤、导出、保留期和清理。
- 实施：旧 UI 审计标 legacy；节点结果缺口可见；测试播放器 URL、错误链和 RC payload 的秘密泄漏。
- 验收：AT-023、AT-024、AT-047、AT-053。
- 设计：DS-07、DS-10。回退：审计只读，禁止退回 UI 伪造成功事件。

### WP-13 挂载隔离与定向刷新

- 负责人：桌面与挂载开发。依赖：WP-04、WP-08、WP-11。
- 交付：复用独立 mount 生命周期、节点标签、变更事件、缓存安全与退出策略。
- 2026-12-21 交付：完成主进程 `MountService`（`workbench-mounts.json` v1、`RCLONE_CONFIG_BVMOUNT_*` 注入、`dataReadOnly => --read-only`、`scopePolicy` + `GetLogicalDrives` + WinFsp 检查、脏 VFS 上传拦截、PID/RC 归属核对、`needsAttention` 孤立状态及 S3 写操作/传输完成后的隔离 VFS 定向刷新）、Preload `window.workbenchMounts` 与 `SettingsDialog.vue`「挂载」管理界面（含 `verify:mount-service` 4 项合同与 Electron UI 实机检查）。
- 实施：传输重启不影响 mount；未上传缓存不得丢弃；逐平台验证驱动与卸载。
- 验收：AT-030、AT-031、AT-036、AT-045。
- 设计：DS-09、DS-11。回退：只保留已验证且无双重所有者的独立 mount 能力；未验证时停用入口，禁止恢复通用清盘、未知进程终止或内部缓存删除。

### WP-14 预览、文本与旧能力回归；连接分享后置

- 负责人：预览与桌面开发。依赖：WP-05、WP-08、WP-10。
- 交付：PreviewHandle、类型预览、独立窗口、文本冲突保护；已导入配置保护与仅会话生命周期回归。不交付连接分享创建或导入流程。
- 实施：保留 SDK 专业读取而非 SDK 批量下载器；限额、seek、URL 脱敏、主题、插件、设置与更新均回归。
- 验收：AT-026、AT-027、AT-029、AT-041、AT-044、AT-053。AT-043 后置，只在恢复连接分享开发时执行，不阻断本工作包及基础发布。
- 设计：DS-09、DS-10。回退：按入口回退预览，不绕过新操作服务保存文本。

### WP-15 托管节点可靠运行

- 负责人：节点服务与运维开发。依赖：WP-09、WP-11、WP-12；通过 G3 后发布。
- 交付：持久接受、requestId 去重、运行与审计查询、重启核对、部署升级与凭据策略。
- 实施：服务拥有运行事实；桌面关闭后可查询；服务崩溃后明确 unresolved 副作用，不承诺 exactly-once。
- 验收：AT-021、AT-023、AT-039、AT-053、AT-054。
- 设计：DS-05、DS-07、DS-10。回退：停用新提交并导出核对清单，保留服务与运行日志到未决项处理结束。

### WP-16 基于 rclone 的后续常用协议扩展

- 负责人：存储与交互开发。依赖：S3 G3 发布及 WP-06、WP-10、WP-11；当前不启动，不属于 G3 基础发布范围。
- 交付：按固定 rclone 版本优先评估 SMB/Samba、NFS、FTP、SFTP、WebDAV；每次仅开放获批子集的完整闭环。
- 实施：使用 07-protocol-roadmap.md 的能力和安全基准。POSIX 专业保真单独评审，不以原生后端名称代替真实验证。
- 实施：后续启用 NFS 前实现最小节点挂载保护，验证稳定资源绑定及卸载竞态；不以裸 RC stat 或一次 mountinfo 检查代替。此保护不提前进入当前 S3 迭代。
- 验收：AT-002、AT-032、AT-033、AT-034、AT-052、AT-058、AT-061、AT-062、AT-063、AT-064、AT-066、AT-067、AT-068。
- 设计：DS-02、DS-03、DS-08。回退：关闭新提供商入口，保留历史只读。

### WP-17 调度与顺序批处理

- 负责人：节点服务与任务平台开发。依赖：WP-15。
- 交付：单所有者调度、时区、重叠/错过策略、触发去重及默认失败即停的批处理。
- 实施：仅会话凭据不能开启无人值守；每个步骤关联运行；批准到期后阻止危险计划执行。
- 验收：AT-014、AT-038、AT-039、AT-040、AT-054。
- 设计：DS-06、DS-07。回退：关闭触发器，已接受运行继续核对，不自动反向操作。

### WP-18 性能、迁移与发布验证

- 负责人：测试、发布、各模块负责人。依赖：从 WP-01 开始持续执行；S3 基础发布依赖 WP-07 至 WP-14，不依赖 WP-16。
- 交付：1000/10000/100000 夹具、旧数据迁移器、故障注入、平台清单、备份恢复与发布证据包。
- 实施：测量 renderer、工作进程、rcd 与远程分别的开销；旧队列排空后切换；验证依赖 schema 的回退。
- 验收：AT-005、AT-041 至 AT-056、AT-057 至 AT-060；其中 AT-043 后置，不阻断当前发布。全量发布执行所有当期适用用例。
- 设计：DS-01 至 DS-11。回退：使用已验证备份与兼容应用版本；记录所有远程未决运行，不恢复已退役危险路径。

### WP-19 平台可靠性与兼容路径退役

- 负责人：平台、桌面、安全与测试。依赖：A 批审计只依赖 WP-01；B/C 替代复用 WP-03 的可信所有权与有限 IPC，实例/凭据边界复用 WP-04。风险路径收敛不等待完整任务中心。
- 交付：退役台账、故障夹具、唯一根发现服务、两个页面迁移、挂载归属保护、缓存与异常结果合同，以及实际删除记录。
- 当前切片：A 批已完成静态审计和 9 项既有模式模拟复现。生产平台/挂载实现未修改；不表示安全门禁通过。
- 2026-12-17 交付：WP-19-B/C/D 与 WP-13 收敛全部落地并替代旧复现脚本，`Audit` 脚本同步切换为正向退役合同（`verify:platform-retirement`、`audit:platform-reliability` 5 项全过）；WP-18 完成 `v1.0.18` 版本一致性校验及 Win x64 zip/Manifest 打包基线；WP-22-A/B/C/D 完成主进程诊断环形缓冲、单调速率计算、60 秒配额状态合同、Preload/Renderer 异常捕获及设置中心按需诊断面板与配额卡片接线（`verify:diagnostics` 6 项通过，27 项实机 Electron UI 检查零 SKIP 通过）。详见 [WP-19/WP-18 退役与打包记录](validation/2026-12-17-wp19-platform-retirement.md) 与 [WP-22 诊断与配额记录](validation/2026-12-17-wp22-diagnostics-metrics-quota.md)。
- 实施：B 批合并盘符与根发现、显式失败；C 批先关闭无归属清盘/终止，再建立实例与进程绑定；D 批删除内部 VFS 缓存操作及凭据/队列隐藏降级，复用既有工作包，不另建平行系统。
- 验收：AT-070、AT-071、AT-072、AT-073、AT-074、AT-075，及受影响 AT-025、AT-030、AT-031、AT-041、AT-044、AT-053。发布不得将已确认未授权副作用当作可接受兼容行为。
- 设计：DS-01、DS-03、DS-09、DS-10、DS-11。批次与逐项删除条件见 08-reliability-and-simplification.md。
- 收敛门禁：关联 REQ-057、AT-085。B/C/D 各批先登记成熟接口、验证期限和退出条件；未证明可靠时收敛便利功能，不增加回退层。同步核对 UI、IPC 和后台调用，核心范围调整须明确批准。
- 回退：冻结未验证入口、保留待上传内容和诊断；不恢复通用清盘、杀未知进程、A-Z 同步根扫描或明文保存。

### WP-20 持久临时任务与生产传输策略

- 负责人：任务平台、执行器、前端与测试。复用 WP-03/04 的数据库与授权、WP-08/09/10 的执行与批准、WP-11 的任务中心、WP-12 的审计；不建立第二套服务。
- A 批：一次性上传/下载/复制持久接受、提交去重、大清单、统一运行页与抽屉、启动核对和旧队列迁移；复用 WP-18 的迁移验证。属于 G2/G3，不等待 WP-15。
- A 批当前切片：已实现单目录/单文件 copy 仓库及私有工作线程协议，完成合成批准下的原子入队和持久查询。大清单、真实批准/授权、节点核对、运行 UI、队列切换及迁移仍未实现；没有生产接受入口。
- B 批：类型化复制/补齐/较新保护与巡检，版本化独立比较/校验及可选台账。固定参数映射、逐项证据、容量、保留期、读回成本和能力矩阵后开放；复用 WP-08 编译与 WP-12 审计存储。
- C 批：镜像、覆盖前归档和强校验后删源；复用 WP-10 危险门禁，验证身份、批准清单、空源保护、删除上限、漂移及重叠范围冲突。每个场景独立发布，不混入普通 copy。
- 远程边界：A 批只承诺客户端历史与安全核对；节点重启后的可靠接受/完整事件继续由 WP-15 交付，自动化由 WP-17 交付。
- 验收：A 批 AT-086、AT-087、AT-088、AT-089、AT-096、AT-097；B 批 AT-090、AT-092、AT-094、AT-095、AT-098；C 批 AT-091、AT-093，并回归 AT-057 至 AT-060、AT-083、AT-084。
- 设计：DS-04 至 DS-08、DS-10、DS-13；详细合同见 11-durable-transfers-and-sync-policies.md。
- 交付证据：事务故障注入、跨进程重启、真实 S3/远端结果、两入口同运行、十万项台账性能、秘密扫描及旧新数量核对。只有文档或模拟不能关闭相关验收。
- 回退：停用未验证场景，保留历史和核对；不退回内存队列、cwd 数据库、未知任务自动重发或旧 SDK 双消费者。

## 3. 依赖与发布节奏

```text
WP-01 → WP-02 / WP-03 → WP-04
WP-04 → WP-05 → WP-06 → WP-07
WP-01 → WP-19-A；WP-03/04 + WP-19-A → WP-19-B/C/D
WP-02/03/04 → WP-08 → WP-09
WP-07/08/09 → WP-10
WP-06/08/09 → WP-11 → WP-12
WP-04/08/11 → WP-13
WP-05/08/10 → WP-14
WP-03/04/08/09/10/11 + WP-18 迁移 → WP-20-A
WP-20-A + WP-08/12 → WP-20-B；WP-20-B + WP-10 危险门禁 → WP-20-C
WP-07…14 + WP-18 + WP-19 适用整改 + WP-20-A/B 已开放能力 → G3 S3 基础发布
G3 + WP-15 → 可靠迁移发布
G3 + WP-16 → 后续多存储扩展发布
WP-15 → WP-17 → 自动化发布
```

这表示开发依赖，不授权本次启动并行代理。工作包之间的接口批准后，团队可以安排独立开发。

## 4. 阶段门禁

| 门禁 | 必须具备的结果 | 不能通过的情况 | 退出产物 |
| --- | --- | --- | --- |
| G0 设计基线 | 确认 S3 与必要 local 端点、R3 必要场景、性能预算、平台和节点模式 | 仍混淆桌面/服务器路径、SDK 浏览/传输边界或裸 RC/托管保证 | 批准的 spec 版本、待办与负责人 |
| G1 数据与读取 | WP-01 至 WP-06 及 WP-19-B 合同、明确位置、凭据保护及枚举边界 | 仍共享活动连接、明文保存、全量 renderer 列表，或发现失败推断空闲 | 合同测试和读取基准 |
| G2 传输纵向闭环 | 本地与远程 copy、同源预演、临时任务持久接受、统一运行查询、基础审计和重启核对 | 接受前未落库、静默退回桌面、未知写操作重发、无条件宣称续传 | 演示录像、事务故障测试、路线与恢复证据 |
| G3 S3 基础发布 | WP-07 至 WP-14 适用能力、WP-18 及 WP-19 适用整改，通过真实 S3、完整回归与迁移；不依赖 WP-16 | 任一 S3 基础强制用例失败、新 SDK 双下载调度，或已确认无归属副作用仍可执行 | S3 基础版本、平台矩阵和回退包 |
| G4 可靠与扩展 | 按后续发布范围完成 WP-15、WP-16 或 WP-17，各自通过场景验收 | 将裸 RC 宣称持久可靠，或未验证的提供商/调度默认开启 | 分项发布证据与运维合同 |

sync/move/delete 只在其预演、结果和范围保护通过后开启。基础发布可先关闭未批准危险入口，但必须记录范围变更，不能将其标成已交付。

## 5. 需求追踪索引

| 需求或约束 | 主要工作包 | 设计 |
| --- | --- | --- |
| REQ-001、REQ-002、REQ-029、REQ-033、REQ-034 | WP-05、WP-06、WP-16 | DS-02、DS-03 |
| REQ-003、REQ-004、REQ-005、REQ-035、REQ-046 | WP-06、WP-07、WP-11 | DS-02、DS-03、DS-07 |
| REQ-006、REQ-007、REQ-008、REQ-009、REQ-049 | WP-02、WP-03、WP-04、WP-09、WP-16 | DS-02、DS-04、DS-05 |
| REQ-010、REQ-011、REQ-012、REQ-016、REQ-028 | WP-08、WP-09、WP-10 | DS-04、DS-08 |
| REQ-013、REQ-014、REQ-015 | WP-02、WP-10 | DS-04、DS-06 |
| REQ-017、REQ-018、REQ-019、REQ-020、REQ-021、REQ-022、REQ-037 | WP-08、WP-09、WP-11 | DS-06、DS-07 |
| REQ-023、REQ-024 | WP-03、WP-12 | DS-07、DS-10 |
| REQ-025、REQ-026、REQ-032 | WP-04、WP-16 | DS-02、DS-05、DS-10 |
| REQ-027、REQ-044 | WP-14 | DS-09、DS-10 |
| 后置 REQ-043 | WP-14 的后置连接分享范围，不阻断本轮发布 | DS-02、DS-10 |
| REQ-030、REQ-031、REQ-036 | WP-13 | DS-09 |
| REQ-038、REQ-039、REQ-040 | WP-15、WP-17 | DS-05、DS-07 |
| REQ-041、REQ-042、REQ-045、REQ-047、REQ-048 | WP-01、WP-18 | DS-10 |
| NFR-01、NFR-02、NFR-03、NFR-04 | WP-06、WP-11、WP-18 | DS-03、DS-07 |
| NFR-05、NFR-06、NFR-07、NFR-08 | WP-02、WP-04、WP-09、WP-12、WP-18 | DS-05、DS-07、DS-10 |
| REQ-050、REQ-051、REQ-052 | WP-19、WP-04、WP-05、WP-13 | DS-01、DS-03、DS-09、DS-10、DS-11 |
| REQ-053、REQ-054、REQ-055、REQ-056 | WP-07、WP-10、WP-11-A / B | DS-02、DS-03、DS-06、DS-07、DS-12。详见 09 产品设计与 10 系统合同。 |
| 可靠性原则：REQ-057 | WP-19 | DS-11；便利功能收敛不降低核心安全门槛。 |
| REQ-058、REQ-059、REQ-063 | WP-20-A、WP-03、WP-04、WP-11、WP-18 | DS-06、DS-07、DS-10、DS-13。 |
| REQ-060、REQ-061、REQ-062 | WP-20-B / C、WP-08、WP-10、WP-12 | DS-04、DS-07、DS-08、DS-13。 |

### WP-21 本机诊断与 MCP 扩展

本机诊断新增 WP-21-A 至 WP-21-D，关联 REQ-064、REQ-065 和 DS-14。工作包、依赖和状态见 [12-cdp-and-mcp-diagnostics.md](12-cdp-and-mcp-diagnostics.md)。先交付本机 CDP，再交付只读 MCP。写操作 MCP 必须等待业务批准、幂等与审计合同。CDP 不提前解除 UI-06 门禁。

### WP-22 跨进程诊断、指标与配额

关联 REQ-066、REQ-067、REQ-068、MOD-13、DS-15。验收 AT-105 至 AT-111。
详细顺序和预算见 [诊断与指标合同](15-observability-metrics-and-quota.md)。

- A 批依赖 WP-03、WP-04、WP-05。随主进程只读浏览交付关联标识、SDK 请求钩子、已捕获错误与最小诊断页。不能只有页面 Console 采样。
- B 批依赖 WP-02、WP-09、WP-11。随真实传输交付执行所有者的 metrics，验证并发隔离、节点归属、重试及服务端复制口径。
- C 批依赖 WP-04、WP-05。先交付 quota 能力合同和不可用状态。实际查询按后端与权限独立验证，不要求所有 S3 服务提供配额。
- D 批跨 A 至 C 执行。验证脱敏、限时 debug、订阅释放、预算、丢弃计数及故障隔离。
- A 至 D 批与对应 G3 桌面端范围内已交付并验证，见 [WP-22 验证记录](validation/2026-12-17-wp22-diagnostics-metrics-quota.md)；远端执行节点明细与提供商专用配额适配器随 WP-15/WP-16 独立启用并保留回退关闭开关。

### WP-23 S3 高级配置与独立凭据

关联 REQ-069、REQ-070、REQ-071、MOD-03、DS-16。验收 AT-112 至 AT-120。

- A：固定 rclone v1.74.1 字段目录、供应商模板、设计和可复现目录检查。本轮交付。
- B：依赖 WP-05。持久文件 schema v2、静态 AK/SK 凭据实体、受限 IPC、引用查询、原子轮换和 v1 文件迁移已形成切片。连接公共 schema v2、真实运行引用、远程凭据租约与完整 UI 仍待实施，不能宣称该批完成。
- C：依赖 B 与 WP-04。实现 SDK 认证和字段映射、rclone 有效配置编译及节点边界。未验证字段保持禁用。
- D1：前端 Demo 先复用配置中心，展示 51 个供应商、78 项折叠目录与凭据引用管理的模拟交互；仅保存会话内的示例覆盖，不接收真实秘密。本批已交付原型。
- D2：依赖 B、C 与 UI-06。接入真实配置、凭据服务与能力状态；保留连接草稿和既有布局。生产界面不得将 D1 的模拟轮换误接到真实接口。
- E：依赖 C、D。按供应商、身份和节点验证真实浏览及传输。发布支持矩阵，不用模板数量代表验证范围。
- 回退：停用新增字段与未验证认证模式。迁移后不得让旧写入器覆盖 v2。不得回退明文或自动换用另一身份。

### WP-24 Electron 新工作台迁移与端到端接线

关联 REQ-072、REQ-073、REQ-074、REQ-075、DS-17。验收 AT-121 至 AT-125。详细合同见 [17-electron-ui-wiring.md](17-electron-ui-wiring.md)。

- A：安装根目录 `reka-ui`、`@lucide/vue`、`@tanstack/vue-virtual` 依赖；补齐主进程/Preload 受控本地目录只读枚举、`ConnectionRepository.remove` 与 `RunBridge.preview` 脱敏清单返回（上限 500 项及 `truncated`），并新增对应主进程合同测试。
- B：将 `tools/ui-lab/src` 工作台组件与会话模型迁入 `src/`，保留 `App.vue` 标题栏/更新/退出确认、`PreviewApp.vue` 与可控旧版 `FileManage.vue` 回退入口；移除全部模拟数据与提示，接通 `workbenchConnections`、`workbenchCredentials`、`workbenchBrowse`、`workbenchLocalRoots` 及显式旧配置加密导入。
- C：接通单目录/单文件 `copy`（`local ↔ s3`、`s3 ↔ s3`）预演清单、一次消费批准、运行执行、取消与运行记录实时刷新；未支持操作（`sync`、多选、并发限速过滤参数、未接管写操作、远程节点、挂载、高级 S3 未映射字段）保持明确禁用；接通 `setting.ts` 系统偏好与 `window.native` 日志/插件接口。
- D：执行 `vue-tsc`、`build:app`、主进程合同测试、受控模拟浏览器/Electron 窗口回归，以及真实 Electron + MinIO 端到端闭环验证并更新验证文档。
- 回退：通过路由/开关切回旧 `FileManage.vue` 入口并停用新工作台提交入口；不启用双传输消费者，不回退明文凭据保存。

### WP-25 S3 安全写操作、多选复制与只读预览接线

关联 REQ-076、REQ-077、REQ-078、REQ-079、DS-18。验收 AT-126 至 AT-130。详细合同见 [18-s3-writes-multicopy-preview.md](18-s3-writes-multicopy-preview.md)。

- A（WP-24 剩余 UI 边界回归）：在隔离 Electron UI 套件补充长耗时传输中点击取消并核对 `cancelled` 终态、双存储面板并发切换目录与多源 Tab 竞态防串写，以及 `PreviewApp` / 退出确认对话框回归。
- B（单文件与目录内多选复制）：扩展 `CopySelection`（支持 `file` 与 1..1000 项同目录 `items`）、`SpecCompiler`、`CopyPreview`、`CopyRunner` 与 `CopyWorkbenchView` / `FileContentView`；延续预演清单一次消费批准及 `local ↔ local` 拒绝合同，新增合同与 MinIO 真实复制用例。
- C（S3 新建目录与两阶段安全删除）：新增主进程 `S3ObjectOperationService` 与 `window.workbenchS3Ops`（`createDirectory`、`previewDelete`、`executeDelete`、`signReadUrl`），受 `createMainFrameGuard`、`configLocked`、修订与 `scopePolicy` 约束；`S3ReadOnlyClient` 隐藏 `__XLDIR__` 占位对象；`previewDelete` 生成 15 分钟单次批准令牌与最多 500 条清单；`executeDelete` 以 `Quiet: false` 批量执行并检查 `Errors[]`，严禁将部分失败误报成功；接入 UI 新建文件夹弹窗与删除清单复核弹窗。
- D（只读独立预览接线与全量验收）：新增 `workbenchLocalRoots.resolvePreviewFile`（`realpath` 白名单校验），在 `FileContentView` 接通 `PreviewApp.vue` 只读打开（`canSaveText: false`）、主题同步与下载转填单文件复制流；运行 `vue-tsc`、`build:app`、合同测试及 Electron + MinIO UI 端到端全量验证，形成测试与维护文档。
- 回退：通过开关/禁用提交按钮停用 S3 写入与多选复制扩展路径，回退至单目录只读工作台或 `/legacy`；绝不以未核查 `Errors[]` 的删除路径或旧 `window.storage` 队列替代。

### WP-26 快捷传输、同步策略、任务复用与 S3 高级配置接入

关联 REQ-080、REQ-081、REQ-082、REQ-083、DS-19、DS-11、DS-16。验收 AT-131 至 AT-135。详细合同见 [19-quick-transfer-tasks-s3-advanced.md](19-quick-transfer-tasks-s3-advanced.md)。

- A（快捷传输与会话临时本地授权）：在 `LocalRootRegistry` 新增仅当前会话有效的 `SessionLocalGrant`（上传只读选定文件/目录，下载只写选定目录，重启清空），新增原生弹窗选择与拖拽转填 IPC；在 `StorageView` 与 `FileContentView` 接入“上传文件/文件夹”与“下载到目录”入口，仍经过统一预演与 `workbenchRuns` 执行。
- B（`move`/`sync` 安全门禁与传输参数）：将 `CopyExecutionSpec` 升级为 `TransferExecutionSpec`（`schemaVersion: 2`），校验 `transfers`（1..16）、`bwlimitKbps`、`conflictPolicy`；为 `sync`/`move` 增加待删除/覆写清单分类标识与空源 `sync` 强阻断；更新 `CopyWorkbenchView` 与预演弹窗展示删改风险提示。
- C（持久 `TaskDefinition` 与预设管理）：将 `DurableCopyStore` 升级至 schema v4，新增 `task_definitions` 与 `policy_presets` 持久化与 IPC（`window.workbenchTasks`）；禁止定义内存储秘密或会话临时根；在工作台接入任务定义保存、预设选择与“按最新连接配置发起预演执行”流程。
- D（S3 高级字段白名单与凭据轮换全接线）：在 `ConnectionRepository` 支持 `s3Provider` 与已验证高级字段（如 `chunkSize`、`uploadConcurrency`、`acl`、`storageClass`）持久化并编译至 SDK 与 rclone，高风险未验证字段保持锁定；在 `SettingsDialog` 接通模板非破坏性填充与独立凭据选定连接轮换、引用保护删除，并完成全量 Electron + MinIO 端到端回归与验收文档更新。
- 回退：通过能力开关回退隐藏 `move`/`sync` 选项与未就绪高级字段，保留 `copy` 一次性任务主路径与已持久化定义只读查看；不恢复旧 `window.storage` 传输队列。

### WP-27 默认配置锁定、受控解锁、历史恢复与大规模隔离验收

关联 REQ-084 至 REQ-088、DS-20、DS-16、DS-18、DS-19。验收 AT-136 至 AT-142。详细合同见 [20-config-lock-history-bulk-validation.md](20-config-lock-history-bulk-validation.md)。

- A（权限模型、Schema v3 历史与旧名回填核心）：分离 `configLocked`（默认 `true`）与 `dataReadOnly`，全主进程写入/预演/任务重跑统一改由 `dataReadOnly` + `scopePolicy` + `enabled` 裁决；升级 `ConnectionRepository` 至 schema v3（加密备份 + 每连接 20 条历史 + 20 条墓碑 + 历史/墓碑引用凭据确认删除）；修复 `scanLegacyCandidates` 优先级并实现主进程“迁移与修复”扫描/预览/白名单 CAS 原子提交。
- B（受控验证解锁与历史管理闭环）：在主进程接入绑定窗口/修订/用途/nonce 的意图确认挑战与 5 分钟保存自动重锁授权（拒绝裸 `setLocked(false)` 绕过）；在设置页接入解锁确认、历史差异查看与恢复（递增修订且重锁）、墓碑恢复/清理、数据只读高风险切换确认与命名回填预览提交 UI。
- C（WSL 隔离 MinIO 批量迁移与 10k/1k 性能诊断闭环）：在 WSL Docker 固定版本+digest 的独立 loopback MinIO 实例建立 1000+ 文件含分段大文件、Unicode、canary 与故障注入的独立 SHA-256 清单回归（含 `copy`/`move`/`sync` 与精确 UUID 清理）；验证 10000+ 目录清单与 1000+ `JobRun` 分页响应预算，补齐 WP-22 最小脱敏诊断导出。
- 回退：若受控解锁或名称回填存在回归，保留只读历史与主进程严格锁定写拒，通过禁用回填提交开关停用批量改名；不回退 `configLocked` 对对象写入的放行规则与 `dataReadOnly` 隔离边界，不恢复裸改 JSON。

### WP-28 目录浏览体验迁移与连接只读连通性测试

关联 REQ-089 至 REQ-092、DS-21、DS-02、DS-03、DS-12、DS-20。验收 AT-143 至 AT-146。详细合同见 [21-directory-ux-connection-probe.md](21-directory-ux-connection-probe.md)。

- A（主进程只读连通性与迁移复核收口）：在 `ConnectionRepository` 与 `connection-ipc.ts` 新增受主窗口守卫保护的 `testConnection`（仅只读 `ListBuckets` / `ListObjectsV2 MaxKeys=1`，返回耗时与脱敏状态且不传秘密）及 `clearReviewFlag`（按 `expectedRevision` 清除 `legacyLockReview` 并保留 `configLocked: true` 与 `dataReadOnly: true`，或随提权保存自动清除）；在 `SettingsDialog.vue` 接入测试结果提示与复核确认交互。
- B（局部聚类差异缩写与多级空目录异步折叠）：新增纯函数模块 `src/common/directory-display-format.ts`（局部聚类公共前缀 + 中间省略 + 差异段高亮），复用至 `NavigationTree.vue` 与透视浮层；在 `workbench-workspace.ts` 与 `FileContentView.vue` 实现不改写底层 `objectName`、绑定 `sessionId` / `generation`、写操作与导航失效的异步单链探测与双击直达。
- C（轻量目录透视浮层与全量验证）：在 `FileContentView.vue` 实现目录行内轻量 `>` 透视触发（禁用整行悬停误触）、几何安全三角与边界翻转级联菜单、分页边界提示及直达跳转；完成单元测试、真实 MinIO UI 端到端回归与 WP-28 维护验证文档。
- 回退：通过渲染层能力开关停用单链探测与 `>` 透视入口并退回普通文本渲染；停用连通性测试入口不影响原有只读浏览与传输提交。

### WP-29 Windows 挂载修复、文件夹拖拽上传、存储桶自动列表与连接分组主题化

关联 REQ-093 至 REQ-096、DS-22、DS-03、DS-09、DS-11、DS-16、DS-19、DS-20。验收 AT-147 至 AT-150。详细合同见 [22-mount-drop-bucket-groups.md](22-mount-drop-bucket-groups.md)。

- A（WP-29-A 挂载修复与真实错误回显）：将 `MountService` 的 `--config os.devNull` 替换为受控运行时目录内空占位文件并同步清理早退监测与日志脱敏回显（截取 `ERROR`/`CRITICAL`），补充 Windows 路径/早退单测及 `verify:mount-service` 回归。
- B（WP-29-B 文件夹批量拖拽与目标高亮定位）：修复 `LocalRootRegistry.authorizeSessionPaths` 支持盘符根目录直接子文件夹/多文件夹与混合项并保留外层文件夹名称（`items` 授权模式）；完善 `FileContentView.vue` 空目录/列表区/目录行/虚拟桶行 `dragenter`/`dragover`/`dragleave`/`drop` 目标解析与悬停高亮反馈。
- C（WP-29-C 受控 `ListBuckets` 模糊组合框）：在主进程新增 `CONNECTION_IPC.listBuckets`（复用已保存连接凭据或主框未保存表单临时探测，零明文回流渲染层）；抽出复用组件 `BucketComboInput.vue` 接入 `SettingsDialog.vue`（连接配置/挂载目标）与 `CopyWorkbenchView.vue`（源/目标 Bucket），支持自动列表、子串模糊筛选、异常保留手输与手动重试。
- D（WP-29-D 侧栏分组管理与主题色体系 + 全量回归）：将 `workbench-connections.json` schema v3 兼容扩展独立 `groups[]` 实体（空分组、`order` 与 8 套浅/深主题色）及 `CONNECTION_IPC.setGroup`/`upsertGroup`/`deleteGroup`（锁定连接可整理分组且写历史不动密文）；在 `WorkbenchApp.vue` 实现连接右键菜单“添加到分组 / 新建分组”、组色切换与 HTML5 拖拽换组，在 `workbench.css` 实现左色条/徽标主题区分；最终跑通 `vue-tsc`、`build:app`、全套合同脚本及 WSL MinIO + Electron UI 端到端回归并同步文档。
- 回退：通过配置或组件回退保持手动 Bucket 输入框及原有静态分组展示；若 `setGroup` 与连接修改并发冲突严格走 CAS 拒绝，绝不回退 `--config os.devNull` 或允许跳过 `SessionLocalGrant` 的未授权路径读取。

### WP-30 协议能力门控、S3 右键精细化动作与轻量反馈

关联 REQ-097 至 REQ-100、DS-23、DS-02、DS-09、DS-18、DS-19、DS-22。验收 AT-151 至 AT-154。详细合同见 [23-s3-context-actions-capabilities.md](23-s3-context-actions-capabilities.md)。

- A（WP-30-A 主进程 S3Ops 扩展：`signReadUrl`/`headObject`/`renameObject`）：扩展 [s3-ops-ipc.ts](../../../electron/common/storage-workbench/s3-ops-ipc.ts)、[s3-object-ops.ts](../../../electron/main/storage-workbench/s3-object-ops.ts)、[s3-ops-handler.ts](../../../electron/main/storage-workbench/s3-ops-handler.ts) 与 Preload/主进程接线：`signReadUrl` 支持 `expiresInSeconds`（60..604800）与 `disposition`（`inline`/`attachment`）；新增 `headObject` 返回脱敏元数据（ETag、Content-Type、StorageClass、LastModified、Metadata）；新增 `renameObject`（校验非空/无斜杠/防覆盖先查 `HeadObject`、`CopyObject` + `DeleteObjects(Quiet:false)`、受 `dataReadOnly`/`scopePolicy`/`expectedRevision` 约束并联动定向 VFS 刷新），补充 `verify:s3-ops` 单测与模拟验证。
- B（WP-30-B 协议能力描述符与复制/上传/挂载右键矩阵）：新增共享能力模块 `src/workbench/endpoint-capabilities.ts`，按 `endpointRef.kind` + `connection.provider` 严格判断 `supportsPresignedShare`、`supportsObjectKeyCopy`、`supportsObjectHeadMetadata`、`supportsObjectRename`、`supportsBucketMount` 与 `canWriteObjects`；在 `FileContentView.vue` 重构右键菜单，补齐多格式「复制」子菜单（完整 ObjectKey / Bucket+Key / `s3://` URI，支持单/多选）、目录行直传、以及虚拟桶行上传/复制名/预填挂载快捷入口。
- C（WP-30-C 分享、对象详情、重命名弹窗与轻量 Toast 胶囊）：在 `WorkbenchModals.vue` 与 `workbench-app.ts` 接入 S3 预签名分享弹窗（有效期+用途切换+生成复制）、对象元数据详情弹窗及安全重命名弹窗；分离 `showToast()` 非阻断 2.5s 自动消退胶囊，不再用顶部警告横幅展示复制成功，补齐 `vue-tsc`、`build:app`、全套合同脚本与 MinIO + Electron UI E2E 回归（AT-151 至 AT-154）并同步验证文档。
- 回退：通过能力描述符关闭单文件重命名或详情入口即可回退至现有只读预览、复制与安全删除；严禁绕过 `HeadObject` 存在性校验或放开 `dataReadOnly` 写拒绝。

### WP-32 轻传输直达与右侧预演抽屉、迷你传输条、默认下载目录与界面去黑话

关联 REQ-101、DS-24、DS-06、DS-19。验收 AT-155。详细合同见 [24-v1-production-ux-redesign.md](24-v1-production-ux-redesign.md)。

- A（Token 补齐与文案去工程黑话）：在 `tokens.css` 新增 `--bv-border-strong` 与 `--bv-shadow-drawer`；清理 `TransferDrawer.vue`、`CopyWorkbenchView.vue`、`StorageView.vue`、`SettingsDialog.vue`、`WorkbenchModals.vue` 与 `workbench-app.ts` 中的 `WP-*`、`R1/R2/R3`、`adHoc`、`SQLite`、`5Hz` 及裸错误码文本，保留 `ObjectKey`、`s3://`、`ETag`、`Content-Type`、`Cache-Control` 领域术语并保留自动化测试所需 `data-error-code`。
- B（默认下载目录与下载分裂按钮）：在主进程 `local-roots` 持久化经原生选择器授权的默认下载目录，校验真实路径可写；在工具栏与右键菜单落地「直接下载到默认目录」主操作与「另存到指定目录…」下拉/副操作。
- C（无冲突静默入队、右侧 `440px` 预演抽屉与 `46px` 迷你传输条）：保持 `RUN_IPC.preview -> start` 单次批准不变；快捷 `copy` 后台预演零覆盖/零删除且 `complete` 时自动启动并由底部 `MiniTransferBar.vue` 常驻展示进度与速率；存在覆盖风险、`move`/`sync` 或未完整枚举时在右侧滑出 `QuickTransferPreflightDrawer.vue` 就地确认，保留 `CopyWorkbenchView.vue` 供复杂任务编排。
- 回退：关闭自动批准开关即可使全部快捷传输统一滑出右侧 `440px` 确认抽屉；绝不跳过主进程 `preview` 或放宽 `SessionLocalGrant` 边界。

### WP-33 双栏目录差异对比、跨栏拖拽投放、有界远端检索与常用路径书签

关联 REQ-102、DS-24、DS-02、DS-03。验收 AT-156。详细合同见 [24-v1-production-ux-redesign.md](24-v1-production-ux-redesign.md)。

- A（双栏 `36px` 对比过滤条与差异高亮）：在双栏工作区顶部增设对比开关与 `全部 / 仅源端 / 内容有差异` 过滤胶囊，对已加载源/目标目录项按相对名称、大小与修改时间比对并渲染差异徽标，支持一键勾选差异项进入快捷传输。
- B（跨栏直接拖拽投放）：为 `FileContentView.vue` 文件/目录行启用 `draggable="true"` 与内部 MIME `application/x-bv-entries`（与 OS `Files` 及侧栏连接拖拽严格隔离），投放到对侧空白区或子目录行时自动带入源/目标路径进入 WP-32 快捷传输流。
- C（`当前列表 | 远端检索` 分段搜索与常用路径书签）：在主进程 `BROWSE_IPC` 新增受控有界递归扫描检索（单批最多扫描 `5000` 个对象、忽略大小写子串匹配、支持随时中断与游标续扫）；在主进程新增绑定 `connectionId`/`localRootId` 的书签持久化与端点清理联动，在地址栏增加 `☆/★` 收藏开关并在侧栏展示「常用路径书签」直达区。
- 回退：可独立隐藏远端检索切换器退回当前列表过滤，或隐藏对比条退回普通双栏并排；绝不放开无上限全桶递归扫描。

### WP-34 配置中心四导航扁平化、供应商快捷卡片与侧栏挂载/锁状态前置

关联 REQ-103、DS-24、DS-09、DS-16、DS-20、DS-22。验收 AT-157。详细合同见 [24-v1-production-ux-redesign.md](24-v1-production-ux-redesign.md)。

- A（`SettingsDialog` 四项扁平竖向导航重构）：将三层嵌套横 Tab 降维为左侧 `196px` 固定四项导航（`连接与凭据`、`磁盘挂载管理`、`下载与通用设置`、`运行环境与组件`）；在 `连接与凭据` 内提供二级「共享凭据库」与「旧版命名修复」入口，保留多连接凭据原子轮换、引用保护删除与白名单回填全部能力。
- B（5 大供应商模板卡与折叠减负）：连接编辑首屏提供 `阿里云 OSS`、`腾讯云 COS`、`Cloudflare R2`、`MinIO / 私有云`、`AWS S3` 快捷卡片与内联密钥录入，将 11 项已验证高级 S3 参数及最近 20 条配置修改历史/墓碑收进默认折叠面板。
- C（主窗侧栏挂载盘符徽标与锁/只读语义分离）：在左侧连接项直接展示活跃挂载绿色盘符徽标（如 `Z:`，支持一键在系统文件管理器打开或安全卸载），并用中性 `🔒` 锁图标（提示配置防误改、不影响文件读写）与琥珀色 `只读` 胶囊明确区分 `configLocked` 与 `dataReadOnly`。
- 回退：保持底层 `ConnectionRepository` v3 schema、挑战令牌与 `MountService` IPC 合同完全兼容，不改变任何持久存储格式。

### WP-35 S3 对象头编辑、文本预览 `If-Match` 保存回写、批量分享与过滤规则预设

关联 REQ-104、DS-24、DS-09、DS-18、DS-19、DS-23。验收 AT-158。详细合同见 [24-v1-production-ux-redesign.md](24-v1-production-ux-redesign.md)。

- A（主进程 `updateObjectMetadata` 与 `putTextObject`）：在 `S3ObjectOperationService` 与 `S3_OPS_IPC` 新增 `updateObjectMetadata`（`CopyObject` `MetadataDirective: 'REPLACE'` 更新 `Content-Type`、`Cache-Control` 与清洗后的 `x-amz-meta-*`）和 `putTextObject`（`<= 2 MiB` UTF-8 文本，校验 `expectedETag` 不一致时拒绝为 `ETAG_CONFLICT`，写后触发定向 VFS 刷新），统一受 `createMainFrameGuard`、`expectedRevision`、`!dataReadOnly` 与 `scopePolicy` 保护。
- B（对象属性编辑面板、独立预览窗保存回写与多选批量分享）：升级对象详情面板支持可写连接直接修改保存对象头；在 `workbench-app.ts` 与 `PreviewApp.vue` 对 `<= 2 MiB` 可写 S3 文本文件开放编辑与 `Ctrl+S` 保存回写；支持多选 S3 文件（`1..100` 项）批量生成预签名链接清单并一键复制。
- C（传输 `include/exclude` 过滤规则与全量门禁验收）：在 `TransferExecutionSpec`、`SpecCompiler`（编译为 rclone `_filter` `IncludeRule`/`ExcludeRule`）与传输界面接入常用过滤预设（排除 `.DS_Store`、`*.tmp`、`.git/**` 及自定义通配符）；执行 `vue-tsc`、`build:app`、全部合同脚本及隔离 WSL MinIO + Electron UI 端到端全量回归并更新验证文档。
- 回退：只读连接或超 `2 MiB` 文件自动锁定 `canSaveText: false` 与只读属性展示；一旦 `ETag` 缺失或不匹配一律拒绝静默覆盖。

### WP-36 运行摘要还原、SQLite Schema v6 逐文件执行台账与历史记录安全清理

关联 REQ-105、REQ-106、DS-25、DS-06、DS-07、DS-13。验收 AT-159、AT-160。详细合同见 [25-transfer-center-ledger-pipeline.md](25-transfer-center-ledger-pipeline.md)。

- A（`CopyRunSummary` 业务摘要补齐与历史记录清理）：在 `DurableCopyStore.listRuns` 关联 `execution_specs` 与 `task_definitions`，直接输出操作动词、单文件名/多选首项与总数/目录末段名、两端轻量端点描述及 `stats`，自动还原旧历史空白“传输任务”；新增 `deleteRun` 与 `clearFinishedRuns`（拒绝删除活跃与 `unknown` 运行，删除父运行前事务内解绑子运行 `parent_run_id`）。
- B（Schema v6 `run_ledger_items` 与 `core/transferred` 对账）：平滑迁移 SQLite 至 v6 新增 `run_ledger_items` 及 `ledger_total_count` / `ledger_truncated` 字段；接单时写入预演清单基线，运行轮询与终态结算时调用 `rclone` `core/transferred`（`group: job/<jobId>`）更新逐文件状态、已传字节与人话错误摘要（单次上限 `5000` 条且失败项优先保留，中断运行未决项保持 `unconfirmed`）。
- C（台账查询、CSV 安全导出与打开目标位置 IPC）：在 `RUN_IPC` 与 Preload 暴露 `listLedger`（按状态与关键字过滤）、`exportLedgerCsv`（CSV 公式注入防护与原生保存对话框）及 `openDestination`（受控本地路径调起系统文件管理器，S3 路径返回浏览定位目标），补充 `verify:durable-copy-store`、`verify:copy-runner` 与 `verify:run-ipc` 合同测试。
- 回退：台账写入异常不回滚已确认的运行终态，标记台账截断或降级提示；升级前旧运行无台账明细时诚实展示汇总统计，绝不伪造逐文件记录或未执行的哈希校验结论。

### WP-37 统一「传输中心」一级页面、主从台账视图与按需技术侧栏

关联 REQ-107、DS-25、DS-12、DS-24。验收 AT-161。详细合同见 [25-transfer-center-ledger-pipeline.md](25-transfer-center-ledger-pipeline.md)。

- A（左栏导航二合一与 `TransferDrawer` 退役）：移除 `TransferDrawer.vue` 及左下角「传输列表」入口，将左栏顶部导航收敛为「文件浏览」与「传输中心（活跃数角标）」；保留浏览页 `MiniTransferBar.vue`（点击「查看详情」直跳传输中心对应记录）与 `QuickTransferPreflightDrawer.vue`。
- B（顶栏三段切换与主从运行台账工作台）：新建 `TransferCenterView.vue`，顶栏提供 `运行与台账 | 新建传输 | 常用模板 (N)` 同页切换与 `+ 新建传输` 按钮；左侧 `360px` 队列仅展示格式徽标+人话标题、状态胶囊、`源 → 目标` 短路径与体积/速率，支持状态过滤、搜索、单条删除与「清理已完成记录」；右侧同屏展示路由卡片、4 项核心指标、「打开目标位置 / 继续未完成文件 / 再次传输」及逐文件执行台账表（筛选、搜索、导出 CSV）。
- C（零工程噪声主界面与 `⋯` 技术诊断侧栏）：彻底移除主视图中的 UUID、`conn:bucket/prefix` 拼串、`（快照）`、`断点续传来源 —` 与裸 JSON，统一收进右上角 `⋯ -> 技术参数与诊断` 按需滑出侧栏（含运行编号、规格快照与导出脱敏诊断报告）。
- 回退：所有运行操作继续复用主进程唯一 `RUN_IPC` 与 `TASK_IPC` 服务，不新建第二套前端内存传输队列。

### WP-38 双端点可视化传输管道创建器、内嵌目录点选与全量实机验收

关联 REQ-108、DS-25、DS-04、DS-19、DS-24。验收 AT-162。详细合同见 [25-transfer-center-ledger-pipeline.md](25-transfer-center-ledger-pipeline.md)。

- A（三列可视化管道舞台与内嵌目录/文件点选器）：重构任务创建视图为 `源端 · 传什么` ↔ `中央流向动作中枢（复制文件 / 移动并清理 / 镜像同步）` ↔ `目标端 · 传到哪`，移除禁用「执行节点」框；两端卡片内嵌受控目录/文件点选列表与目标新建文件夹，面包屑支持点击切换手输子路径以兼容无根列举权限的受限桶，顶部支持「从当前文件浏览页一键带入」。
- B（渐进式策略条与「立即开始传输」安全分流）：管道下方单行露出高频「遇到同名文件」（`跳过已存在 / 仅更新较新文件 / 覆盖同名文件`）单选胶囊与「存为常用模板」，将并发数、带宽限速、校验强度、排除规则与策略预设折叠在「高级参数」中；点击「立即开始传输」后台走 `preview -> start`：无覆盖无删除的纯增量 `copy` 直接入队并切至「运行与台账」，有覆盖冲突或 `move`/`sync` 先展开差异清单确认后再启动。
- C（全量合同与隔离 WSL MinIO + Electron UI 端到端回归）：更新 `verify-electron-workbench-ui.mjs`，覆盖历史标题还原、逐文件台账对账与 CSV 导出、记录清理保护、打开目标位置、可视化管道点选创建与无冲突直达/冲突确认分流（AT-159 至 AT-162），完成 `vue-tsc`、`build:app`、全套合同脚本与双节点 MinIO 实机验收并归档维护文档。
- 回退：内嵌列举遇权限受限时即时切回面包屑手动路径输入；绝不跳过主进程 `RUN_IPC.preview` 单次批准或放宽 `dataReadOnly` / `scopePolicy` 边界。

### WP-39 首屏分包瘦身、Preload 惰性初始化与 SQLite/本地列表热路径性能优化

关联 REQ-109、REQ-110、DS-26、DS-06、DS-12、DS-13。验收 AT-163。详细合同见 [26-performance-and-macos-adaptation.md](26-performance-and-macos-adaptation.md)。

- A（渲染层首屏分包与 `Antd` 按需隔离）：从 `src/main.ts` 移除全局 `app.use(Antd)`，将 `src/App.vue` 的关于、退出确认与更新提示改为原生 `--bv-*` Token 轻量样式；新增异步路由壳 `LegacyRouteShell.vue` 仅在进入 `/legacy` 时加载 `ant-design-vue` 与 `FileManage.vue`；在 `WorkbenchApp.vue` 与 `PreviewApp.vue` 对重型视图/弹窗实施 `defineAsyncComponent` 分包，使 `dist/index.html` 初始 JS 从 `2.56 MiB` 降至 `< 600 KiB`。
- B（Preload 旧版存储与队列惰性化）：将 `electron/preload/index.ts` 中的 `S3Storage`、`ReadOnlyBrowserSessions`、`Transfer` 与 `Fuse` 改为首次调用旧版接口时惰性创建，消除新版工作台 `/` 与预览窗启动时的同步 `@electron/remote` 调用及旧版队列 SQLite 初始化。
- C（SQLite 预编译语句缓存、本地目录分页按需 `stat` 与基准对账）：在 `DurableCopyStore` 增加 SQLite `Statement` 缓存并保留 `execution_specs` SHA-256 防篡改校验；在 `LocalRootRegistry.listEntries` 先按 `fs.Dirent` 排序并切片分页、仅对当前页普通文件执行 `stat`（保留符号链接 `realpath` 边界检查）；优化 `WorkbenchApp.vue` 分组/挂载映射计算，并以 `scripts/benchmark-workbench-perf.mjs` 量化前后收益。
- 回退：若某旧版子组件依赖全局 `Antd` 注册，仅在 `LegacyRouteShell.vue` 异步块内补齐注册，不回退主工作台 `/` 的零 `Antd` 首屏边界；SQLite 语句缓存不跳过摘要完整性校验。

### WP-40 macOS 窗口控制、菜单生命周期、FUSE 探测与 Apple Silicon 打包适配

关联 REQ-111、REQ-112、DS-26、DS-01、DS-09、DS-11。验收 AT-164、AT-165。详细合同见 [26-performance-and-macos-adaptation.md](26-performance-and-macos-adaptation.md)。

- A（macOS 窗口标题栏、红绿灯内边距、标准菜单与生命周期适配）：在 `darwin` 下为主窗与预览窗启用 `titleBarStyle: 'hiddenInset'` 与 `trafficLightPosition`，禁止在 `darwin` 调用 `setTitleBarOverlay`（修复预览窗与切主题崩溃隐患），为 `App.vue` 与 `PreviewApp.vue` 顶栏预留 `78px` 红绿灯安全左边距；补齐 macOS 标准应用与编辑菜单（恢复 `Cmd+C/V/X/A/Z/Q` 快捷键），将 `winreg` 严格限制在 `Platform.windows()` 分支内，并为自动化测试支持 `--use-mock-keychain`。
- B（macOS FUSE 探测与目录挂载点交互适配）：修复 `winfsp-bin.ts` 在非 Windows 平台恒返回 `true` 的假阳性，在 `darwin` 真实检测 macFUSE（`/Library/Filesystems/macfuse.fs`）或 FUSE-T；在 `SettingsDialog.vue` 挂载页对非 Windows 平台提供目录路径输入与原生目录选择按钮及清晰的系统 FUSE 组件状态说明。
- C（`darwin-arm64` 构建裁剪与打包配置）：升级 `electron-builder.json5`、`package.json`（新增 `build:mac:arm64`）、`scripts/after-pack-prune.js`（兼容 macOS `.app/Contents/Resources/app.asar.unpacked` 路径并按目标架构保留 `koffi/darwin_arm64`）及 `generate-latest-yml.js` / `updater.ts`（容忍缺失的 `autoUpdater-darwin-arm64` 并在缺失时显式安全提示）。
- 回退：所有 `darwin` 分支严格按 `process.platform === 'darwin'` 隔离，不改变 Windows 既有 `titleBarOverlay`、WinFsp MSI 安装与盘符发现行为。

### WP-41 远程 Apple Silicon（`macstudio`）部署构建测试与 Windows 双端全量回归

关联 REQ-109 至 REQ-112、DS-26。验收 AT-163 至 AT-166。详细合同见 [26-performance-and-macos-adaptation.md](26-performance-and-macos-adaptation.md)。

- A（`macstudio` 隔离工具链准备与源码同步构建）：通过 `ssh macstudio` 在用户目录准备 Node 20 LTS 与 `rclone` `darwin-arm64` 运行环境（不破坏宿主全局环境），同步源码至 `~/bucketview-workspace`，针对 Electron `30.5.1` `darwin-arm64` 编译/安装 `better-sqlite3` 并通过 `vue-tsc` 与 `npm run build:app`。
- B（`macstudio` 全套合同测试、隔离回路 S3 E2E 与 `.app` 打包启动验证）：在 `macstudio` 运行全套主进程/存储/目录/挂载/诊断合同测试与性能基准，拉起绑定 `127.0.0.1` 随机空闲端口的隔离 S3 服务完成 Electron 图形窗口 UI 端到端验收，并执行 `npm run build:mac:arm64` 产出 `BucketView_1.0.18_darwin_arm64.zip` 与 `BucketView.app` 实机启动核验，结束后精确清理测试临时进程与临时目录。
- C（Windows 本地全量回归与维护文档归档）：在本地 Windows 重新执行全套合同脚本、性能基准与 WSL 双节点 MinIO + Electron UI 全量回归，确认零回归后输出双平台性能对比与验收归档报告，同步 `01`、`05`、`06` 文档。
- 回退：远程测试严格使用独立 `--user-data-dir` 与 `127.0.0.1` 临时回路端口，严禁改动宿主个人文件或残留后台守护进程。

### WP-42 品牌图标纯矢量焕新与无闪屏启动界面重构

关联 REQ-113、REQ-114、DS-27、DS-10、DS-12、DS-26。验收 AT-167、AT-168。详细合同见 [27-brand-icon-and-launch-ui.md](27-brand-icon-and-launch-ui.md)。

- A（纯矢量 SVG 资产与多平台图标派生）：落地方向 A「双层晴空存储舱」纯矢量 `public/favicon.svg` 与 `16px` 专用光学微缩标 `public/logo-mark.svg`，通过无头 Chromium 高清光栅化与 Pillow / macOS `iconutil` 生成 `favicon.png`、`tray-icon.png`、多分辨率 `favicon.ico` 与 `favicon.icns`，删除 `favicon_b.*` / `favicon_w.*` 冗余旧资产。
- B（无闪屏同主题直出与标题栏细节收口）：删除 `electron/main/loading.ts` 与 `loadingWin` 独立启动窗；在 `electron/main/index.ts` 读取 `electron-store` 持久化 `app.themeMode` 预设主窗 `backgroundColor`（`#f1f3f6` / `#181d25`）与非 macOS `titleBarOverlay.symbolColor`；新增 `set-theme-mode` IPC、`index.html` 首帧内联主题底色、`App.vue` `16px` 标题栏微缩标与 `160ms` 淡入，并清理 `--bv-bg, #141414` 遗留变量。
- C（冷启动验证、视觉渲染截图与回归沉淀）：执行 `ste-lint.py`、`verify:storage-specs`、资产与图标帧检验脚本、`benchmark-workbench-perf.mjs`、`verify:electron-workbench-ui` 及实机亮/暗主题启动与关于弹窗截图复核。
- 回退：仅替换静态图标与启动呈现，不触及主进程安全守卫、凭据仓库或传输/挂载逻辑；如发现图标渲染瑕疵，直接调整对应 `.svg` 源文件并重新派生。

## 6. 每次迭代的完成定义

1. PR 列出需求、模块、设计、工作包与验收编号。
2. 合同与相关行为测试通过，性能敏感改动附同夹具前后数据。
3. 秘密泄漏检查通过，未决运行与失败路径有记录。
4. 数据迁移、回退及能力开关符合当前阶段。
5. 验收人能使用保存的夹具和脚本复现结果。
6. 未完成项明确标记，不用“基本支持”替代范围说明。
7. 不可靠能力有明确的收敛或停用决定。UI、IPC、后台自动化与支持矩阵一致；用户确认不替代安全检查，核心范围变更可追踪。
