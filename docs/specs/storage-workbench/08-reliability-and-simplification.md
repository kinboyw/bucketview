# 平台可靠性审计与减法重构

版本：0.7。日期：2026-12-17。状态：WP-19-B/C/D 与 WP-13 桌面端退役项已全部落地并将审计脚本切换为正向退役合同，详见 [WP-19 退役验证记录](validation/2026-12-17-wp19-platform-retirement.md)。

## 1. 目的与范围

用户要求重新评估反复修补的平台实现。盘符列举是首个样本，不是唯一整改对象。本次检查覆盖本地根目录发现、挂载生命周期、进程与 RC 身份、VFS 缓存、凭据、队列和插件降级。本文不是全仓库安全审计结论。

当前仍只交付 S3 与必要 local 端点。既有 S3 挂载的安全问题属于当前范围，不能因为 SMB/NFS 等接入后置而跳过。保留 SDK 的 S3 浏览、分页、预览与专业读取。禁止为了减少代码而删除这些已验证能力。

减法的目标是减少不明确的所有权、重复决策和不可验证的副作用，不是减少错误检查。原生 API、平台适配、有限重试和明确的兼容路径不自动属于 hack。每个保留项必须说明适用条件、失败结果、证据和删除条件。

关联：REQ-050、REQ-051、REQ-052；MOD-02、MOD-08、MOD-12；DS-11；WP-19；AT-070 至 AT-075。

### 1.1 可靠性优先与停止条件

用户最新决定：稳定和可靠是首要原则。不存在成熟、可验证的常规实现时，应先缩小能力范围，而不是堆叠补丁保留便利功能。关联 REQ-057、ADR-22 与 AT-085。

常规实现必须具备公开且受支持的接口、明确资源归属、可判别错误、有限副作用，以及可维护的打包与平台测试。使用原生 API 或 FFI 本身不构成非常规实现。仅仅“存在一个接口”也不能证明完整流程可靠。

评估顺序为：受支持的 rclone/系统接口 → 单一、窄范围的平台适配 → 收敛自动化或支持范围 → 停用该能力。每轮能力评估必须登记具体平台与引擎版本、验证期限及退出条件。验证期结束仍无法证明可靠时，停止增加回退路径，提交保留、收敛、延期或删除的决定。

可选便利功能可以取消自动化，并提供安全的人工入口。人工确认不能替代权限、归属、路径和冲突验证。如果人工入口仍无法满足这些条件，必须一并停用。禁止仅隐藏 UI 而保留可绕过的 IPC、后台重试或自动修复。

当前 S3 核心闭环、已确认挂载范围、远程节点绑定、数据完整性、审计和性能门槛不因本原则自动降为可选。核心能力无法可靠实现时，必须阻断对应发布，或先取得明确范围变更。不能用“功能收敛”掩盖未通过的核心验收，也不能承诺后续无限兼容所有环境。

## 2. rcloneView 可借鉴与不可推断的部分

| 公开证据 | 可借鉴的设计 | 本项目不照搬的部分 |
| --- | --- | --- |
| Connection Manager 文档说明界面通过 RC 管理内嵌或外部 rclone | 将引擎连接、存储连接、执行位置和运行状态分开；GUI 不复制引擎执行逻辑 | 不因远程失败静默换成本机；不默认关闭 TLS 验证 |
| Mount Manager 支持 Auto/指定盘符或本地路径，分开保存配置与实际挂载 | 用户表达挂载意图，服务管理生命周期；可用选项不是挂载成功证明 | 不根据下拉框、目录可访问或固定延迟宣称已挂载 |
| 双面板与标签浏览、独立挂载和任务入口 | 面板是服务状态的投影；浏览不需要先挂载；任务执行不依赖 Explorer 图标状态 | 不再用全局活动连接隐式决定另一侧位置或任务节点 |

公开文档没有披露 rcloneView 枚举 Windows 盘符的源码、原生绑定库或错误恢复算法。本项目不能宣称它使用某个 Win32 API、没有兼容补丁，或已经证明某个技术栈更可靠。本文借鉴职责边界，不把产品行为当作内部源码证据。

2026-11-10 补充核实：rcloneView 官方 Garuda Linux 文章明确说明产品使用 Flutter 和 Dart。这可以确认框架，不足以确认盘符算法。Flutter 官方支持 platform channels 与 dart:ffi，因此可以按平台接入原生 API 或使用已有绑定，但不能据此证明整体方案更省维护或更可靠。

本项目当前已通过 Koffi 调用 GetLogicalDrives，说明问题不是 JavaScript 无法调用系统接口。Flutter 和 Electron 都仍需处理 Windows 会话、断开映射、进程身份、竞态和打包兼容。换框架不会修复空数组伪装失败、弱归属判断或不安全缓存清理。当前不以这些问题为理由迁移 Flutter，不新增通用原生服务框架。确有核心缺口时只评估窄范围适配，并受同一收敛门禁约束。

本轮对仓库 v1.74.1 二进制运行只读 rc/list，获得 98 个注册方法。可见 operations/list、operations/about、operations/fsinfo 和 mount/listmounts，没有专用的 drive/root 枚举条目。该结果不证明引擎没有其他扩展方式。

operations/list 用于已明确 fs/path 的内容列举。mount/listmounts 用于对应引擎实例管理的挂载，不能替代操作系统全部盘符发现。不能为了“全部走 rclone”再引入探测 A-Z 根目录的补丁。rcloneView 文档中的 nfsmount 是挂载方式，不证明本项目固定版本具备原生 NFS 源后端。

## 3. 已核实的演变与问题

历史提交 32ab620 使用 WMIC 加 net use。80df26e 使用 PowerShell/CIM、A-Z existsSync 与 net use。当前版本改为 Koffi/GetLogicalDrives 加 net use，但 preload 仍保留另一套 A-Z existsSync。历史信息只证明实现多次变化，不证明发生过用户数据损失。

盘符链路现在至少混合四种含义：操作系统已分配盘符、路径是否可访问、配置预留盘符、rclone 挂载是否由本应用管理。ConfigDrawer 合并两套探测，SettingsCenter 只使用其中一套。共享包装器丢弃错误，所以两处都可能把“发现失败”当作“没有占用”。

首轮风险复现见 [审计报告](validation/2026-11-08-platform-audit.json)。9 个既有模式在隔离模拟中被复现。它们不是 9 项整改验收通过，也不证明真实平台已经触发这些故障。复现不执行真实清盘、杀进程或缓存删除。

## 4. 退役与保留清单

下表的 P0 表示潜在未授权副作用或错误安全结果，必须优先关闭相关自动路径。P1 表示可靠性或交互问题，必须在替换入口发布前关闭。P2 表示按所在功能迭代整改。风险等级是整改顺序，不是已发生事故的结论。

| 项目 | 静态证据与风险 | 决定与替代 | 优先级及验收 |
| --- | --- | --- | --- |
| 盘符双探测与文本回退 | drivelist/win32.ts 的 GetLogicalDrives 后仍调用 net use；中文状态不匹配当前正则；preload availableDriveLetters 同步访问 26 个根 | 删除自动 shell 文本回退和 UI 根扫描；统一只读平台快照；未知不推断空闲 | P1；AT-070、AT-071 |
| 发现失败转空数组 | drivelist/index.ts 的 getDriveList 忽略 err；Windows 原生绑定失败也能返回 null/空数组；POSIX df 错误同样被包装层吞掉 | 删除成功伪装；保留可判别的失败、空结果和部分结果；两个页面共用结果 | P1；AT-070、AT-071 |
| 通用强制清盘 | fuse.ts 的 cleanupGhostDrive 直接调用 removeWindowsDriveMapping；后者串联 WNetCancelConnection2W、DefineDosDeviceW、net use /delete 与 Explorer 通知 | 退役无归属自动清理链；不因路径不可访问就删除系统映射；人工诊断也不能绕过归属和范围确认 | P0；AT-072 |
| 进程名与 PID 推断归属 | isManagedRcloneProcess 仅判断可执行名称，未使用 rcPort；killStaleProcess 对非 Windows 还有 !Platform.windows 分支 | 删除“名字像 rclone”或“非 Windows”即允许终止的条件；绑定创建时间/句柄、受保护实例、目标记录，拒绝 PID 复用 | P0；AT-072 |
| 端口文件代替实例身份 | readRcPort、quitViaRc、rcAlive 依赖可复用端口；mount 使用 --rc-no-auth | 端口只用于寻址；使用会话凭据与受验证实例记录；未知身份不发 core/quit，不强制复用 | P0；AT-072、AT-074 |
| 定时删凭据文件 | spawn 后固定 1500ms 删除 conf；异常退出和重新读取配置边界未证明 | 退役“定时器等于秘密已消费”的保证；验证受保护配置渠道及清理协议；失败不降级明文 | P0；AT-053、AT-075 |
| 直接删除 VFS 内部文件 | deleteVfsDiskCache 拼接 vfs/vfsMeta 内部路径并 unlink；Explorer 通知后再次清理；未证明待上传缓存隔离 | 退役绕过引擎删除内部缓存；保留显式刷新需求，改为受支持 RC 失效与独立验证；未验证脏缓存状态时不删缓存 | P0；AT-073 |
| 将 RC 接受当作验证成功 | rcResponseHasError 对 HTTP 200 非 JSON 返回 false；vfsRefreshVerified 有以调用成功判断删除失效的分支 | 严格解析每个方法的响应；区分 accepted、cacheInvalidated、contentVerified；S3 变更结果与 Explorer 显示分开 | P0；AT-073、AT-074 |
| 延迟和重试堆叠 | sleep、60 次等待、二阶段 Explorer 刷新散布多处，UI 错误也可降为 unmounted | 保留必要的有截止时间轮询；统一取消、退避、generation 与证据来源；超时返回 unknown/failed，不继续破坏性清理 | P1；AT-071、AT-074 |
| 凭据加密静默降级 | secret-crypto.ts 的 encryptSecret 在不可用或异常时返回原文 | 删除静默明文保存；沿用 WP-04 的仅会话/拒绝持久化方案，不在两处另建凭据系统 | P0；AT-025、AT-053、AT-075 |
| 队列路径与全量装载 | transfer.ts 在 userData 失败时退回 cwd；PersistentQueue.open 调用 hydrateQueue | 删除隐式工作目录持久化与全量内存镜像；沿用可信 Repository、明确路径、迁移与有界查询 | P1；AT-022、AT-041、AT-050、AT-075 |
| 安装器自动升级副作用 | plugins/manager.ts 下载失败后尝试 winget/brew，影响范围超出单个下载文件 | 保留受控插件管理；系统包管理器作为单独明确选项，不作为隐藏回退；失败保持失败 | P2；AT-044、AT-075 |

上述证据以符号名定位。drivelist 目录位于 electron/preload，preload 指 electron/preload/index.ts，fuse.ts 位于 electron/preload/storage。详细路径与复现入口见配套脚本说明。

继续保留：SDK 游标与范围、内容预览、双面板目标、独立 mount 进程、明确目标锁、受控运行文件名、原生平台 API 的必要适配、有限重试和待上传缓存保护。它们必须由测试决定改动，不因“做减法”整体删除。

### 4.1 最小可靠范围与候选收敛

下表是实施取舍，不表示已在生产停用。涉及已确认发布范围的变化仍须记录并批准。

| 能力 | 最小可靠范围 | 无可靠常规方案时的处理 |
| --- | --- | --- |
| 自动发现和推荐盘符 | 一个结构化系统快照，明确作用域与失败；提交独立检查冲突 | 关闭自动推荐；仅在人工路径仍可验证权限、归属和冲突时允许手选，否则停用新挂载 |
| 已断开或记忆网络盘的完整展示 | 只展示已验证接口能确认的内容，公开完整性限制 | 不宣称完整发现，不用 net use 文本、目录访问或反复扫描补全；不能可靠排除冲突时不自动分配 |
| 幽灵盘自动修复 | 常规路径只控制有归属证据的挂载，不修改其他系统映射 | 删除自动修复；保留只读诊断和外部系统管理指引，不另设绕过检查的“强制”按钮 |
| 接管旧挂载进程 | 仅管理有创建身份、受保护实例和目标绑定的进程 | 旧 PID/端口文件只作诊断线索，不接管、不终止未知进程 |
| Explorer 即时一致 | 保证存储操作结果正确；刷新是独立、可失败的展示动作 | 接受并说明展示延迟，提供受支持刷新；不追求图标立刻消失而删引擎内部缓存 |
| 自动重新挂载 | 仅在实例、凭据、冲突和待上传保护已证明时自动执行 | 降为用户显式启动，失败不自动清盘；手动启动也不能跳过安全条件 |
| 跨平台或特殊挂载模式 | 按实际平台、驱动及引擎组合声明已验证能力 | 收窄支持矩阵；属于已确认基础范围时先变更范围或阻断对应发布，不降级安全标准 |

审计输出不能只写“待优化”。每项必须记录成熟接口、验证结论、剩余风险、最终能力范围及对应验收。收敛时同步修改 UI、IPC、自动启动、文档和迁移提示，使实际可调用范围一致。

## 5. 本地根发现的替代合同

### 5.1 分开四种查询

1. RootDiscoveryService 返回所选节点可展示的根及来源。
2. 挂载候选策略合并操作系统已分配盘符和本应用配置预留，不访问全部根目录。
3. MountService 依据实例、进程、挂载记录和受控探测判断运行状态。
4. 容量读取在明确根上按需执行，失败返回 unknown，不用 0 字节伪造容量。

以上名称是职责合同，不要求为每个名称建设独立进程或通用插件框架。平台发现只能作为候选信息，不提供写授权、挂载归属或未来仍空闲的保证。

### 5.2 数据与错误

结果包含 nodeId、platform、generation、observedAt、source、status、roots 和 warnings。status 区分 complete、partial、unavailable。根条目分别表示 assigned、reserved 或 unknown。不可用结果不得参与“全集减占用等于空闲”的计算。

Windows 首选 GetLogicalDrives 的非零结果，或经同等验证的结构化原生接口。零返回是 API 失败，不是零个已分配盘符。Koffi 只是绑定手段，不是失败时继续猜测的理由。不用解析本地化 net use/WMIC/PowerShell 人类输出补全结果。若需列出记忆但断开的映射，必须单独声明能力并验证结构化接口，不把本轮原生样本推广为完整支持。

Linux/macOS 的根与挂载点发现按平台单独验证。首轮可只提供明确的系统根和用户批准目录，但必须标记范围。保留现有 df 的过渡期必须固定输出约定、检查命令退出码，并区分“容量统计”与“根发现”。不能把一条 df 正则宣称为跨平台权威来源。

同一刷新周期只有一个发现所有者。两个页面读取同一有限快照，不再自行合并独立探测。新请求按 generation 替代旧请求，晚到结果不得覆盖新状态。原生发现不读取网络盘根，不做同步 A-Z existsSync/readdir/access 扫描。

远程节点没有平台发现能力时，只允许明确、已授权的节点路径，并标明“自动发现不可用”。禁止显示桌面盘符代替服务器根。发现失败时停用自动选盘并提供重试；手动位置仍须独立授权、冲突检查和引擎验证，不能触发自动清盘。

### 5.3 提交与竞态

候选可见不代表挂载成功。提交时必须重新核对配置预留、节点和实例。操作系统与 rclone 的实际挂载结果决定冲突处理。另一应用抢占盘符后，本应用必须报告冲突，不得为实现旧选择而删除新映射。

## 6. 挂载、缓存和恢复边界

MountService 保存目标与其启动实例的绑定。进程名、PID、端口和磁盘文件单独都不足以证明归属。证明缺失时进入 needsAttention/unknown，禁止发送退出、终止或映射清理。确需强制停止时，必须展示明确目标、归属证据、待上传状态与影响范围。

不强制要求所有挂载都由同一个 RC 进程承载。沿用独立挂载生命周期，并根据固定版本验证实际启动方式。mount/listmounts 只在该启动方式能够完整报告挂载时作为证据，不能假定独立 CLI mount 必定出现在另一个 rcd 的列表中。

RC 接受、文件系统可访问、远端内容正确、缓存已失效和 Explorer 已刷新是五种结果。产品不得互相替代。刷新失败不改写已确认的 S3 写入结果，刷新成功也不补造 S3 写入成功。

禁止手工拼接内部 VFS 缓存目录并删除文件。需清理缓存时，先确认所属实例、根、脏数据和引擎支持的清理协议。脏状态未知时禁止破坏性清理。Explorer 通知仅改善界面，不作为存储正确性证据。

## 7. 实施批次与删除门禁

| 批次 | 交付 | 删除条件 | 回退边界 |
| --- | --- | --- | --- |
| A 审计基线 | 本文、风险复现、需求和验收关联；当前已完成 | 不删除生产路径，不将复现计为安全通过 | 文档与隔离脚本可撤回，运行行为不变 |
| B 平台发现 | 一个节点绑定的只读发现服务，两个页面共用，显式失败与取消 | AT-070/AT-071 通过后删除 net use 文本回退、同步根扫描与冗余包装；没有调用者后删除 getDriveByName 等旧出口 | 停用自动选盘或展示已批准路径，不恢复猜测回退 |
| C 挂载控制 | 先关闭无归属自动修复，再建立受保护实例与进程生命周期 | AT-072/AT-074 通过后删除通用清盘和仅进程名/PID 归属；已有目标逐项迁移 | 保持 needsAttention，不恢复强制清盘或杀未知进程 |
| D 缓存与遗留收口 | 受支持缓存失效、独立内容验证；复用凭据和队列重构 | AT-073/AT-075 与对应 WP-04/WP-11/WP-13 合同通过；旧入口无调用者 | 冻结受影响入口，保留待上传数据和诊断证据 |

批次 B 不必等待完整任务中心。批次 C 的风险缓解必须优先于增加挂载功能，不能等到新界面全部完成才处理。WP-03 的 SQLite 核心验证可以继续，但新增平台或挂载代码必须遵守本合同。

每个退役项必须记录原始故障夹具、新唯一实现、调用者清单、删除提交、回归证据与回退方式。回退不能重新启用已确认不安全的自动路径。不并行保留两套决定同一运行事实的代码。验证失败时关闭功能，不新增第三套兜底。

批次 B/C/D 的首个交付必须包含第 4.1 节的能力取舍，不要求保留每一个旧自动化特性。AT-085 要验证收敛后的实际调用边界，不能只检查界面文案。现有 AT-070 至 AT-075 的安全断言仍然有效。

## 8. 验收与证据边界

当前脚本只复现既有风险。未来整改必须把相应夹具迁移为“拒绝错误副作用”的正向合同，再退役旧复现断言。不得把“仍能复现 bug”当作发布门禁。

2026-12-17 更新：`verify-platform-retirement.mjs` 与 `audit-platform-reliability.mjs` 已完成转向，运行 5 项正向安全拒绝与退役边界合同全部通过，且在 `verify-electron-workbench-ui.mjs` 实机检查了 `window.fuse.getDriveSnapshot` 与 `RETIRED_UNSAFE_OPERATION`；macOS/Linux 跨平台实体挂载与签名发布将在对应 G4 平台节点单独补证。

## 9. 来源

首轮核对日期：2026-11-08。Flutter/Dart 与原生接入资料补充核对日期：2026-11-10。rcloneView 页面是官方框架声明和公开行为资料，不是盘符算法源码。

- [rcloneView Connection Manager](https://rcloneview.com/support/howto/rcloneview-basic/connection-manager)
- [rcloneView 挂载与 Mount Manager](https://rcloneview.com/support/howto/rcloneview-basic/mount-cloud-storage-as-a-local-drive)
- [rcloneView 双面板与本地浏览](https://rcloneview.com/support/howto/rcloneview-basic/interface-guide)
- [rcloneView 官方确认 Flutter/Dart](https://rcloneview.com/support/blog/rcloneview-garuda-linux-cloud-sync)
- [Flutter 原生平台通道](https://docs.flutter.dev/platform-integration/platform-channels)
- [Flutter 原生 FFI](https://docs.flutter.dev/platform-integration/bind-native-code)
- [Microsoft GetLogicalDrives 返回值与作用域](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getlogicaldrives)
- [rclone v1.74.1 RC 文档](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/rc.md)
- [rclone v1.74.1 local 后端](https://github.com/rclone/rclone/blob/v1.74.1/backend/local/local.go)

已核对的 RC 注册方法以仓库二进制只读调用为准，不把在线最新版 RC 新字段当作 v1.74.1 保证。原有 0.4 合同证据保持原版本，不重写为 0.5 的新能力证明。
