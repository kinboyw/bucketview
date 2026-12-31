# BucketView 存储工作台迭代规范

版本：0.20。日期：2026-11-12。状态：静态 AK/SK 凭据仓库和受限 IPC 已实现；配置中心 Demo 已展示供应商、高级字段与凭据管理。真实表单、节点和任务租约接线尚未交付。

## 1. 文档用途

本规范指导后续改进、调整、重构和验收。首轮交付包含规范与隔离引擎合同工具，尚未切换应用执行器。本文不表示目标功能已经实现。

用户已确认以下方向：

1. 产品保留独立 Connection 侧栏，只把文件数据视图内部拆成左目录树 / 右内容，保留多 Tab；源 / 目标双面板按需打开。
2. S3 浏览优先保留现有 SDK。
3. SDK 未覆盖的能力由已验证的 rclone 适配器承接。
4. 挂载和传输采用 rclone。
5. 本地执行和远程执行都是基础能力。
6. 任务可以携带内联连接配置。
7. 产品优先尝试符合条件的服务端复制。
8. 产品提供预演、任务管理器、传输参数预设、运行历史和审计；保存配置不启动执行。
9. 产品保留已有内容预览和 S3 专业能力。
10. 大列表性能是交付门槛。
11. 顶部存储 Tab 只切换源会话。目标视图保持独立。右侧焦点不改变该规则。
12. 浏览变更使工作台旧比较和旧预演失效。任务草稿与已提交运行保持快照。
13. 允许同一个连接打开多个源 Tab。各 Tab 使用独立身份和浏览状态。
14. 重启不恢复文件工作区和未保存草稿。已保存任务、预设和运行事实继续持久化。
15. 一次性上传、下载和复制也必须先持久接受，再显示已加入任务；不要求用户先保存任务定义。
16. 临时任务与保存任务共用运行管理和恢复核对。基础审计及恢复记录必需，额外逐文件台账可选。
17. 生产场景必须分开比较、同名处理、过滤、校验强度及台账策略。危险同步组合逐项验证后开放。
18. 应用内置本机 CDP。开发模式默认开启，发布版本默认关闭。后续 MCP 独立实施，不绕过业务安全合同。
19. 新版必须提供跨进程请求与已捕获错误的诊断入口。页面 DevTools 不能替代 Node 和远程服务观测。
20. 传输指标必须标明来源、范围与新鲜度。后端有已验证能力时提供 quota，不伪造未知或不支持的数据。

本轮新增取舍：连接分享后置，不阻断基础发布。新界面不开放连接分享创建和导入；已导入配置仍纳入迁移保护。仅会话凭据、SDK 临时访问与对象签名链接不因该取舍自动退役。
连接模型需要重新分层，不直接把旧 S3 Connection 扩成所有提供商的通用类型。
连接配置、凭据、应用访问范围、默认打开位置、当前会话位置和节点绑定分别管理。目标合同与旧字段映射见 [03-system-design.md](03-system-design.md) 的 DS-02；工作包与验收分别见 WP-04、WP-05、WP-14 和 AT-041、AT-043。
S3 纯模型、显式旧格式适配和配置中心只读示例已实现，详见 [连接模型验证记录](validation/2026-11-11-storage-connection-model.md)。新配置已有主进程加密仓库与受限保存接口，见 [仓库验证记录](validation/2026-11-12-connection-repository.md)。本轮不自动迁移用户配置。批量迁移器、节点绑定、完整 SecretBroker 与新版可编辑配置 UI 尚未完成。

用户最新确认：当前迭代先完成 S3 协议，其他存储后续扩展。基础发布保留本地文件作为 S3 上传和下载端，不纳入 POSIX 专业迁移、SMB/Samba、NFS、FTP、SFTP 或 WebDAV 接入。后置存储及其专项验收不阻断 S3 发布。已有 S3 挂载与内容预览仍需回归，不因收敛范围而退役。

本轮必须形成“本地文件 ↔ S3、S3 ↔ S3”的闭环，并保持本机与远程执行、预演、任务、审计和大列表性能要求。远程执行仍绑定明确节点，禁止静默退回桌面中转。当前只实现 S3 和必要的 local 端点，不为后置提供商提前开发通用插件框架。

后续协议以固定 rclone 版本的实际支持为基准，优先考虑 SMB/Samba、NFS、FTP、SFTP、WebDAV。具体边界与启用门禁见 [07-protocol-roadmap.md](07-protocol-roadmap.md)。

用户补充：重新评估盘符列举等反复修补的不稳定实现。先统一职责和错误合同，再删除重复探测、猜测回退与无归属自动修复，不把旧补丁搬进新架构。首轮静态审计及 9 项模拟复现已完成，生产路径尚未替换。详见 [08-reliability-and-simplification.md](08-reliability-and-simplification.md)。此项属于当前 S3/local 与既有挂载的质量要求，不属于后置多协议开发。

2026-11-10 补充原则：稳定可靠优先。没有成熟、可验证的常规实现时，先收敛自动化、支持范围或停用能力，不为保留便利功能新增猜测回退。人工入口也必须通过权限、归属和冲突校验。已确认核心范围只能经明确变更调整，否则阻断对应发布。rcloneView 已有官方 Flutter/Dart 依据，但框架差异不作为其盘符算法可靠或本项目必须换框架的证据。关联 REQ-057、ADR-22、AT-085。

下载补充决定：上传、下载和迁移统一采用 rclone。SDK 保留浏览与已存在的专业读取能力，不默认保留第二套下载执行器。续传与一致性按用户可见结果验收，不要求 rclone 复刻 SDK 的内部代码。下载能力边界见 [03-system-design.md](03-system-design.md) 的 DS-08。

具体字段、预算、接口和阶段安排是本规范的拟议方案。评审人需要在阶段门禁前确认这些方案。

## 2. 文档结构

新增 [16-s3-configuration-and-credentials.md](16-s3-configuration-and-credentials.md)。连接使用供应商模板及分组高级配置，凭据作为独立加密实体复用和轮换。关联 REQ-069 至 REQ-071、DS-16、WP-23 和 AT-112 至 AT-120。WP-23-A 已完成，WP-23-B 有静态凭据仓库与 IPC 切片，WP-23-D1 已完成前端模拟原型。真实存储支持未扩大。证据见 [凭据仓库 v2 验证](validation/2026-11-12-credential-repository-v2.md)与[配置中心 Demo 记录](validation/2026-11-12-s3-config-ui-demo.md)。

新增 [15-observability-metrics-and-quota.md](15-observability-metrics-and-quota.md)，定义请求追踪、错误收集、debug 入口、metrics 口径与 quota 能力。关联 REQ-066 至 REQ-068、MOD-13、DS-15、WP-22 和 AT-105 至 AT-111。当前均为目标合同，不是运行验收证据。

| 文件 | 内容 | 主要使用者 |
| --- | --- | --- |
| [00-current-state-and-decisions.md](00-current-state-and-decisions.md) | 现状证据、保留清单、退役清单、冲突取舍 | 维护者、架构与评审人员 |
| [01-requirements.md](01-requirements.md) | 范围、需求、非功能指标、验收关联 | 产品、开发与验收人员 |
| [02-functional-modules.md](02-functional-modules.md) | 模块职责、界面、流程、异常与复用边界 | 交互与功能开发人员 |
| [03-system-design.md](03-system-design.md) | 进程、模型、接口、状态、数据与迁移 | 系统与接口开发人员 |
| [04-development-plan.md](04-development-plan.md) | 工作包、依赖、门禁、交付与回退 | 迭代负责人 |
| [05-acceptance.md](05-acceptance.md) | 用例、夹具、证据、性能与发布判据 | 测试与验收人员 |
| [06-validation-progress.md](06-validation-progress.md) | 首轮合同结果、证据范围、未决项与下一批交付 | 迭代与验收负责人 |
| [07-protocol-roadmap.md](07-protocol-roadmap.md) | rclone 协议基准、候选顺序与后续启用条件 | 协议与节点开发人员 |
| [08-reliability-and-simplification.md](08-reliability-and-simplification.md) | 平台风险证据、减法清单、根发现与挂载边界、退役门禁 | 平台、安全与重构开发人员 |
| [09-navigation-and-task-manager.md](09-navigation-and-task-manager.md) | 导航 / 内容两栏、任务配置、传输参数、预设及复用边界 | 产品、交互、前端与任务平台开发人员 |
| [10-ui-system-design.md](10-ui-system-design.md) | v0.4 会话、源 Tab、命令、异步、任务、接口与实施门禁 | 系统、前端、主进程与测试开发人员 |
| [11-durable-transfers-and-sync-policies.md](11-durable-transfers-and-sync-policies.md) | 一次性任务持久化、重启核对、生产同步场景、独立校验与可选台账 | 任务平台、交互、执行器与验收人员 |
| [12-cdp-and-mcp-diagnostics.md](12-cdp-and-mcp-diagnostics.md) | 本机 CDP、端口发现、安全边界、白屏诊断与 MCP 分期 | 桌面、调试、自动化与 MCP 开发人员 |
| [13-frontend-stack-selection.md](13-frontend-stack-selection.md) | 框架与 UI 选型、许可核查、组件边界、迁移成本、性能验证和回退门禁 | 架构、前端、设计与验收人员 |
| [14-frontend-demo-contract.md](14-frontend-demo-contract.md) | 四份 Ardot 设计映射、完整前端流程、右键菜单、模拟边界及先 Demo 后 Electron 的门禁 | 产品、前端、桌面与验收人员 |
| [16-s3-configuration-and-credentials.md](16-s3-configuration-and-credentials.md) | 固定版本 S3 字段、供应商模板、折叠表单、独立凭据、轮换与迁移 | 产品、前端、桌面、安全与验收人员 |
| [17-electron-ui-wiring.md](17-electron-ui-wiring.md) | Electron 渲染层迁移、受控本地根浏览与真实 IPC 接线规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [18-s3-writes-multicopy-preview.md](18-s3-writes-multicopy-preview.md) | WP-24 补测、单/多选复制、S3 新建目录与安全删除、只读预览接线规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [19-quick-transfer-tasks-s3-advanced.md](19-quick-transfer-tasks-s3-advanced.md) | 快捷传输入口、`sync`/`move` 安全门禁、持久任务定义与 S3 高级配置接线规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [20-config-lock-history-bulk-validation.md](20-config-lock-history-bulk-validation.md) | 默认配置锁与数据只读分离、受控验证解锁、Schema v3 历史与大规模隔离 MinIO 验收规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [21-directory-ux-connection-probe.md](21-directory-ux-connection-probe.md) | 单链空目录折叠、`>` 级联透视、同前缀聚类省略与只读连通性测试规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [22-mount-drop-bucket-groups.md](22-mount-drop-bucket-groups.md) | Windows 挂载修复、文件夹拖拽上传、受控 Bucket 模糊选择器与连接分组主题规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [23-s3-context-actions-capabilities.md](23-s3-context-actions-capabilities.md) | 协议能力门控、S3 预签名分享、安全重命名、多格式复制与轻量 Toast 规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [24-v1-production-ux-redesign.md](24-v1-production-ux-redesign.md) | 1.0 生产级轻传输抽屉与迷你状态条、双栏对比拖拽、远端检索、书签、四导航设置与 S3 编辑规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [25-transfer-center-ledger-pipeline.md](25-transfer-center-ledger-pipeline.md) | 统一传输中心页面、SQLite v6 逐文件执行台账与双端点可视化传输管道创建规范（ASD-STE100） | 产品、前端、桌面、安全与验收人员 |
| [26-performance-and-macos-adaptation.md](26-performance-and-macos-adaptation.md) | 首屏分包瘦身、Preload 惰性加载、SQLite/本地列表热路径优化与 macOS Apple Silicon 适配部署规范（ASD-STE100） | 产品、前端、桌面、平台与验收人员 |
| [27-brand-icon-and-launch-ui.md](27-brand-icon-and-launch-ui.md) | 方向 A 纯矢量品牌图标体系、小尺寸光学微缩标与无闪屏同主题直出启动界面规范（ASD-STE100） | 产品、设计、前端与桌面开发人员 |
| [validation/2026-11-11-design-legacy-review.md](validation/2026-11-11-design-legacy-review.md) | 设计稿与旧前端对照、已复现缺口及 Electron 分层门禁 | 产品、前端、桌面与验收人员 |

最新 UI 与任务设计见 [09-navigation-and-task-manager.md](09-navigation-and-task-manager.md)。该决定替代旧稿的永久多一级导航和默认源目标双面板，不取消独立位置与执行安全约束。 v0.4 明确双存储每侧各自包含目录导航 + 内容，不共享目录树，不使用源 / 目标导航切换 Tab。

阅读顺序：现状 → 需求 → 模块 → 产品设计 → 系统总览 → UI 详细系统合同 → 持久传输与同步策略 → 开发计划 → 验收。

UI 重建前增加技术选型评审，见 13-frontend-stack-selection.md。用户已同意按推荐方案启动重构，并保留经过验证的行为与业务特性。组合为 Vue 3、TypeScript、Pinia、Reka UI 稳定基础组件、受控虚拟化和 CSS 设计变量。首批隔离入口已实现，生产组件和性能门禁仍需逐项验证。产品仍以 v0.4 布局和既有业务合同为准。保留 Electron 不表示允许继续以不受支持的 Electron 30 发布。启动记录见 [UI 重构验证](validation/2026-11-11-ui-reconstruction-start.md)。

0.10 是任务与传输策略增量，不撤销 v0.4 布局或可靠性减法规则。已提交临时任务必须恢复记录；未保存草稿仍不跨重启恢复。任务页增加运行记录页签，不新增永久一级导航。台账可选不表示基础审计可关闭。新增 AT-086 至 AT-098 尚未执行。

本轮确认规则记录在 10-ui-system-design.md。UI-Q01 和 UI-Q02 均已解决。新增 AT-079 至 AT-084 尚未执行。文档复核记录见 [2026-11-10 评审记录](validation/2026-11-10-ui-system-design-review.md)。

## 3. 受控语言约定

用户所称 ste1000 在本规范中按当前可用的 ASD-STE100 原则处理。本规范采用中文受控写作。本规范不声称符合英文词典或取得标准认证。

- 每条要求只指定一个责任主体和一个主要结果。
- “必须”表示验收要求。
- “禁止”表示不能出现的行为。
- “应”表示推荐方案。偏离时必须记录原因。
- “可”表示可选能力。未启用时不得展示为已支持。
- “待验证”表示缺少运行证据。开发人员不得将其当作已知保证。
- 条件先于动作。异常必须有独立结果。
- 同一对象只使用一个术语。不用“任务”同时表示配置、运行和单个文件。

## 4. 术语

| 术语 | 唯一定义 |
| --- | --- |
| 工作区 Workspace | 包含左右面板和任务区域的界面 |
| 工作区会话 WorkspaceSession | 顶部源 Tab 集合、活动源引用、独立目标引用与布局状态 |
| 源标签 SourceTab | 顶部一个源存储入口。该入口引用源 PaneSession |
| 面板会话 PaneSession | 一侧位置的导航、选择、查询和请求状态。不含 Tab 集合 |
| 存储视图 StorageView | 同一 PaneSession 的目录树与内容组合。该视图不持有第二份领域状态 |
| 任务草稿 TaskDraft | 独立的未提交配置。该配置不跟随浏览导航 |
| 存储连接 StorageConnection | 提供商配置、权限策略与凭据引用 |
| 执行节点 ExecutionNode | 实际运行 rclone 的本机或服务器 |
| 位置 LocationRef | 原始存储身份、桶或路径及访问范围 |
| 任务定义 JobDefinition | 可重复使用的操作配置 |
| 运行 JobRun | 一次提交和执行记录 |
| 执行规格 ExecutionSpec | 已校验、已规范化且不含明文密钥的操作描述 |
| 预演计划 PreviewPlan | 特定规格在特定条件下的预期动作 |
| 文件结果 RunItem | 一个文件或精确对象的实际处理结果 |
| 审计事件 AuditEvent | 服务记录的操作、批准或状态变化证据 |
| 服务端复制 Server-side copy | 存储服务处理文件内容复制 |
| 节点中转 Node relay | 文件内容经过所选执行节点 |
| 裸 RC 模式 | 直接连接 rclone rcd，不具备额外持久任务服务 |
| 托管节点模式 | 节点任务服务持有持久运行与审计记录 |
| 降级 | 在能力条件满足时选择另一个适配器。不表示忽略任意错误 |

## 5. 变更与追踪

- `BL-` 标识现状证据。`ADR-` 标识取舍。
- `REQ-` 标识功能需求。`NFR-` 标识非功能要求。
- `MOD-` 标识模块。`DS-` 标识系统设计部分。
- `WP-` 标识开发工作包。`AT-` 标识验收用例。
- 开发 PR 必须列出需求、工作包和验收编号。
- 修改需求时必须同步修改模块、设计、计划和验收引用。
- 实现不能满足需求时，开发人员必须提交取舍记录。开发人员不得静默缩小需求。
- 未通过门禁的能力不得以默认开启方式发布。
- 退役项必须记录原始故障夹具、替代合同、调用者和删除条件。修复失败时停用能力，不新增猜测回退。
- 规范获批后，变更记录必须包含版本、原因、受影响编号和批准人。

优先级：用户最新决定 → 已批准的本规范 → 本规范中的拟议设计 → 历史调研文档。发生同级冲突时停止相关实现，先记录并裁决冲突。

历史文件 `docs/rclone-job-platform-design.md`、`docs/storage-workspace-redesign-evaluation.md` 和 `docs/remote-execution-and-browser-routing-design.md` 保留为研究记录。后续开发以本目录规范为入口。

## 6. 本次证据范围

代码基线提交：`d4378e848510474ec574d8a0f8712dcb733b24be`。

本次检查时，`package-lock.json` 已有工作区修改。本次未改动该文件。此前三份设计文件尚未提交。

本次依据静态代码、仓库配置和已核对的 rclone v1.74.1 源码。源码行号只用于定位。后续修改应同时保留符号名。

本次未运行 GUI 基准、真实存储迁移或远程故障注入。所有运行级保证必须由验收证据建立。

首轮已在 Windows 本机运行隔离 RC 和 S3 模拟合同。可复现入口为 `npm run verify:rclone`。结果及限制见 06-validation-progress.md。模拟合同通过不改变真实环境验收要求。

后续已补充主进程规格准备服务与有限 IPC。当前无生产可信上下文，因此不会生成可执行任务，也不会替换旧队列。合同入口为 `npm run verify:copy-preparation`。规范结构检查入口为 `npm run verify:storage-specs`。交付与证据边界见 06-validation-progress.md 的第 9 节。

新增 `npm run verify:durable-copy-store`，以真实 Electron 工作线程及 SQLite 验证隔离持久化仓库。当前未开放批准/运行 IPC，未接入应用启动、打包、旧库迁移或实际传输。33 项检查不代表完整任务恢复与新增运行验收通过，详情见 06-validation-progress.md 的第 13 节。

0.5 新增平台风险审计。`npm run audit:platform-reliability` 只确认既有问题可复现，不表示整改或发布验收通过。0.4 历史报告保持原版本与范围，不补造新能力证据。

## 7. G0 评审清单

1. 确认新传输统一 rclone，SDK 保留浏览和专业读取，不默认保留第二套下载执行器。
2. 确认哪些大文件场景必须支持跨进程字节恢复。其他场景明确允许重传未完成文件。
3. 确认基础发布使用裸 RC，可靠迁移阶段补充托管节点；不降低基础远程控制优先级。
4. 确认交互 p95≤100ms、面板缓存≤1000行、历史缓存≤500行、单列表 DOM≤200行与进度默认≤5Hz 的初始预算，并登记机器。
5. 当前范围已收敛到 S3 与上传下载所需 local 端点。确认真实 S3 服务、平台与 S3 元数据兼容范围；其他存储后置。
6. 确认危险操作和严格传输路线未通过合同验证前保持禁用。
7. 为未决项指定负责人和验证工作包。没有证据的能力继续标记待验证。
