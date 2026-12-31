# 现状、保留清单与兼容取舍

版本：0.11。日期：2026-11-11。状态：拆分连接配置与浏览位置，连接分享后置；S3 优先及可靠性规则不变。

## 1. 判定方式

“保留”表示保留用户能力或正确性保障，不表示源文件不能拆分。“替换”表示最终替换责任实现，不表示立即删除旧路径。“退役”只能在兼容门禁通过后进行。

### BL-01 应用技术与构建

证据：`package.json`，`vite.config.ts`，`.github/workflows/ci.yml`。

当前采用 Electron 30.5.1、Vue 3、TypeScript、Vite、Ant Design Vue 和 AWS SDK。CI 安装依赖后执行应用构建。本次没有发现独立行为测试套件。

处置：保留技术栈。新增行为、集成和性能测试。不要将现有构建成功解释为迁移正确性证明。

### BL-02 S3 浏览与分页

证据：`electron/preload/storage/s3.ts:613` 的 listObjects，`:641` 的 _listObjectsInBucket。

当前使用 ListObjectsV2、Delimiter、MaxKeys=1000 和 ContinuationToken。连接可以限制桶和前缀。

处置：保留 SDK 和原生游标。将调用包装成显式位置请求。不要因为统一 UI 而删除分页能力。

### BL-03 浏览上下文

证据：`electron/preload/index.ts:69` 的 minio 实例，`src/views/FileManage.vue:1243` 的 applyStorageContext。

当前浏览实例通过 changeConfig 和 setTarget 改变活动上下文。界面主要围绕活动连接组织。

处置：替换全局隐式上下文。每次调用携带不可变位置。双面板不能直接复制当前页面两次。

### BL-04 上传执行

证据：`electron/preload/storage/s3.ts:530` 的 putObject。

当前使用 multipart Upload、Content-Type 推断和 CRC32C 选项。当前 worker 每次创建独立 Storage 实例。

处置：保留元数据和并发隔离要求。逐步用 rclone 执行新传输。SDK 活跃上传先排空。不要把 multipart 会话当作可跨引擎恢复的状态。

### BL-05 下载正确性

证据：`electron/preload/storage/s3.ts:189` 的 getObject。

当前下载处理临时文件、Range、VersionId 或 IfMatch、Content-Range 校验及完成后改名。实现包含对远端变化和本地残留的检查。

处置：保留用户可见的正确性要求，下载执行统一迁入 rclone。rclone 已有校验、临时文件保护、重试和读取中断重开机制。不要求复刻 SDK 的 Range/IfMatch 实现。按完整性、源变化和恢复场景建立结果级测试。旧 SDK 下载仅用于切换期排空与发布回退，不作为新架构的常驻兼容下载器。特定后端未通过要求时，应限制能力或阻断该发布。新增 SDK 例外必须另行批准。

### BL-06 对象写操作

证据：`electron/preload/storage/s3.ts:684` 的 deleteObject，`:719` 的 deleteDirectory。

当前删除请求按 1000 个对象分组。目录删除在截断时递归处理。检查到的代码未判断每个 DeleteObjects 响应中的 Errors。递归调用的失败结果也未传回外层。

处置：将结果判定列为阻断风险。后续统一操作服务必须保存逐项结果。不要复制现有“HTTP 请求结束即全部成功”的处理方式。本次不修复运行代码。

### BL-07 S3 内容与目录语义

证据：`electron/preload/storage/s3.ts:750` 的 signObject，`:769` 的 createDirectory，`:784` 的 headObject。

当前支持签名读取、响应 Content-Type、对象信息和 `__XLDIR__` 目录标记。不能推定当前已有完整 ACL、版本、标签和生命周期管理界面。

处置：保留已存在能力。对目录标记、真实同名文件和空前缀建立兼容夹具。专业能力按实际实现列入回归。

### BL-08 持久传输队列

证据：`electron/preload/storage/PersistentQueue.ts` 的 open、hydrateQueue 和 recoverInterrupted。

当前 SQLite 含待执行、失败、成功与传输快照。存在历史拼写表名 `queue_succeded`。队列启动会恢复待处理工作。

处置：保留旧数据读取能力。用显式迁移建立定义、运行和文件结果。不要直接重命名旧表或让新旧执行器共同消费。

### BL-09 传输记录与 UI

证据：`src/store/transfer.ts:76` 的 loadFromStorage，`src/views/TransferDrawer.vue:215` 的 transferListEntries。

当前启动按批读取全部历史。抽屉已有固定行高虚拟窗口，但排序输入仍是全量记录。多个计数扫描 queue。

处置：保留传输入口和有效虚拟化经验。退役全历史响应式常驻方案。将记录查询与活跃索引分开。

### BL-10 高频进度

证据：`src/views/FileManage.vue:3772` 的 applyTransferProgressPatch。

当前函数先直接修改响应式记录，再安排 rAF 合并。它没有完全阻止即时写入。

处置：替换为执行服务合并增量。终态即时送达。不要只添加另一个节流层。

### BL-11 目录瀑布流

证据：`src/views/ObjectTable.vue:362` 的 visibleSource，`:400` 的 waterfallLimit。

瀑布模式持续扩大从第 0 行开始的切片。普通分页模式只展示当前页。

处置：保留分页选择。将瀑布模式替换为真正有界虚拟窗口。不要将累计加载误称为虚拟滚动。

### BL-12 累计目录处理

证据：`src/views/FileManage.vue:3544` 的 applyListResult，`:3617` 的 fetchPage。

当前先显示首批数据，再继续请求后续页。中间刷新会复制和排序累计数据。已有旧请求归属检查和取消机制。

处置：保留过期结果保护。将枚举、排序和页面缓存移入浏览服务。用户界面不得默认取完所有页。

### BL-13 本地文件选择

证据：`electron/preload/index.ts:43` 的 deepLoopTraversal。

当前本地文件处理主要服务上传选择和递归收集。递归收集先形成文件数组。它不是独立本地 Explorer 面板。

处置：保留选择器入口。新增本地浏览器。大目录传输采用流式清单和批量入库。

### BL-14 挂载生命周期

证据：`electron/preload/storage/fuse.ts` 的 targetLocks、getMountStatus、mount、umount 和 VFS 方法。

当前已使用独立 rclone mount 进程。实现包含目标锁、进程归属处理、缓存刷新和系统盘符清理。RC 当前使用环回地址和 no-auth。

处置：保留独立生命周期、目标锁和待上传缓存保护。增加受保护控制接口。不要将挂载并入可随时重启的传输进程。保留功能不表示保留强制清盘、弱进程归属或直接删除内部缓存的代码，退役边界见 BL-24 与 DS-11。

### BL-15 退出行为

证据：`electron/main/index.ts:832` 的 before-quit，`src/store/setting.ts` 的 closeBehavior。

当前区分隐藏和退出。真正退出会枚举挂载并尝试卸载。

处置：保留用户选择。新系统分别处理本地运行、远程运行和待上传缓存。退出桌面不得顺带终止远程任务。

### BL-16 内容预览

证据：`electron/common/preview.ts`，`src/preview/PreviewApp.vue`，`src/views/components/office/`，`electron/common/mpv-player.ts`。

当前具备图片、视频、音频、PDF、Office、3D、文本及独立预览窗口。预览载荷主要使用 URL。文本保存与原窗口交互。

处置：保留渲染组件和主题。将资源读取改成可替换句柄。未保存文本的关闭确认必须保留。

### BL-17 凭据保存

证据：`electron/common/secret-crypto.ts:9` 的 encryptSecret，`src/store/config.ts` 的 serializer。

当前调用 safeStorage。加密不可用或异常时，encryptSecret 可以返回原文。配置兼容回退路径需要专项检查。

处置：不得沿用“加密失败仍持久保存”的默认语义。新设计失败关闭。允许用户明确选择仅会话使用。

### BL-18 临时与只读连接

证据：`electron/preload/types.d.ts:67` 的 Connection，`electron/common/connection-share.ts`，`sdk/README.md`。

readonly 的现有语义主要限制查看和编辑连接。temporary 表示会话配置。链接持有者可取得链接携带的凭据。过期不能撤销已经导入的凭据。

处置：连接分享的生成、导入和新界面入口后置，不作为本轮发布门禁。不删除旧版本协议代码或已导入配置。已持久保存的分享连接纳入普通配置迁移，并保留配置锁定和原有范围。temporary 连接仍只在会话内使用，不迁移到持久配置。拆开配置锁定与数据权限。不得将 UI 只读宣称为存储 IAM。

#### 本轮连接模型取舍

保留 Connection 作为用户可命名、分组和复用的存储入口。替换旧 Connection 中混合的 S3 配置、凭据、位置与 UI 状态。具体合同见 DS-02 的连接模型重设计。
连接配置使用提供商区分字段。S3 的 bucket 和 pathPrefix 不升级为所有提供商的必填字段。
访问范围、默认打开位置和当前浏览位置必须分别建模。旧 bucket / pathPrefix 声明为范围限制，因此迁移不得只把它们当成默认目录。
同连接多 Tab、任务位置快照和挂载目标必须分别持有位置。不再通过全局 setTarget 改写其他使用者的位置。
当前只交付 S3 与所需 local 端点。不提前开发其他提供商表单、通用插件系统或分享服务。
连接分享后置不等于退役仅会话凭据，也不自动取消对象签名链接或 SDK 临时访问协议。这些能力需要独立处理。

### BL-19 审计与日志

证据：`src/store/audit.ts`，`src/views/AuditLogModal.vue`，`electron/common/logger.ts`。

当前审计由前端写入 localStorage，默认保留 90 天。日志、审计和传输历史没有统一运行关联。

处置：保留查询体验。新增服务端生成的审计。旧数据标记 legacy，不补造成功结果。

### BL-20 日志敏感性

证据：`electron/common/mpv-player.ts:126` 将 URL 放入 args，`:128` 记录 args。

签名资源 URL 可能进入日志。此项是静态风险，不表示已经读取或发现用户秘密。

处置：日志入口必须结构化脱敏。远程 RC 请求和错误回显也必须脱敏。

### BL-21 Electron 权限与 IPC

证据：`electron/main/index.ts:405`，`electron/preload/index.ts` 的 contextBridge 暴露项。

主窗口使用 nodeIntegration=true、sandbox=false 和 contextIsolation=true。preload 使用 @electron/remote，并暴露多类操作。

处置：先建立受限 IPC，再缩小窗口权限。直接关闭这些选项可能破坏现有功能。禁止以现状为模板增加任意 RC 或命令执行能力。

### BL-22 设置、插件与更新

证据：`src/views/settings/`，`electron/common/plugins/manager.ts`，`electron/common/rclone-bin.ts`，`electron/main/updater.ts`。

当前包含连接、系统、插件、主题和日志设置。插件管理 rclone、WinFsp、mpv。应用更新验证 SHA-512 和大小。rclone 固定版本为 1.74.1。

处置：保留用户能力。新增节点和路径策略设置。应用资产校验不等于所有插件资产都已完成同等验证。

### BL-23 RC 与远程能力证据

依据：rclone v1.74.1 的 rc.md、operations/rc.go、operations/copy.go、backend/s3/s3.go。

RC 支持内联 fs 配置。operations/list 汇总整个目录后返回。服务端复制有后端和配置条件。源码支持不等于本项目已完成运行集成。

处置：将这些接口加入合同验证。不要编造 RC 分页或永久历史保证。

### BL-24 平台补丁链与错误伪装

证据：electron/preload/drivelist、electron/preload/index.ts 的 availableDriveLetters、fuse.ts 的 cleanupGhostDrive、isManagedRcloneProcess、killStaleProcess、rcResponseHasError 和 deleteVfsDiskCache。静态审计另检查凭据、队列和插件回退。

盘符实现经历 WMIC、PowerShell/CIM、原生 API 的变更，但同步 A-Z 扫描与 net use 文本回退仍并存。两个页面使用不同组合。发现失败可变成空列表。挂载还有无归属映射清理、弱进程身份、内部 VFS 文件删除和错误响应伪装成功的风险。

9 项既有模式已用隔离替身复现，报告状态为 knownIssuesConfirmed，不是整改通过。没有执行真实清盘、杀进程或缓存删除。详见 [减法审计](08-reliability-and-simplification.md)。

处置：增加 WP-19。先建立错误与所有权合同，再删除重复决策和无归属副作用。原生 API 与必要平台适配可保留，不新增猜测兜底。生产旧实现尚未替换，当前风险不能标记关闭。

## 2. 取舍记录

| 决策 | 选择 | 被否决的选择 | 兼容条件 |
| --- | --- | --- | --- |
| ADR-01 技术栈 | 保留 Electron/Vue | 因卡顿重写 Flutter | 必须改数据流并建立基准 |
| ADR-02 浏览引擎 | S3 SDK 优先，能力级 rclone 适配 | 全部浏览改 RC | 不损失 S3 游标和预览 |
| ADR-03 执行引擎 | 新传输逐步转 rclone | 同时保留两套新任务调度 | 旧 SDK 运行先排空 |
| ADR-04 凭据提交 | 默认支持内联配置 | 强制先建服务端 remote | 用户选择可信节点，秘密不进历史 |
| ADR-05 运行位置 | 显式 executionNodeId | 服务器失败时退回桌面 | 改节点需新预演与确认 |
| ADR-06 复制路径 | 允许所选节点中转的自动策略 | 同为 S3 就强制直传 | 严格路径模式先验证后开放 |
| ADR-07 任务模型 | 定义、运行、计划、文件结果分开 | 一个文件永远等于一个顶层任务 | 单文件仍可独立提交 |
| ADR-08 双面板 | 不可变上下文和独立会话 | 两份共享全局状态的 FileManage | 原导航和选择能力回归 |
| ADR-09 挂载 | 独立生命周期 | 与传输共用可重启进程 | 待上传缓存受保护 |
| ADR-10 审计 | 执行服务产生事件 | UI 点击推断结果 | legacy 事件保留来源 |
| ADR-11 大目录 | 原生分页或经验证枚举策略 | 给全量 RC 响应套 UI 分页 | 披露上游全量边界 |
| ADR-12 远程模式 | 裸 RC 与托管节点分别标识 | 宣称裸 rcd 永久可靠 | UI 明示结果保留与恢复范围 |
| ADR-13 安全保存 | 加密不可用则拒绝持久化 | 静默保存明文 | 提供仅会话选项和旧数据迁移 |
| ADR-14 只读含义 | 配置锁定和数据权限分开 | 将 readonly 当作 IAM | 旧链接默认语义不变 |
| ADR-15 危险操作 | 分阶段纳入操作服务 | 原地保留绕过预演的新写入口 | 切换按入口互斥，逐项判定错误 |
| ADR-16 下载统一 | 新下载采用 rclone，按结果验证一致性与恢复 | 因 SDK 已有实现而长期保留双下载器 | 旧运行排空，缺口限制或阻断发布，例外另审；禁止跨引擎续接状态 |
| ADR-17 多存储规划 | 保留 POSIX、SMB/Samba、已挂载 NFS 的后续扩展规划 | 优先 WebDAV，或将 POSIX 当远程登录协议 | 原首批范围由 ADR-19 调整；后续逐类验收 |
| ADR-18 NFS 写入保护 | 后续启用 NFS 时验证挂载来源并保护执行路径 | 裸 RC stat 成功就宣称挂载有效 | 属于 WP-16 后置门禁，不阻断当前 S3 发布；启用前不得降低保护要求 |
| ADR-19 S3 优先 | 当前只交付 S3 与上传下载所需 local 端点 | 将多协议接入与 NFS 保护作为 S3 首发依赖 | 本机/远程执行、预演、任务、审计、预览与性能要求保留；其他存储另行排期 |
| ADR-20 协议基准 | 后续以固定 rclone 版本评估 SMB/Samba、NFS、FTP、SFTP、WebDAV | 自行并行维护协议传输器，或按后端名称宣称完整支持 | 先核对引擎能力与安全边界，再逐协议真实验收；NFS 当前走已挂载 local，仍不阻断 S3 |
| ADR-21 可靠性减法 | 一个事实一个所有者；显式失败；由引擎处理受支持副作用，保留必要原生发现 | 多套探测投票、无限回退、以空结果伪装失败、无归属强制修复 | 故障夹具先固定，替代合同通过后删除旧链；回退停用能力，不恢复危险路径 |
| ADR-22 可靠性优先 | 使用成熟接口与窄平台适配；不能验证可靠时收敛或停用特性 | 为便利功能堆叠补丁，或把迁移 Flutter 当作归属与竞态问题的修复 | 人工入口仍须验证安全条件；核心范围变更需明确批准，否则阻断发布；不降低完整性与性能门槛 |
| ADR-23 持久临时任务与分层证据 | 一次性传输持久创建 JobRun，共用任务中心；比较与校验分开，逐文件业务台账可选 | 临时操作只存 UI、重启直接重发、另建队列、关闭台账即关闭审计、日志动作当成功回执 | 未保存草稿仍不恢复；先核对后重试；基础审计/恢复不可关闭；危险场景与强校验逐组合验证；详细合同见 11-durable-transfers-and-sync-policies.md |
| ADR-24 S3 高级配置与独立凭据 | 按固定版本目录提供供应商与折叠高级项；配置中心管理独立加密凭据，连接固定引用秘密修订 | 只保留四个基础字段、每连接复制秘密、切换供应商覆盖用户设置、轮换静默修改全部连接 | SDK 与 rclone 按有效配置检查能力；未映射字段不启用；引用和租约阻止删除；轮换原子提交；详细合同见 16-s3-configuration-and-credentials.md |
| ADR-25 默认配置锁、受控解锁与单文件历史 | `configLocked` 默认开启且只保护配置修改，数据只读独立为 `dataReadOnly`；通过主进程挑战与显示名意图确认发放短时编辑授权并保存重锁；`workbench-connections.json` schema v3 同文件原子保存 20 条连接历史与 20 条删除墓碑 | 以 `configLocked` 阻止对象写入、自建密码认证、跳过验证直接 `setLocked(false)`、双文件分存历史或用脚本直接改本地 JSON | 权限判定在全部主进程入口统一收敛；历史/墓碑仅引用凭据时允许显式确认删除并标记恢复需重选凭据；旧名称通过主进程白名单事务预览确认回填；详细合同见 20-config-lock-history-bulk-validation.md |

## 3. 退役清单与删除条件

| 最终退役内容 | 先替代什么 | 删除前证据 |
| --- | --- | --- |
| 全局活动浏览实例 | BrowserService 的显式请求 | 双面板串扰用例通过 |
| 前端全历史 queue | 有界查询与活跃投影 | 十万历史性能用例通过 |
| 累计瀑布渲染 | 虚拟窗口或有界分页 | DOM 和缓存预算通过 |
| UI 自行持久化运行事实 | JobService 与 Repository | 多窗口和崩溃用例通过 |
| SDK 上传与下载的新任务调度入口 | rclone Runner | 旧队列排空、正确性验收及回退验证通过 |
| 前端可信审计写入 | AuditService | 结果关联、脱敏和导出通过 |
| 新任意业务经 @electron/remote 调用 | 有限 IPC | 旧入口迁完且权限回归通过 |

## 4. 评审前不能视为已解决的事项

1. RC 是否能提供完整逐文件预演。由 WP-02 给出证据。
2. rclone 能否可靠强制禁止中转。由 WP-02 决定功能开关。
3. 固定版本 rclone 在各后端的一致性和恢复边界。由 WP-08 验证结果，不以保留 SDK 下载作为默认解法。
4. 各后端在十万条目录上的内存与首屏边界。由 WP-06 和 WP-18 校准。
5. 托管节点部署与运维成本。由 WP-15 提交部署合同。
6. macOS/Linux 挂载与驱动行为。按平台独立验收。Windows 通过不能替代其他平台证据。
