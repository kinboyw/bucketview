# 系统设计方案

版本：0.12。日期：2026-11-12。状态：增加 S3 高级配置与独立凭据的 schema、路由和事务目标；尚未切换执行器。

## DS-01 进程与信任边界

保留 Electron、Vue、TypeScript 和 Ant Design Vue。性能改造先改变数据流，不以更换 UI 框架作为前提。

```text
Vue 窗口：面板、预演、任务、挂载、审计
                 │ 有限 preload IPC
Electron 主进程：鉴权、窗口、服务所有权、节点与凭据代理
                 │ 类型化内部接口
工作进程：浏览枚举、SQLite 查询、日志解析、进度合并
                 │
      ┌──────────┼───────────────┐
 S3 SDK / local   本机传输 rcd    远程裸 RC / 托管节点
                 │
       独立 mount 进程与独立 VFS 缓存
```

主进程持有唯一 JobService 所有权。数据库连接与大批解析放入工作进程，不能阻塞 Electron 事件循环。具体使用 utilityProcess 或 worker_threads 由 WP-03 验证原生 SQLite 模块兼容后固定。

preload 只暴露按业务命名的函数。禁止新接口允许任意命令、任意 RC 方法或任意文件读取。每个请求验证 sender、结构、访问范围和大小。现有 @electron/remote 采用逐入口迁移，不能在一次改造中无证据删除全部旧依赖。

### 已实现的规格准备边界

主进程在窗口创建之外持有一个 CopyPreparationService，并注册 storage-workbench:prepare-copy。preload 仅新增 window.storageWorkbench.prepareCopy(request)。当前 IPC 只产生规格，不执行预演或传输。

处理器只接受当前主窗口的 webContents 与主 frame。处理器核对完整文档 URL，允许 hash 路由，不允许其他路径、查询或来源沿用授权。窗口重建后，旧 webContents 失去访问权。异常结果只返回固定错误码，不回显输入或内部异常。

服务只读取主进程发布的无秘密节点和连接快照。publishContext 按字段白名单建立不可变副本，revokeContext 撤销指定节点快照。两个方法均不暴露为 IPC。renderer 不能提交可信 context、grants、credentialRevision 或运行结果。生产快照注册表当前为空，返回 CONTEXT_UNAVAILABLE。WP-04 未完成前，不从旧 renderer 配置构造已授权快照。

成功结果标记 stage=specificationOnly。该结果不是 PreviewPlan、批准或持久运行，不提供执行许可。后续执行必须从可信存储读取规格，并重新核对修订、权限、节点实例与批准。服务实例唯一不代表持久运行的唯一消费合同已通过。

当前验证仅使用模拟 sender/frame。真实 Electron 导航、子窗口和 frame 回归仍待执行。旧应用的 @electron/remote、nodeIntegration 与宽松 WebPreferences 仍在，本切片不构成对已被攻陷 renderer 的完整隔离。新执行入口开放前必须完成相关权限迁移和真实窗口验证。

## DS-02 领域模型

| 对象 | 关键字段 | 不变量 |
| --- | --- | --- |
| StorageConnection | id、provider、publicConfig、credentialRef、scopePolicy、revision | 历史规格不含明文凭据；修改产生新 revision |
| ExecutionNode | id、mode、endpoint、authRef、platform、engineVersion、instanceId、capabilityRevision | mode 区分 local、bareRc、managed；实例变化使旧 RC jobId 不再可直接信任 |
| LocationRef | connectionId 或 localNodeId、container、rawPath、objectIdentity、scopeRevision | local 必须绑定节点；对象键保留大小写与原始语义 |
| WorkspaceSession | workspaceId、sourceTabs、activeSourceTabId、targetPaneId、layoutMode、operationRevision | 顶部 Tab 只切源。目标引用保持独立。 |
| SourceTab | tabId、paneId、endpointRef、label | Tab 引用源会话。入口区分存储连接和明确节点的 local。Tab 不持有第二份目录状态。 |
| PaneSession | paneId、workspaceId、location、locationRevision、selection、listGeneration、sort、cursor、treeNodes、treeHidden、history | 每个会话只持有一侧状态。PaneSession 不持有 Tab 集合。晚到结果必须检查完整请求戳。 |
| ComparisonSession | comparisonId、两侧位置与查询修订、generation、completeness | 位置对变化使结果失效。禁止按行号比较对象身份。 |
| TaskDraft | draftId、draftRevision、位置与范围快照、参数、失效原因 | 草稿不跟随活动 Tab。保存不启动运行。 |
| SelectionSpec | kind、exactItems 或 manifestRef 或 query、enumerationTime、exclusions | 精确键不被转成 shell 通配符；全选范围不是当前 UI 数组 |
| FileEntry | identity、name、rawPath、kind、size、mtime、optionalMetadata | 未知字段使用显式 unknown，不用 0 或空串伪造 |
| JobDefinition | id、revision、operation、template、可选 presetId / presetRevision、scheduleRef | 保存位置 / 选择意图与参数快照；编辑不改写历史运行或被后续模板修改 |
| TransferPreset | id、revision、name、operation、transferOptions、可选 locationRefs / nodeRef | 无秘密配置；不保存选择句柄、预演、批准或运行事实；套用生成独立草稿 |
| ExecutionSpec | schemaVersion、operation、source、destination、selection、nodeId、filters、policies、connectionRevisions | 规范化后计算摘要；所有影响副作用的配置必须进入摘要 |
| PreviewPlan | id、specDigest、capabilityRevision、createdAt、expiresAt、completeness、summary、manifestRef | 批准只引用有效完整计划；摘要不能替代逐项删除范围 |
| JobRun | id、origin、可空 definitionId/definitionRevision、specRef、specDigest、requestId、parentRunId、nodeInstanceId、engineJobId、status、recoveryState、resultCompleteness | 一个运行只由一个执行所有者提交；临时任务无需定义，但必须持久保存规格 |
| RunStage | stageId、runId、kind、顺序、requestId、specDigest、nodeInstanceId、engineJobId、status、evidenceCursor | 多阶段各自持久提交与核对；JobRun 的引擎字段仅投影当前阶段 |
| RunItem | runId、itemId、action、status、bytes、verification、routeEvidence、errorCode | 文件结果与运行终态分开；缺失结果不是成功 |
| AuditEvent | eventId、runId、sequence、actor、nodeId、action、outcome、redactedDetails | 服务产生；来源与证据等级明确 |

原始 S3 键不是本地文件路径。禁止对对象键使用会折叠 `..`、重复斜杠或反斜杠的本地路径规范化。下载到本地时另做路径穿越、保留名称、大小写碰撞及根目录边界检查。

### 连接模型重设计

Connection 继续表示可复用的存储入口。Connection 不表示活动 Tab、目录或任务。
本节是重构目标合同，不表示旧 Connection 类型或真实存储适配器已经完成迁移。

当前已交付 S3 纯模型、字段检查、显式旧格式适配和新配置的主进程加密仓库。旧配置迁移、完整 SecretBroker、remote 来源及新版 UI 接线尚未交付。纯模型证据见 [连接模型记录](validation/2026-11-11-storage-connection-model.md)，新增仓库证据见 [加密仓库记录](validation/2026-11-12-connection-repository.md)。

### Electron 浏览接线状态（2026-11-11）

生产工作台的目标存储视图已使用独立只读浏览会话，支持双面板各自持有会话，并使用显式连接、桶、前缀及分页参数。renderer 调用统一的 `StorageBrowserTransport`，目前适配器仍委托给旧 `window.storage` preload API；底层 `ReadOnlyBrowserSessions` 仍运行于 preload，打开会话时 renderer 会传入旧版完整 `Connection`，其中包含凭据。该接线仅证明现有 UI 的只读浏览路径可复用，不是完成后的安全边界或 WP-04/WP-05 验收。

旧 preload S3 浏览适配器现已复用主进程 `app-log` 通道记录请求开始、完成、失败与取消。日志包含请求 ID、脱敏资源别名、持续时间、项目数及可用的 HTTP 状态。日志不包含桶名、前缀或原始错误文本。开发日志阈值允许读取 debug 事件。该切片未新增结构化诊断查询、UI、订阅、全局关联 ID 或发布模式详细请求采集。验证见 [Electron 接线记录](validation/2026-11-11-electron-observability-slice.md)。

主进程已注册另一套有界只读 IPC：获取脱敏连接摘要、按连接 id 和修订开会话、按显式桶和原始路径分页、关闭会话。服务持有独立 S3 客户端。服务限制当前主窗口主 frame、文档 URL、会话所有者、连接修订、范围、每页 500 项及不透明游标；切换页面或销毁窗口后关闭会话。请求生命周期记录脱敏关联信息。主进程可信连接注册仅供内部调用。2026-11-12 新仓库开始在启动读取和受控保存后发布可信连接；空仓库返回空摘要，损坏或解密失败返回固定错误。旧视图仍使用 preload 浏览路径；不能把新增 IPC 的存在当成新 UI 已接线或 WP-04 完成。隔离合同见 [主进程浏览记录](validation/2026-11-11-main-browse-slice.md)。

### 主进程配置与凭据仓库（2026-11-12）

新配置保存在 userData 下独立的 `workbench-connections.json`。仓库不读取或改写旧 renderer localStorage。
主进程在 Electron ready 后读取仓库，再发布已验证连接。读取或解密失败时保留原文件，拒绝写入，并明确报告不可用。
新 `window.workbenchConnections.save` 只接受用户配置草稿及一次性凭据。处理器校验当前主窗口、主 frame 和完整文档 URL。
主进程生成连接 id、配置修订、范围修订和凭据引用。renderer 不提交这些可信字段。
修改已有配置必须带 expectedRevision。冲突时拒绝覆盖。锁定配置不能通过此入口解锁；专用解锁和删除仍待实现。
密钥对整体经 safeStorage 加密。密文绑定连接 id 与凭据修订。摘要、返回值和日志均不包含访问密钥。
加密不可用、Linux basic_text、加解密异常均拒绝持久保存。新建空仓库时仍可显式选择仅会话配置，不会静默切换生命周期。
仅会话配置不落盘。持久配置改为仅会话时先从持久文件移除，再发布新状态。
持久写入使用同目录临时文件、文件 fsync 与 rename 替换。写入失败不发布配置，也不更新现有修订。
配置更新重新发布连接并关闭旧浏览会话。已有晚到读取不能作为新修订结果返回。
仓库最多 100 个连接。单次草稿最多 64 KiB。持久文件最多 1 MiB。超预算明确拒绝。
正常退出完成清理后再次调用 app.quit，允许 Electron 正常结束。不能用 app.exit 替代该正常路径。
Windows 已验证真实 safeStorage 加密与正常退出后的另一 Electron 进程回读。首用密钥时强制退出、更新安装、断电和其他平台尚未验证，不据此承诺全部崩溃恢复。

后续迁移必须先建立主进程可信连接仓库和 `SecretBroker`，再将只读浏览会话及 S3 客户端所有权移至主进程。不得把当前 renderer 提交的连接对象直接当成可信授权快照；主进程 IPC 应只接受连接标识、修订和位置请求，并自行解析秘密与范围。迁移期间保持此传输接口作为 renderer 边界，逐步替换适配器，并验证两个独立会话、范围拒绝、分页游标绑定、停用连接拒绝和关闭后的晚到响应隔离。

| 对象或字段 | 责任 | 禁止混入的状态 |
| --- | --- | --- |
| StorageConnection | 稳定 id、名称、分组、provider、publicConfig、配置来源、scopePolicy、revision | 当前路径、分页、选择、滚动、Tab id |
| provider / publicConfig | 按提供商区分的公开配置；当前实现 S3 端点、区域、TLS 与寻址模式 | 把 S3 字段设为所有后端的公共必填项；访问密钥或完整 RC 认证 URL |
| credentialRef | 引用受控秘密；记录凭据修订与持久或仅会话的生命周期 | 原文 Secret、把 rclone obscure 当作安全加密 |
| scopePolicy | 应用允许访问的位置与操作范围；可信服务负责检查 | 默认目录、目录树的折叠状态、将 UI 限制宣传为 IAM |
| 默认打开位置 | 保存于连接配置的可选位置引用；只用于新建会话时初始化 | 已打开会话的当前路径或恢复记录 |
| LocationRef | 连接或节点身份、container、rawPath、范围修订；提供商适配器解释路径 | 凭据、可自行授权的范围声明、全局活动目录 |
| PaneSession | 当前 LocationRef、树、历史、搜索、缓存和选择 | 反向修改连接的默认位置或访问范围 |
| 节点绑定 | 连接、nodeId、凭据绑定或 remote 引用、配置修订与能力证据 | 假设桌面可达就代表所有执行节点可达 |
| MountTarget | 独立引用连接和明确位置，另存挂载参数 | 依赖当前 Tab 或 Connection 的可变浏览目标 |

默认打开位置是持久配置，不是工作区恢复。重启仍不恢复 Tab、工作区或未保存草稿。
同一个连接的新 Tab 可以使用同一个默认位置。每个 Tab 在初始化后分别维护位置。
修改默认位置不导航已有 Tab。修改访问范围或凭据必须增加相应修订，取消或失效旧请求，并使旧预演和未执行规格重新核对。
已经被节点接受的运行保留原规格和事实，不因编辑连接而自动停止、改写或重发。

### 桶、路径与范围的含义

S3 的 container 表示桶。S3 的 rawPath 表示保留原始语义的对象键或目录前缀。
对未来文件系统后端，是否需要 container、如何表示根目录和如何比较路径，由适配器合同确定。
界面可以显示统一的“位置”，但不得用一个未经类型区分的字符串替代提供商语义。
不把浏览所用前缀、任务筛选前缀、连接允许范围和挂载根混用为一个字段。
任务保存明确位置与范围快照，不随 Tab 导航或默认位置变化。

S3 连接允许范围可表示所有获授权桶、指定桶或指定桶内前缀。界面必须分开显示“访问范围”和“默认打开位置”。
默认位置必须位于允许范围内。新建任务、列举、预览、传输与挂载均检查允许范围。
可信服务必须使用保存的范围，不能信任 renderer 传入一个更大的范围。
范围检查按适配器的原始键规则执行，不使用本地路径规范化，也不使用会把相邻名称误判为子目录的字符串判断。
连接配置锁定、应用操作限制和后端 IAM 是三个不同概念。用户可获得的实际权限还取决于后端凭据和节点权限。
完整链接中携带凭据时，链接持有者可以绕过应用 UI。应用范围不能替代最小权限凭据。

### rclone 配置与节点绑定

应用连接可以来自受控配置，也可以引用所选节点已有的 rclone remote。这两种来源必须显式区分。
remote 名称只在所属节点及其配置上下文内有效。仅有名称不足以确定跨节点的同一存储。
已有 remote 的引用至少绑定 nodeId、名称及可用的配置修订或核对摘要。无证据时标为未知，不能宣称配置未变化。
若无法确认 remote 配置的稳定性，系统必须阻止复用依赖该配置的旧批准，并要求重新核对。
应用管理的连接通过可信进程编译为 SDK 浏览配置或 rclone srcFs/dstFs，不要求先永久创建 remote。
不把 RC fs 字符串、rclone remote 名称或带密钥的配置当成前端 Connection 主键。
浏览与执行允许采用不同适配器，但两者必须解析到相同的存储位置与范围。
执行前分别检查所选节点对源和目标的可达性、凭据与能力。失败时不自动换节点或放宽范围。

### 旧连接迁移与本轮交付

| 旧字段或能力 | 新语义与迁移要求 |
| --- | --- |
| id、group、启用状态 | 保留稳定标识和用户组织方式；启用不自动恢复 Tab |
| endpoint、region、useSSL、pathStyle | 迁为 provider=s3 的公开配置；保持端点和寻址语义 |
| accessKeyId、accessKeySecret | 迁入受控凭据；普通配置、renderer DTO、历史和日志只持有允许公开的描述或引用 |
| bucket | 有值时保留指定桶范围；无值时不凭空固定为一个桶 |
| pathPrefix | 仅在指定桶时有定义；保留原始限制，默认位置初始化到同一范围内；不拼接两次 |
| 未指定桶但存在 pathPrefix | 标为待核对并保留原始备份；禁止猜测桶或静默扩大范围 |
| 旧 pathPrefix 首尾含斜杠 | 旧初始化与显式浏览对裁剪规则不一致；标为待核对，不自动规范化或猜测有效根 |
| readonly | 迁为配置锁定；不直接解释为后端只读或授予数据权限 |
| temporary | 保持仅会话生命周期；不导入持久配置，不承诺重启后的无人值守执行 |
| 已保存的分享连接 | 迁移配置、原有范围和锁定语义；不要求重新生成或导入分享链接 |
| MountTarget | 保持 connectionId 与原桶 / 前缀；核对迁移后的绝对位置一致 |

迁移前备份。迁移后核对连接数量、稳定 id、凭据引用、范围与挂载位置。
安全存储不可用时停止持久迁移。允许用户明确选择仅会话使用，不静默保存明文。
旧配置格式只通过适配层进入新模型，不要求一次性改写所有旧调用者。
配置中心先实现 S3 表单中的连接信息、凭据、访问范围和默认位置分区，再接入浏览与任务。
本轮不新增多协议表单或可执行插件框架。能力判断仍来自适配器与所选节点的证据，不只来自 provider 名称。

### 连接分享的分期

连接分享后置。新界面本轮不开放连接分享的创建、导入或可用按钮，不以 AT-043 作为基础发布门禁。
本轮不删除旧协议实现、不自动解析外部分享链接，也不把延后当成已实现。
已导入配置的迁移仍是当前数据保护要求。
仅会话凭据、SDK 临时访问和对象签名链接不是连接分享的同义词。本决定不自动删除或扩大这些能力。
恢复连接分享开发时，必须重新评审携密钥与不携密钥方案、节点归属、范围、配置锁定和到期语义，再执行 AT-043。
旧链接携带解密所需材料。持有完整链接相当于持有其凭据，不能称为可撤销授权。
链接到期只能阻止应用按约定接受该链接，不能撤销已经导入或提取的凭据。

### 当前接入与后续扩展边界

当前只实现 S3，以及上传下载所需的节点 local 文件端点。下表中的 POSIX 专业迁移、SMB/Samba、NFS、FTP、SFTP 和 WebDAV 为后续扩展合同，不属于当前 S3 发布门禁。不提前实现这些提供商的表单、挂载守卫或通用插件框架。

| 存储 | 浏览与传输接入 | 必须记录的身份 | 不能推定的能力 |
| --- | --- | --- | --- |
| S3 | SDK 游标浏览；rclone s3 执行 | 端点、区域、桶、前缀与凭据修订 | ETag 必为 MD5、同协议必能服务端复制 |
| POSIX | 所选 Linux/Unix 节点 local 路径 | nodeId、绝对根、运行 uid/gid、文件系统身份 | 默认保留 ACL/xattr/硬链接/稀疏布局 |
| SMB/Samba | 优先 rclone smb；显式选择时可走 OS 已挂载路径或 Windows UNC | host、port、share、subpath、账号/域和认证模式 | obscure 等于加密、支持全部 SMB 扩展或默认使用加密会话 |
| NFS | 所选节点已挂载目录，通过 rclone local 访问 | nodeId、mountpoint、export、文件系统/挂载身份、uid/gid 和只读状态 | v1.74.1 有原生 nfs 后端、目录存在证明挂载健康 |
| FTP/FTPS | 后续通过 rclone ftp 后端 | 主机、端口、路径、身份和 TLS 模式 | FTPS 等于 SFTP、断线可任意续传、证书错误可自动转明文 |
| SFTP | 后续通过 rclone sftp 后端 | SSH 主机密钥、身份、根路径和 shell 策略 | 默认已验证主机密钥、密钥路径在桌面与服务器间可通用 |
| WebDAV | 后续通过 rclone webdav 后端 | URL、vendor、身份、根路径和 TLS 策略 | 所有服务的列表、锁、ETag 和元数据能力等价 |

当前 local 端点只需明确 nodeBinding、rootBoundary 和必要的安全策略。后续扩展文件系统时再评审 accessMode、mountBinding 与 metadataPolicy。POSIX 是文件系统语义，不是一个通用远程登录协议。不得自动通过 SSH/SFTP 代替节点执行，也不得自动执行 mount、sudo 或修改系统凭据。

MountBinding 验证属于系统已挂载资源的可用性合同，区别于 MOD-08 的 rclone mount 生命周期。NFS/SMB 挂载消失时，裸目录仍可能存在。节点必须核对预期挂载来源并在关键写入阶段检查，不满足时失败关闭。仅提交前 stat 一次不能消除卸载竞态，具体防护需要 Linux 真实故障注入后确认。

远程裸 RC 的 local list/stat 不提供足够的挂载来源证明，也不能作为执行期间的挂载守卫。后续 WP-16 启用 NFS 前必须提供最小节点保护：验证 mount/export 身份，并使用经验证的稳定资源绑定或隔离执行路径，避免检查后卸载导致路径落入下层目录。轮询 mountinfo 只能用于发现变化，不能单独充当消除竞态的证明。保护不能实现时必须禁用写入，并阻断对应 NFS 发布范围。此项不阻断当前 S3 发布；完整的持久任务服务仍由 WP-15 交付。

默认不跟随符号链接，不读取 FIFO/设备文件。启用链接跟随必须检查根边界与循环。普通 copy 不承诺完整 POSIX 备份；需要保留 mode/owner、ACL、xattr、硬链接或稀疏布局的场景，先定义策略和权限，再逐项验收。跨 S3/SMB 的映射损失必须在预演可见。

### 已实现的 S3 copy 规格切片

`electron/common/storage-workbench/copy-spec.ts` 已提供 createCopyExecutionSpec。其输入是未知类型的操作草稿，以及未来由主进程服务提供的可信节点和连接快照。其输出是冻结的 CopyExecutionSpec 与 SHA-256 摘要。

当前仅接受 copy、S3/local 位置、目录或单文件选择、三种校验意图，以及允许所选节点中转的自动路线。拒绝未知字段、明文凭据字段、非 S3 后端、local↔local、sync/delete 和未验证的严格路线。前缀、桶、读写许可与连接修订按可信快照校验。凭据只记录修订引用，不进入规格。

S3 目录前缀非空时必须以斜杠结尾。重复斜杠和单文件名称中的通配字符保持原文。点路径段暂时拒绝，不进行本地路径折叠。后续 RC 转换器必须独立证明精确映射，不能将这些字段拼入 shell 命令或过滤规则。

local 校验使用所属节点的平台规则与批准词法根。Windows 明确拒绝 UNC、设备名、ADS 和隐式当前驱动器路径。目录内尚未枚举的文件仍需后续逐项检查，不能据此声明碰撞、符号链接或挂载身份已经安全。

规格模块本身不提供 IPC、RC 提交、数据库、真实 IAM 探测或 realpath 检查。DS-01 另有 specificationOnly 的有限准备 IPC。Context 不能由 renderer 授权。Runner 接入前必须完成服务所有权、路径/实例复核、秘密解析和批准绑定。当前不改变旧执行器。

## DS-03 浏览、分页与背压

拟议 BrowserService 合同：

```typescript
type ListRequest = {
  location: LocationRef
  browseNodeId: string
  requestGeneration: number
  cursor?: string
  pageSize: number
  sort: SortSpec
}

type ListPage = {
  entries: FileEntry[]
  cursor?: string
  complete: boolean
  sortScope: 'page' | 'indexedRange' | 'complete'
  enumerationMode: 'nativeCursor' | 'incrementalIndex' | 'upstreamFull'
  capabilityRevision: string
}
```

上述类型是简化的浏览字段。目标 IPC 还必须包含窗口、paneId、requestId、位置修订、连接修订和查询摘要。分支列举必须使用独立 branchGeneration。完整合同见 [详细 UI 系统设计](10-ui-system-design.md) 第 7 节。

S3 使用 SDK ContinuationToken。游标必须绑定位置、连接修订、排序和查询，不得跨面板复用。本地优先验证 fs.opendir 增量枚举。全局排序先建工作进程磁盘索引，再查询页面。

rclone v1.74.1 operations/list 不提供等价原生游标。适配器不能先把完整响应装入 renderer 再分页。普通目录可在服务端限额解析并建临时索引。超限要中止、清理并说明限制。HTTP 响应大小限制不能消除 rcd 自身在返回前的内存峰值，必须单独测量。

受控 CLI 流式枚举只在验证首条时延、内部缓存和取消后启用。它是待验证策略，不是对任意后端十万条目录的保证。

默认查询 200 行，上限 500 行。每面板数据行缓存不超过 1000，历史不超过 500。选择状态保存选择规格，不保存全部 FileEntry。图标、缩略图、HEAD 和预览具有独立并发上限及取消令牌。

## DS-04 执行规格、编译与路径策略

OperationService 校验位置、权限、节点、精确选择及能力后生成 ExecutionSpec。SpecCompiler 同时服务预演与真实执行。不得维护两套路径转换和过滤算法。

执行规格至少固定以下策略：覆盖、删除、过滤、元数据、校验、重试、限速、路线和源变化处理。默认禁止危险的忽略校验选项。界面不接受任意 rclone 参数字符串，先提供类型化白名单。

编译产物分成两个部分：可持久化的无秘密描述，以及只在提交时生成的秘密请求体。specDigest 包含凭据引用修订，不包含凭据原文。引擎实际版本和编译器版本必须记入运行。

| routePolicy | 语义 | 发布条件 |
| --- | --- | --- |
| autoOnSelectedNode | 优先服务端复制，允许已选节点中转 | 基础闭环验证通过 |
| serverSideOnly | 不允许任何文件内容经节点 | 引擎能够强制禁止 fallback，并有失败注入证据 |
| nodeRelayOnly | 强制文件内容经过已选节点 | 禁用服务端复制的精确参数通过合同验证 |

同协议、同厂商或同桶名均不是服务端复制充分条件。S3 端点、凭据、区域、权限、加密和跨配置选项都影响复制路径。禁止盲目对所有运行启用跨配置复制。

routeCandidate 是提交前推断。routeEvidence 是运行证据。缺乏逐文件证据时使用 unknown 或 mixed，不得依据“传输字节为 0”宣称后端直传。读回校验产生的流量必须单独列出。

路径约束：服务器执行任务不读取桌面 local。桌面上传至服务器不是本轮自动桥接能力。要迁移服务器可访问的 local，用户必须显式选择那个节点和目录。

## DS-05 远程提交与连接信息

远程任务可以直接携带存储配置，不要求提前执行 config/create。已有服务端 remote 引用是另一种可选来源。两种模式都要核对实际存储身份与范围。

1. JobService 固化无秘密规格并写入 preparing 运行与请求审计。
2. NodeService 验证 TLS 或受保护隧道、认证、实例与版本。
3. SecretBroker 为指定节点解析凭据。用户必须能看到接收节点。
4. Runner 生成内联 fs 配置，通过请求体提交。禁止把密钥拼入 URL 或 CLI 参数。
5. Runner 保存引擎接受证据，再订阅或轮询结果。
6. 响应丢失时进入 reconciling，不直接重发写操作。

固定版本 RC 内联参数是字符串到字符串的对象。以下只是受信进程内展开后的示意，不能直接落库或输出到日志：

```json
{
  "srcFs": {
    "type": "s3",
    "provider": "Other",
    "endpoint": "https://source.example.invalid",
    "access_key_id": "<运行时解析>",
    "secret_access_key": "<运行时解析>",
    "_root": "source-bucket/prefix"
  },
  "dstFs": {
    "type": "s3",
    "provider": "Other",
    "endpoint": "https://destination.example.invalid",
    "access_key_id": "<运行时解析>",
    "secret_access_key": "<运行时解析>",
    "_root": "destination-bucket/prefix"
  },
  "_async": true
}
```

具体 RC 方法需要不同的其他字段。同步目录与精确文件复制不能共用未经验证的 payload。_config、_filter、分组统计和取消隔离必须由 WP-02 对固定版本验证；不得通过修改全局 options 来模拟并发运行私有配置。

裸 RC 的 jobId 只在对应实例及保留期内使用。客户端 requestId 不能让原生 RC 自动获得持久幂等。响应丢失且无法核对时，运行必须保持 unknown，由用户检查存储结果。

裸 RC 若不能提供可靠启动实例标识，适配器必须使用经验证的保守探测策略。地址和版本相同不能证明进程未重启。无法排除实例变化时按 unknown 核对，不生成伪稳定 instanceId 掩盖不确定性。

托管节点必须在启动执行前持久接受 requestId。相同 requestId 和相同摘要返回同一运行；摘要不同必须拒绝。持久请求去重仍不能保证外部存储副作用恰好一次。

节点必须按身份、路径根和方法限制访问。TLS 只保护传输，不保护凭据免于被节点管理员读取。内联凭据可能留在 rclone 内存或 fs 缓存中；不能承诺提交后立即从内存抹除。关闭不必要的管理 API，按可信节点设计凭据撤销与轮换。

如受控 CLI 需要临时配置文件，必须限制为当前执行身份可读，记录句柄而非内容，并在结束、取消和启动清理时回收。临时配置不得放入普通日志、预演附件、共享目录或可被打包的崩溃材料。具体后端支持的 stdin 配置方式应先验证，不假定通用可用。

## DS-06 状态机与预演批准

```text
JobRun:
preparing → queued → submitting → running → succeeded / partial / failed
                              └→ reconciling → running / 终态 / unknown
running → cancelling → cancelled / partial / failed / succeeded

PreviewPlan:
generating → complete / incomplete / failed
complete → approved / stale / expired
approved → consumed / stale / expired
```

断连是连接状态，不是运行终态。unknown 表示缺少执行证据，不是“失败可安全重试”。取消与完成竞态必须保留引擎最终结果。取消成功不撤销已经复制或删除的内容。

成功必须有执行结束证据且无未处理错误。已知成功和失败并存用 partial。无法判定的结果必须保留 completeness 缺口。合法全部跳过也可以成功，但必须有完整枚举与结束证据，不能用零传输推断。

计划绑定 specDigest、连接及能力修订、节点、枚举清单与有效期。拟议默认有效期为 15 分钟，G0 可调整。批准发生后修改任何影响副作用的字段，必须重新预演。

顶部源 Tab 变化必须使工作台待提交预演失效。独立 TaskDraft 不跟随该变化。已提交 JobRun 不读取活动 Tab。UI 代次只辅助失效。服务仍须核对权威规格摘要及引用修订。

危险操作不能只依赖统计摘要。执行前核对关键身份、范围与变化。没有后端原子条件保护时，不能声称消除了检查与执行之间的竞态。严格删除可采用计划白名单逐项执行，但不能把白名单重新扩成目录 purge。

重试创建新运行。copy 可根据比较策略跳过已完成文件。sync、move、delete 必须重新检查批准范围与必要的预演。不得把失败文件的父目录作为重试删除范围。

## DS-07 持久化、进度与审计

继续使用 SQLite，但采用显式 schema migration。拟议数据表：

| 表 | 索引与用途 |
| --- | --- |
| connections、execution_nodes | 主键与修订；秘密只存受控引用 |
| job_definitions、job_runs | 定义修订；运行按状态/更新时间/id 与节点/时间/id 建索引 |
| execution_specs、run_stages | 不可变规格引用/摘要与 schema；runId/阶段顺序及 requestId 唯一，分阶段恢复传输/校验/删除 |
| transfer_presets | 模板白名单、可选位置引用及 revision；按名称 / id 分页，更新检测修订冲突，不触发运行 |
| preview_plans、approval_records | 摘要、完整性、到期与批准人 |
| run_items | runId/status/itemId 复合索引；逐项唯一键；保留恢复所需结果，不因关闭业务台账删除 |
| ledger_items | 可选业务明细；按 runId/itemId/attemptId/sequence 去重，独立额度、保留与完整性；不能替代审计 |
| audit_events | runId/sequence 唯一；时间/eventId 索引 |
| submission_intents | requestId 唯一；提交阶段、实例与核对信息 |
| selection_manifests、listing_indexes | 磁盘清单与枚举临时索引，含限额与到期清理 |
| migration_map、schema_migrations | 旧表主键到新记录映射、校验值与迁移版本 |

终态状态、计数和应用审计在一个数据库事务提交。外部存储写入不在这个事务中。崩溃恢复必须核对，不能用数据库事务包装宣称远端原子提交。

历史采用稳定排序的 keyset 游标。页切换不扫描全部历史。计数由运行增量维护，并通过离线校验纠偏。UI 不自行回写事实。进度先在服务合并，默认最多 5Hz 推送；终态立即发送，不丢失。

2026-11-10 持久化切片：DurableCopyStore 在独立 worker_threads 入口中验证初始 schema、批准记录存储、原子 queued 接受及有界查询。Windows / Electron 30.5.1 已验证原生模块加载和进程终止后记录回读。当前只有单 transfer 阶段与 notSubmitted；不提供领取或执行。可信批准夹具不替代预演服务。应用接线、打包、旧库迁移、十万条性能与其他平台仍待验证，不据此完成 DS-07 全部合同。

推送包含 runId、sequence 和字段增量。客户端发现序列缺口时请求快照。大量活跃运行也必须分页订阅，不能因为“不是历史”就无限常驻。

裸 RC 无法提供的逐文件详情不得编造。安全操作依赖的完整结果必须先由结构化日志或托管节点验证可获取。否则入口保持禁用，运行标明证据缺口。

审计记录接受、批准、提交、恢复核对、取消、终态、迁移与清理。清理保留独立事件和操作者。保留期由服务执行，不是 UI 隐藏。日志导出先结构化脱敏，再输出。

托管节点是远程运行事实的所有者。桌面保存镜像及同步游标，断开后不接管执行。调度只在一个所有者运行，跨时区、夏令时、错过与重叠策略必须显式保存。

## DS-08 下载一致性与续传

### 8.1 统一策略

新上传、下载与存储迁移全部走 rclone Runner。SDK 浏览、HEAD、签名读取和预览读取不是第二套传输执行器。旧 SDK 下载只允许迁移期排空与经过控制的版本回退。

验收对象是用户结果，不是 SDK 内部算法。不能因为 rclone 未逐行采用旧代码的 IfMatch/Content-Range 检查，就推断它没有一致性方案。也不能因为它支持重试和 Range，就宣称任意后端均支持跨进程字节续传。

### 8.2 校验层级

| 层级 | 方案 | 明确边界 |
| --- | --- | --- |
| 传输前比较 | 默认大小/时间；按需选择 --checksum | --checksum 主要改变跳过比较；无共同哈希时不能据此宣称内容相同 |
| 传输完整性 | rclone 默认传后大小和可用哈希检查，保留临时文件与最终命名保护 | 不同后端哈希不同；ETag 尤其 multipart/KMS 场景不等于 MD5 |
| 强内容校验 | 有共同可信哈希则 check；否则经用户批准 check --download 读回 | 产生额外读取、节点流量与费用，不属于零内容流量直传 |
| 源身份稳定 | 尽可能固定版本；核对读取前后的版本、指纹及引擎结果 | 当前版本 S3 Open 使用已取得的 versionID，但不代表普通 copy 总是固定了版本 |

强一致性要求无法满足时，拒绝执行该策略或清楚标记未校验，不得报告 verified。源变化要报冲突或失败并按新源重新预演，不得把不同版本内容拼成成功文件。单次传后 check 不能证明整个目录是同一时间点快照。

v1.74.1 S3 Open 默认代码不能作为自动具备旧 SDK IfMatch 全部语义的证据。固定版本验证需覆盖源同大小覆盖、版本开启/关闭、Range 被忽略和条件不满足等情况。确认缺口后先评估 rclone 配置、版本固定或受控引擎升级，不默认恢复 SDK 双轨。

### 8.3 恢复层级

| 层级 | 目标与已有机制 | 必须验证的限制 |
| --- | --- | --- |
| R1 任务级恢复 | 重跑 copy，按策略跳过已完成文件 | 不是对每个文件从断点继续；新运行保留原运行关联 |
| R2 同进程瞬断恢复 | rclone ReOpen 在读取失败后按 offset 重开；分块操作可独立重试 | 依赖源支持范围及目标写入方式；不能假定所有网络错误都可恢复 |
| R3 跨进程字节恢复 | 只对已验证的后端、引擎版本和持久状态开放 | v1.74.1 的普通 copy 与 .partial 命名本身不构成通用保证 |

默认失败处理可以删除 .partial。--partial-suffix 是临时命名策略，不是保留断点的开关。--inplace 会改变最终路径可见性，也不是跨重启续传开关。S3 multipart 不等于可以由另一个进程自动接管 uploadId。

本地下载默认保留“完成前不替换原成品”的结果要求。部分内容不得被错误判成已完成文件。失败、取消、磁盘满和进程终止分别核对残留与清理。应用恢复前先检查源身份，禁止把旧 SDK 临时文件交给 rclone 猜测续写。

基础发布要求 R1 和已支持范围的 R2 通过。R3 必须逐组合建立能力证据，未验证时界面明确写“重试会重传未完成文件”。如果产品决定 R3 是某个大文件场景的必要条件，该场景必须阻断发布直至验证，不以 SDK 兜底掩盖缺口。

### 8.4 固定版本依据

- [rclone v1.74.1 使用说明](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/docs.md)：checksum、ignore-checksum、retries、inplace、partial-suffix 与多线程。
- [读取中断重开](https://github.com/rclone/rclone/blob/v1.74.1/fs/operations/reopen.go)：读取 offset 与 Range 重开。
- [多线程复制](https://github.com/rclone/rclone/blob/v1.74.1/fs/operations/multithread.go)：分块写入、失败与清理。
- [S3 后端](https://github.com/rclone/rclone/blob/v1.74.1/backend/s3/s3.go)：Object.Open、versionID、Range 与 multipart。
- [内容检查](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/commands/rclone_check.md)：check 与 --download。

这些是源码与文档证据，不是本项目的运行通过证据。

## DS-09 挂载与预览隔离

MountService 保留现有独立 mount 生命周期需求，但不照搬无归属清盘、弱进程认领或内部缓存删除；退役遵守 DS-11。挂载不与传输 rcd 共用可重启进程。挂载记录绑定节点、位置、rclone 版本和缓存根。停止、升级及退出前检查脏缓存，拒绝静默清理。

JobService 发出带 LocationRef 的变更事件。BrowserService 失效相关缓存。MountService 仅刷新匹配 VFS。刷新失败记录独立事件，可人工重试。

PreviewService 签发随机不可猜句柄，绑定调用窗口、位置、允许动作、有效期与大小限制。读取走 loopback 受限资源服务或受限 IPC 流。禁止把任意本机路径、原始签名 URL 或密钥当作渲染层权限。

播放器启动参数与日志必须脱敏。Range 代理需要验证请求范围和上游响应。窗口关闭、句柄过期及连接删除后撤销句柄并清理缓存。文本保存走冲突检测和统一操作服务。

## DS-10 安全、迁移与发布

SecretStore 使用系统保护能力，失败时拒绝持久化。旧明文数据必须提示迁移，迁移日志不能含原文。会话秘密在退出后不可用于计划重启，不得偷偷持久化。

RC 默认 loopback 绑定并启用认证。远程要求 TLS 证书校验或受保护隧道。托管节点限制本地根目录、允许的存储和操作；UI 禁用不是权限边界。禁止新日志原样打印 RC payload、连接串、签名 URL 或完整播放器 args。

迁移采用锁和 schema 版本。先备份数据库、连接与设置，再按批次迁移。迁移必须能重入且不重复导入。旧 localStorage 审计保留 legacy 来源，不能提升为可信执行证据。

切换时旧执行器不再接受新任务，先排空或确认停止，再启用新所有者。旧未决写操作只核对，不自动复制为新队列。SDK partial/multipart 状态不跨引擎继承。

回退要先停止新提交并排空或确认停止新运行。旧版本只恢复兼容备份，不打开无法识别的新 schema。远程已接受任务仍须保留节点运行记录和人工核对清单，不能因回退桌面而当作不存在。

连接分享按 DS-02 后置，不阻断当前发布。已导入连接仍保留配置锁定、范围和凭据迁移要求。后续恢复链接功能时必须说明凭据携带风险，以及过期不撤销已导入凭据。平台发布清单分别列出浏览、传输、驱动、挂载和预览，不以 Windows 证据替代其他平台。

## DS-11 平台发现与可靠性减法

详见 [平台审计与替代合同](08-reliability-and-simplification.md)。关联 REQ-050、REQ-051、REQ-052、REQ-057；WP-19；AT-070 至 AT-075、AT-085。本节是目标设计，不表示 RootDiscoveryService 或新挂载所有权已实现。

平台发现、内容列举、容量、挂载归属是不同事实。主进程控制发现所有权，必要平台调用在有界工作环境执行，renderer 不扫描根目录。发现返回节点、平台、generation、来源、时间、完整性及明确错误。失败不成为空闲盘符，晚到结果不得覆盖新状态。

Windows 原生接口只负责已声明作用域的发现，不负责判断挂载归属。rclone 的 operations/list 和 mount/listmounts 不替代操作系统全部根发现。远程能力缺失时仅展示该节点的明确授权路径，禁止桌面数据替代。

MountService 绑定本应用启动的实例、进程身份和目标。PID、名称或端口单独不构成证据。身份不明时不发 core/quit、不杀进程、不清映射。内部 VFS 磁盘布局不作为应用可直接修改的 API。未上传数据状态未知时不做破坏性缓存清理。

错误解析必须按方法合同区分请求接受、缓存失效和内容验证。无效 JSON、未知实例和超时保留失败或 unknown。保留有截止时间的轮询与明确平台适配，删除固定延迟后宣称成功和无范围猜测修复。

发现与挂载能力替换通过后，两个旧页面迁移到同一服务，删除旧决策入口，不保留双所有者。回退停用受影响能力或展示明确路径，不恢复无归属清盘、明文持久化或猜测成功。

原生接入优先采用成熟接口和窄适配。当前不因 rcloneView 使用 Flutter/Dart 而迁移界面框架。可靠性不足时先收敛自动选盘、自动修复、旧实例接管或即时 Explorer 刷新等便利能力。手动入口仍需独立安全校验；无法验证时必须关闭，不能以用户自担风险继续执行。核心范围只能经明确变更调整。

## DS-12 v0.4 工作台详细合同

详细设计见 [10-ui-system-design.md](10-ui-system-design.md)。本文的简化模型以该文件的会话归属说明为补充。

- WorkspaceSession 持有源 Tab。每个 Tab 引用一个源 PaneSession。
- 目标使用独立 PaneSession。顶部 Tab 不更换目标。
- StorageView 组合本侧目录树与内容。StorageView 不持有领域状态副本。
- focusedSide 只决定本侧键盘焦点。全局文件工具栏固定作用于源。
- 浏览请求使用完整请求戳。取消不替代代次检查。
- TaskDraft 固定创建时快照。JobRun 固定提交时规格。
- 当前编译器不支持的参数必须阻止预演。禁止静默丢弃参数。
- 同连接允许多个源 Tab。tabId 和 paneId 必须独立。禁止以 connectionId 合并会话。
- 重启不恢复工作区或未保存草稿。已保存任务、预设和运行事实继续持久化。

关联 REQ-004、REQ-053、REQ-054、REQ-055、REQ-056。
验收 AT-076、AT-077、AT-078、AT-079、AT-080、AT-081、AT-082、AT-083、AT-084。
实施归属 WP-07、WP-10、WP-11。

## DS-13 持久临时任务与生产传输策略

详细合同见 [11-durable-transfers-and-sync-policies.md](11-durable-transfers-and-sync-policies.md)。关联 REQ-058 至 REQ-063、ADR-23、WP-20，验收 AT-086 至 AT-098。

- 临时传输在持久事务中接受为 JobRun，不强制创建 JobDefinition。批准消费、规格引用、提交意图和审计关联提交。
- 客户端提交去重不等于远端副作用恰好一次。重启核对实例和提交证据；未知写操作不重发。queued 也不能绕过过期批准。
- 复用唯一 JobService、状态机、数据库与恢复清单。TransferDrawer 和任务中心共用 runId，不新增执行器。
- 类型化场景分离操作、过滤、比较、同名、路线与校验。新的独立校验及台账要求需要版本化规格，不能改变 schemaVersion=1 字段含义。
- 强校验按范围记录结论与覆盖，可能需要额外读回。校验未完成时不报告全部成功。安全删源不能只依赖原生 move 已返回。
- 多阶段复用 RunStage 保存独立提交号及引擎关系。恢复不能将校验中断当成复制未执行，不能将删源响应丢失当成可重发。
- 必需运行/审计与可选业务台账分层。off/failures/full、完整性、容量失败和导出各有合同；关闭台账不降低恢复与删除安全。
- 同节点重叠写范围需冲突保护；裸 RC 外部任务及跨节点独立客户端锁仍有明确边界。

本文新增目标模型尚未在生产实现。仍按 S3/local、裸 RC 与托管节点分别验收，不扩展协议范围。

## DS-14 本机 CDP 与 MCP 适配边界

本机诊断增量见 [12-cdp-and-mcp-diagnostics.md](12-cdp-and-mcp-diagnostics.md)。CDP 在主进程启动期配置。MCP 后续通过独立适配层访问 CDP 与业务服务。该增量不改变任务执行合同。

## DS-15 跨进程可观测性、metrics 与 quota

详细合同见 [15-observability-metrics-and-quota.md](15-observability-metrics-and-quota.md)。
主进程汇总脱敏请求与错误，不依赖 renderer DevTools 观察 Node HTTP。
指标必须绑定执行所有者、实例和统计范围。配额必须绑定提供商能力与实际查询范围。
诊断与 CDP 独立启用。诊断丢弃不能影响运行终态与审计可靠性。
此设计必须随浏览和执行接线实施。当前 transport 抽取不表示诊断服务已实现。

## DS-16 S3 高级配置与独立凭据

详细合同见 [16-s3-configuration-and-credentials.md](16-s3-configuration-and-credentials.md)。
持久文件 schema v2 已分离静态凭据实体，当前连接公共模型仍是 schema v1。
目标连接 schema v2 再分离供应商和高级配置，独立凭据实体使用 safeStorage。
主进程负责引用校验、原子轮换、受限删除和 v1 仓库迁移。
SDK 与 rclone 按有效配置确定能力。缺失映射不得以保存成功掩盖。
当前主进程可迁移 v1 仓库，并兼容旧保存请求。新版 UI 和运行服务尚未接入这些能力。

## 参考与外部产品证据

- [RcloneView 执行与任务管理](https://rcloneview.com/support/howto/rcloneview-basic/execute-manage-job)：作为工作流参考。
- [RcloneView 调度](https://rcloneview.com/support/howto/rcloneview-advanced/job-scheduling-and-execution)：作为任务所有权和无人值守场景参考。
- [固定版本 RC 内联配置](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/rc.md#specifying-remotes-to-work-on)：作为参数依据。
- [固定版本 RC 列表](https://github.com/rclone/rclone/blob/v1.74.1/fs/operations/rc.go)：作为全量返回边界依据。
- [固定版本复制逻辑](https://github.com/rclone/rclone/blob/v1.74.1/fs/operations/copy.go)：作为服务端复制选择依据。
- [固定版本 SMB 接入](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/smb.md)：分享路径、账号/域、obscure 与 OS 路径接入边界。
- [固定版本 local 接入](https://github.com/rclone/rclone/blob/v1.74.1/docs/content/local.md)：链接策略、节点路径与可用元数据。NFS 接入还须满足本文的节点保护合同。

RcloneView 的界面行为不证明它的内部数据库、任务服务、虚拟列表或前端技术栈。本规范不把无法独立确认的闭源实现当作事实。BucketView 的保留与替换以现有代码和本规范验收为准。
