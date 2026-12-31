# S3 高级配置与凭据管理

日期：2026-11-12。状态：高级配置表单与完整凭据管理仍为目标合同。主进程静态 AK/SK 凭据实体及受限 IPC 已形成切片。
关联：REQ-069、REQ-070、REQ-071、MOD-03、MOD-02、MOD-05、MOD-13、DS-16、WP-23。验收：AT-112 至 AT-120。
本文采用中文短句、固定术语和单条义务。不声明符合英文 STE 词典。

## 1. 决定与现状

S3 连接必须支持供应商选择、常用字段和分组折叠的高级字段。
折叠只改变显示，不得删除字段或改变有效值。
凭据必须成为独立实体。多个连接可以引用同一个凭据修订。
凭据管理归属配置中心，不新增永久一级导航。
连接分享继续后置。凭据管理不依赖分享功能。
独立 Connection 栏、同连接多 Tab、双存储各自导航和任务管理器布局保持不变。

当前 publicConfig 只有 endpoint、region、useSSL 和 pathStyle。
主进程仓库现已使用独立的静态 AK/SK 凭据实体。连接公共模型仍为 schema v1。
SDK 浏览尚未接入 STS、角色或高级字段。当前保存接口仍兼容静态 AK/SK 请求。
新版 Demo 尚未调用该保存接口。本文不是 UI 或真实供应商的验收证据。

## 2. 固定版本与证据

基准为仓库内 rclone v1.74.1。2026-11-12 在 Windows 核对以下本地输出：

```powershell
.\bin\rclone-win32-x64.exe version
.\bin\rclone-win32-x64.exe config providers
```

`config providers` 返回 78 个 S3 配置字段和 51 个 provider 示例。
第 4 节保存字段、类型和原始默认值。该表是版本目录，不是运行支持清单。
`npm run verify:s3-config-catalog` 核对该目录，不访问云存储。
升级前必须重新核对字段、供应商、默认值和能力合同。
缺失字段、类型变化或默认值变化必须阻止目录检查通过。

参考：[固定版本 S3 实现](https://github.com/rclone/rclone/blob/v1.74.1/backend/s3/s3.go)、[S3 官方说明](https://rclone.org/s3/)。
在线说明可能随版本变化。发生冲突时，以固定版本输出和对应源码为依据。

## 3. 供应商选择与预设

后端类型仍为 s3。使用 s3Provider 表示 rclone 的供应商值。
供应商不是独立协议插件。供应商选择不得代替权限校验。
常用供应商置顶。完整选择列表使用固定版本的 51 个 provider 示例。
每个预设必须标明“模板”或具体平台的“已验证”范围。
下表全部属于模板，不属于真实服务验证。

| 显示名称 | rclone provider | 表单行为 |
| --- | --- | --- |
| Amazon S3 | `AWS` | 选择区域。默认使用官方端点解析。允许自定义端点。 |
| MinIO | `Minio` | 必填部署端点。提供路径风格寻址建议。 |
| Cloudflare R2 | `Cloudflare` | 输入账户端点。提供区域 auto 建议。 |
| Wasabi | `Wasabi` | 根据区域选择官方端点。不得猜测区域。 |
| DigitalOcean Spaces | `DigitalOcean` | 选择区域和对应端点。 |
| Scaleway | `Scaleway` | 选择区域和对应端点。 |
| Akamai / Linode | `Linode` | 输入区域和集群端点。 |
| 阿里云 OSS（S3 接口） | `Alibaba` | 输入地域和兼容端点。不冒充 OSS 原生 API。 |
| 腾讯云 COS（S3 接口） | `TencentCOS` | 输入地域和实际兼容端点。 |
| 华为云 OBS（S3 接口） | `HuaweiOBS` | 输入地域和实际兼容端点。 |
| Ceph RGW | `Ceph` | 输入部署端点。签名 v2 需要独立能力门禁。 |
| IBM Cloud Object Storage | `IBMCOS` | 显式选择静态凭据或 IBM IAM。不自动混用认证链。 |
| 自定义 S3 / Backblaze B2 S3 API | `Other` | 手动输入 S3 端点和区域。不映射到 rclone 原生 b2。 |

模板只建议默认值。系统必须记录字段来源：引擎默认、模板建议或用户设置。
切换供应商时，仅更新未被用户设置的字段。
存在冲突时显示差异。用户明确选择后才能替换已设置值。
恢复引擎默认是显式操作。该操作删除覆盖值，不写入猜测默认值。
HTTP 与 HTTPS 由端点协议决定。迁移必须处理旧 useSSL 与显式协议冲突。
端点不得包含账号、密码、查询密钥或签名 URL。

## 4. 字段目录与能力分组

默认值保留 CLI 的 JSON 表示，不直接作为 UI 输入。
Tristate 的无效状态表示自动，不等于 false。
SizeSuffix 使用带单位输入。内部必须校验字节值和范围。
Duration 的原始默认值使用纳秒。UI 必须显示单位。
Encoding 与 Bits 不能作为无说明的数字输入。
Time 的零值表示未设置，不显示为用户指定的历史时间。

保存位置：public 是非秘密配置。vault 是加密凭据库。node 是所选节点的本地引用。
node 引用不得将桌面文件路径发送给远程节点使用。
完整 AK ID 也在加密库保存。公共元数据只能显示掩码。
SSE-C MD5 和角色 external ID 按敏感数据处理，不依赖上游 IsPassword 标记。

下列路由是目标分工。B、A、R 均不表示当前适配器已经支持。

| 代码 | 目标处理 |
| --- | --- |
| B | 浏览相关。SDK 须有等价映射和测试。没有映射时拒绝对应能力。 |
| A | 认证服务按节点解析。SDK 和 rclone 必须使用同一显式身份语义。 |
| R | 当前 SDK 无等价合同。先验证 rclone 浏览或独立适配，否则禁止启用该能力。 |
| T | 仅影响传输、写操作或 rclone 内存参数。浏览详情说明不适用。 |
| D | 诊断配置。只允许通过脱敏评审的模式，不透传任意 SDK 日志。 |
| M | 描述元数据。不进入存储请求。 |

SDK 当前仅支持既有端点、区域、路径风格及静态 AK/SK 子集。
B 类加密项按操作映射。SSE-C 必须覆盖读取和写入，不能只在上传时生效。
SSE-KMS 标识不是密钥，但必须从对外诊断导出中脱敏。
T 类不代表允许忽略。传输服务必须使用有效配置，否则拒绝提交。

| rclone 字段 | 类型 | 原始默认值 | 分组 | 保存位置 | 目标路由 |
| --- | --- | --- | --- | --- | --- |
| `provider` | string | `""` | endpoint | public | B |
| `env_auth` | bool | `false` | auth | public | A |
| `access_key_id` | string | `""` | auth | vault | A |
| `secret_access_key` | string | `""` | auth | vault | A |
| `region` | string | `""` | endpoint | public | B |
| `endpoint` | string | `""` | endpoint | public | B |
| `location_constraint` | string | `""` | endpoint | public | B |
| `acl` | string | `""` | transfer | public | T |
| `bucket_acl` | string | `""` | transfer | public | T |
| `requester_pays` | bool | `false` | listing | public | B |
| `server_side_encryption` | string | `""` | encryption | public | B |
| `sse_customer_algorithm` | string | `""` | encryption | public | B |
| `sse_kms_key_id` | string | `""` | encryption | public | B |
| `sse_customer_key` | string | `""` | encryption | vault | B |
| `sse_customer_key_base64` | string | `""` | encryption | vault | B |
| `sse_customer_key_md5` | string | `""` | encryption | vault | B |
| `storage_class` | string | `""` | transfer | public | T |
| `upload_cutoff` | SizeSuffix | `209715200` | transfer | public | T |
| `chunk_size` | SizeSuffix | `5242880` | transfer | public | T |
| `max_upload_parts` | int | `10000` | transfer | public | T |
| `copy_cutoff` | SizeSuffix | `4999610368` | transfer | public | T |
| `disable_checksum` | bool | `false` | transfer | public | T |
| `shared_credentials_file` | string | `""` | auth | node | A |
| `profile` | string | `""` | auth | node | A |
| `session_token` | string | `""` | auth | vault | A |
| `role_arn` | string | `""` | auth | public | A |
| `role_session_name` | string | `""` | auth | public | A |
| `role_session_duration` | string | `""` | auth | public | A |
| `role_external_id` | string | `""` | auth | vault | A |
| `upload_concurrency` | int | `4` | transfer | public | T |
| `force_path_style` | bool | `true` | endpoint | public | B |
| `v2_auth` | bool | `false` | auth | public | R |
| `use_dual_stack` | bool | `false` | endpoint | public | B |
| `use_accelerate_endpoint` | bool | `false` | endpoint | public | B |
| `use_arn_region` | bool | `false` | endpoint | public | B |
| `leave_parts_on_error` | bool | `false` | transfer | public | T |
| `list_chunk` | int | `1000` | listing | public | B |
| `list_version` | int | `0` | listing | public | B |
| `list_url_encode` | Tristate | `{"Value":false,"Valid":false}` | listing | public | B |
| `no_check_bucket` | bool | `false` | listing | public | B |
| `no_head` | bool | `false` | transfer | public | T |
| `no_head_object` | bool | `false` | listing | public | B |
| `encoding` | Encoding | `50331650` | compatibility | public | R |
| `memory_pool_flush_time` | Duration | `60000000000` | compatibility | public | T |
| `memory_pool_use_mmap` | bool | `false` | compatibility | public | T |
| `disable_http2` | bool | `false` | compatibility | public | B |
| `download_url` | string | `""` | compatibility | public | B |
| `directory_markers` | bool | `false` | listing | public | B |
| `use_multipart_etag` | Tristate | `{"Value":false,"Valid":false}` | transfer | public | T |
| `use_unsigned_payload` | Tristate | `{"Value":false,"Valid":false}` | transfer | public | T |
| `use_presigned_request` | bool | `false` | transfer | public | T |
| `use_data_integrity_protections` | Tristate | `{"Value":false,"Valid":false}` | transfer | public | T |
| `versions` | bool | `false` | versioning | public | R |
| `version_at` | Time | `"0001-01-01T00:00:00Z"` | versioning | public | R |
| `version_deleted` | bool | `false` | versioning | public | R |
| `decompress` | bool | `false` | compatibility | public | B |
| `might_gzip` | Tristate | `{"Value":false,"Valid":false}` | compatibility | public | B |
| `use_accept_encoding_gzip` | Tristate | `{"Value":false,"Valid":false}` | compatibility | public | B |
| `no_system_metadata` | bool | `false` | transfer | public | T |
| `sts_endpoint` | string | `""` | auth | public | A |
| `use_already_exists` | Tristate | `{"Value":false,"Valid":false}` | transfer | public | T |
| `use_multipart_uploads` | Tristate | `{"Value":false,"Valid":false}` | transfer | public | T |
| `list_versions_oldest_first` | Tristate | `{"Value":false,"Valid":false}` | versioning | public | R |
| `use_x_id` | Tristate | `{"Value":false,"Valid":false}` | compatibility | public | B |
| `sign_accept_encoding` | Tristate | `{"Value":false,"Valid":false}` | compatibility | public | B |
| `directory_bucket` | bool | `false` | endpoint | public | R |
| `sdk_log_mode` | Bits | `0` | diagnostics | public | D |
| `ibm_api_key` | string | `""` | auth | vault | A |
| `ibm_resource_instance_id` | string | `""` | auth | public | A |
| `ibm_iam_endpoint` | string | `""` | auth | public | A |
| `object_lock_mode` | string | `""` | retention | public | T |
| `object_lock_retain_until_date` | string | `""` | retention | public | T |
| `object_lock_legal_hold_status` | string | `""` | retention | public | T |
| `bypass_governance_retention` | bool | `false` | retention | public | T |
| `bucket_object_lock_enabled` | bool | `false` | retention | public | T |
| `object_lock_set_after_upload` | bool | `false` | retention | public | T |
| `object_lock_supported` | Tristate | `{"Value":false,"Valid":false}` | retention | public | T |
| `description` | string | `""` | metadata | public | M |

全局 TLS、CA、代理、超时和重试参数不属于以上 S3 后端目录。
系统必须使用独立的节点网络策略合同处理这些参数。
不提供默认关闭证书校验的预设。自定义 CA 必须在实际请求节点上可用。
不得通过任意 CLI 文本或任意配置字典绕过字段目录。
未知字段可以作为隔离导入材料保留，不得作为可执行连接保存。

## 5. 有效配置与路由

连接 schema v2 使用以下边界。具体 IPC 类型在 WP-23-B 实现。

| 字段 | 责任 |
| --- | --- |
| backendType / s3Provider | 区分 s3 后端与供应商默认行为。 |
| publicConfig / advancedConfig | 只保存白名单内的非秘密覆盖值。 |
| credentialRef | 固定 credentialId、revision 和 lifetime。不含明文秘密。 |
| encryptionCredentialRef | 可选。引用独立 SSE-C 密钥修订，不复用 AK/SK 字段。 |
| scopePolicy / scopeRevision | 保留桶、前缀范围和范围变更规则。 |
| defaultLocation | 保留默认位置。导航不得修改该字段。 |
| revision | 配置并发控制。不由 renderer 生成新修订。 |

旧 endpoint、region、pathStyle 必须有唯一迁移映射。
pathStyle 对应 force_path_style。禁止同时保存两个冲突值。
新模型必须允许 AWS 官方端点解析，不强制所有供应商填写自定义端点。
认证模式必须区分静态、STS、节点 Profile、节点运行身份、角色、匿名和 IBM IAM。
无凭据不表示匿名。模式缺失时拒绝保存。
节点身份不得回退到桌面环境、桌面 Profile 或另一套静态凭据。
Profile、CA 和运行身份必须绑定节点。界面显示身份掩码和有效期，不显示秘密。

解析顺序：固定引擎默认 → 供应商默认 → 连接显式覆盖 → 任务允许的显式覆盖。
适配器必须固定引擎版本、供应商、字段来源与有效配置摘要。
任务只允许覆盖传输白名单，不得替换认证身份、范围或任意引擎参数。
源与目标分别解析。SSE、存储类和 ACL 等字段必须显示作用侧。
高级字段影响能力时，预演必须显示影响。配置变化必须使旧预演与批准失效。
关闭上传后 HEAD、关闭校验、保留失败分片和 Object Lock 必须显示风险。
绝对保留日期必须在每次预演时重新校验。
Object Lock 和治理绕过需要对应能力及危险操作批准。保存连接不构成批准。

每次操作必须按有效配置查询能力。SDK 不支持时不得静默丢弃字段。
只有已验证的 rclone 路由才能作为候选。界面必须显示切换及原因。
认证失败、TLS 失败或超时不得触发自动更换身份或引擎。
没有可用路由时，配置只能保留为未启用草稿，不得开始浏览、预演或执行。
上传、下载和迁移仍统一使用 rclone，不新增 SDK 下载执行器。

## 6. 独立凭据实体与安全边界

主进程 CredentialService 管理凭据。renderer 只取得公共元数据和受限命令。
创建和替换接口只接收一次秘密输入。读取、列表和订阅不得返回秘密。
秘密输入使用密码控件，提交后清空。不写入 localStorage 或工作区快照。

| 公共元数据 | 规则 |
| --- | --- |
| id / revision | 主进程生成。连接固定引用准确的秘密修订。 |
| label / kind | 可修改名称。明确静态 S3、STS、IBM IAM 或 SSE-C 类型。 |
| lifetime | persistent 或 session。仅会话实体不落盘。 |
| nodeBinding / providerConstraint | 限制解析节点与用途。不等同 IAM 权限。 |
| maskedIdentity | 只显示掩码，不返回完整 AK ID。 |
| createdAt / rotatedAt / expiresAt | 显示时间。STS 到期提醒，到期后禁止新请求。 |
| status | 区分可用、过期、需重新输入、解密失败。失败不得换用其他身份。 |
| references | 主进程查询连接及固定运行，不采信 renderer 提交的使用数。 |

秘密载荷保存完整 AK ID、Secret、可选 session token 或指定类型的密钥材料。
持久载荷使用 Electron safeStorage。加密不可用时拒绝持久保存。
不得回退明文、base64、rclone obscure 或静态应用密钥。
密文封套必须绑定 schema、credentialId 和 revision。回读时核对绑定。
该机制不承诺抵抗当前登录用户或本机管理员的全部读取能力。
SSE-C 密钥不能代替访问凭据。两个引用分别控制用途和修订。

仅会话凭据不进入备份、磁盘缓存、错误、审计载荷、模板或崩溃附件。
引用仅会话凭据的连接只在当前会话可用，不跨重启恢复。
需要跨重启执行的任务不得使用仅会话凭据。
任务不复制秘密。执行服务按固定引用向可信 SecretBroker 申请短期使用权。
远程解析必须使用节点授权安全通道或节点侧凭据。禁止在 argv、URL 或普通日志中发送秘密。
跨节点交付未验证前，必须阻止对应远程任务。

上游 sdk_log_mode 允许 Signing、RequestWithBody、ResponseWithBody 和 All 等模式。
系统不得直接开放这些模式。普通 debug 也不得记录签名、Authorization、Cookie、SSE-C 或请求体。
诊断使用 DS-15 的脱敏事件。CDP 和后续 MCP 不提供读取秘密的接口。

## 7. 凭据管理交互与事务

配置中心保留连接管理、扩展插件、系统设置、关于四个顶级 Tab。
连接管理内部增加“连接 / 凭据”二级切换。连接表单提供“管理凭据”入口。
返回连接表单时保留未保存草稿。
凭据列表显示名称、类型、生命周期、掩码、状态、到期时间和使用数量。
详情显示引用连接，可以定位连接，不提供秘密查看或复制。

连接表单支持选择已有凭据或新建凭据。
选择器只展示认证模式、节点和生命周期兼容的实体。
保存连接不修改所选凭据。凭据修改使用独立命令。
重命名只改变元数据修订，不改变连接固定的秘密修订。
保存失败保留可修正的草稿，不显示成功。

轮换流程：输入新秘密 → 选择要更新的连接 → 核对影响 → 主进程原子提交。
默认不得把新秘密自动发布给全部连接。
轮换创建不可变的新秘密修订。未选连接继续引用旧修订。
被锁定的连接须先通过受控验证解锁并取得有效编辑授权，否则不得更新配置或凭据引用（参见 DS-20；配置锁默认开启且不再阻断正常 S3 对象写操作，历史/墓碑中的凭据引用删除规则见 DS-20）。
使用 expectedRevision 检查凭据和全部受影响连接。任一冲突拒绝整批提交。
持久提交成功后才能发布修订、撤销旧浏览会话和使预演失效。
写入失败不得发布新凭据或部分连接更新。

已提交运行固定旧修订。轮换不改变其身份或执行规格。
旧修订仍有连接引用、运行租约或恢复需求时，不得删除。
删除界面必须列出阻止删除的引用，不自动级联删除连接或重绑凭据。
删除未引用实体需要显式确认。并发新增引用时，主进程必须拒绝删除。
紧急失效阻止新解析并取消可取消请求，不能承诺撤回云端已接受的请求。
远端凭据撤销仍由供应商控制。本地删除不等于云端撤销。

## 8. 连接表单布局

基本区显示名称、供应商、端点、区域、凭据引用、范围和默认位置。
寻址提供路径风格、虚拟主机风格和供应商默认。迁移必须保留旧布尔值的显式语义。
高级区默认折叠。每组显示已修改数、错误数和作用范围。
组包括认证、端点与兼容性、加密、上传与分片、列表、版本、对象锁定和受限诊断。
秘密只出现在独立凭据表单，不混入连接公共字段。
字段显示中文名称、rclone 原名、单位、默认来源和能力状态。
搜索按名称和原名匹配，命中后展开所属组。
校验失败必须展开并定位错误组，不能只在保存按钮旁显示总数。
保存摘要只显示非秘密差异。折叠、切换和保存不得丢失 false、0 或自动状态。
未支持字段必须说明缺少哪个适配器，不显示无提示的可用开关。
连接测试区分配置、认证、桶列举、目录列举和写入验证。
默认测试只读。成功不表示具有上传、删除、quota 或服务端复制权限。

## 9. 持久化与迁移

沿用单个 userData/workbench-connections.json 作为主进程原子仓库。
schema v2 将连接与加密凭据实体分区保存，不向连接复制秘密。
连接引用更新与轮换必须在同一写入事务内完成，不引入第二个非事务 JSON 文件。
仅会话实体保存在内存。混合操作须在持久部分提交成功后发布内存变更。

v1 → v2 在主进程执行：先备份，再核对并解密旧封套，最后写入新 schema。
每个原连接先映射到独立凭据，不按 Secret 相同自动合并。
保留原连接 ID、范围、默认位置、锁定状态和引用映射。
新封套绑定 credentialId 与 revision，不沿用只绑定 connectionId 的封套。
无法解密或字段冲突时保持原文件，不启用部分迁移结果。
旧写入器不得覆盖 schema v2。回退前必须阻止旧写入并核对备份。
不自动读取旧 localStorage，不自动导入分享。完整旧配置迁移仍按 REQ-041 实施。

## 10. 分阶段交付与证据

WP-23-A：固定版本目录、供应商矩阵、设计与验收追踪。本轮交付此阶段。
WP-23-B：持久文件 schema v2、静态凭据实体、受限 IPC、原子轮换和 v1 文件迁移已有切片。连接公共 schema v2、运行引用和节点租约未完成。
WP-23-C：SDK 认证与字段映射、rclone 配置编译、能力拒绝和秘密隔离。
WP-23-D：先完成配置中心 Demo 的高级表单与凭据模拟交互。真实表单接线依赖 B、C、UI-06 门禁。
WP-23-E：按供应商、认证模式和执行节点建立真实后端验证范围。

AT-112 的目录检查通过不表示 AT-113 至 AT-120 通过。
目录完整不表示所有供应商已验证，也不表示高级能力已经实现。
后续阶段完成前，主进程保存接口不接收尚未支持的高级字段。Demo 只保存内存中的高级覆盖和凭据引用示意，不向现有 SDK 或 rclone 传入这些值。新凭据桥接尚未由 UI 使用。
