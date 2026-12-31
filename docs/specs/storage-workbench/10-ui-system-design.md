# v0.4 文件与任务工作台详细系统设计

版本：0.13。日期：2026-11-12。状态：增加高级配置与凭据管理入口；v0.4 会话及布局规则保持，连接分享后置。
本文提供目标系统合同。本文不表示生产功能已经实现。
关联：DS-12。需求：REQ-004、REQ-005、REQ-053、REQ-054、REQ-055、REQ-056。

## 1. 写作规则与设计效力

2026-11-12 配置增量：连接管理内增加“连接 / 凭据”二级切换。连接表单增加供应商及分组折叠的高级字段。凭据管理可从表单进入，返回时保留未保存草稿。不新增永久一级导航。字段、秘密输入、轮换及删除合同见 [S3 高级配置与凭据管理](16-s3-configuration-and-credentials.md)。该增量为目标设计，不表示当前 Demo 已实现。

2026-11-11 诊断增量：系统设置增加诊断二级入口。任务详情与传输抽屉显示有明确来源的运行指标。连接详情按能力显示容量或 quota。既有 Connection 栏、独立导航、源 Tab 与目标面板规则不变。字段、状态与预算见 [跨进程诊断、指标与配额合同](15-observability-metrics-and-quota.md)。该增量为目标设计，尚未完成 UI 接线。

本文将用户所称 ste1000 解释为 ASD-STE100 的受控写作原则。
本文使用中文短句和固定术语。
本文不声明英文词典合规或标准认证。
代码标识符保持英文原名。

- “必须”表示实现和验收要求。
- “禁止”表示不能出现的行为。
- “建议值”表示尚未批准的工程初值。
- “待确认”表示产品决定尚未形成。
- “待验证”表示实现缺少对应运行证据。
- 每条程序先给条件，再给动作。
- 每条程序只给一个主要结果。

用户最新决定优先于旧稿。
本文细化 [系统设计](03-system-design.md) 的 DS-02、DS-03、DS-06 和 DS-07。
本文不新增执行所有者。
本文不扩大当前 S3 与必要 local 端点的发布范围。

## 2. 决定、现状与差距

### 2.1 已确认的产品决定

| 编号 | 决定 | 验收结果 |
| --- | --- | --- |
| UI-C01 | 保留 Connection 栏。该栏只管理连接入口。 | 该栏不显示文件目录树。 |
| UI-C02 | 单存储视图包含一组目录导航与目录内容。 | 内容区显示所选目录的直接子项。 |
| UI-C03 | 双存储工作区包含两个完整 StorageView。 | 每侧各有目录树、路径和内容。 |
| UI-C04 | 目标目录树属于右侧目标视图。 | 系统不存在共享目录树切换 Tab。 |
| UI-C05 | 顶部存储 Tab 只选择源侧浏览会话。 | 右侧获得焦点后，顶部 Tab 仍不切换目标。 |
| UI-C06 | 切换顶部 Tab 时保留目标视图。 | 目标连接、路径、展开和搜索不变。 |
| UI-C07 | 更换源后使旧比较和旧预演失效。 | 用户必须重新比较或重新预演。 |
| UI-C08 | 浏览导航不改变已提交运行。 | JobRun 继续使用提交时的规格。 |
| UI-C09 | 保留多 Tab、配置中心、任务管理器与预设。 | 新能力不强制增加永久一级导航。 |
| UI-C10 | 允许同一个连接打开多个源 Tab。 | 每个 Tab 使用独立 tabId 和 PaneSession。 |
| UI-C11 | 重启不恢复工作区或未保存任务草稿。 | 已保存任务、预设和运行事实继续按原合同持久化。 |
| UI-C12 | 已提交的一次性传输必须持久保存并在重启后可查。 | 与未保存草稿分开；先核对后恢复，不无条件续传；详细合同见 DS-13。 |

### 2.2 当前证据

| 位置 | 已存在的能力 | 本文要求的后续工作 |
| --- | --- | --- |
| src/views/FileManage.vue、src/store/workspace.ts | UI-01 首批已接入独立 tabId、paneId 和窗口内浏览快照。 | 补充完整浏览上下文与 Electron 交互验收。见本次实现记录。 |
| src/views/DirectoryNavigation.vue、src/common/directory-navigation.ts | UI-02 首批已接入单侧多层目录树、分支分页、重试和有界树缓存。 | 补齐文件列表预算与真实存储验收。见 UI-02 实现记录。 |
| electron/common/storage-workbench/s3-browse-context.ts、electron/preload/storage/s3.ts | 列表请求捕获显式连接、桶、前缀和 S3 客户端。 | 显式目标不是授权证明。仍需主进程可信浏览会话和完整响应戳。 |
| src/views/FileManage.vue | applyStorageContext 同步全局 storage 上下文。 | 新浏览路径不得依赖该全局上下文。 |
| src/views/ObjectTable.vue | 已有表格、选择和分页入口。 | 使用显式会话数据和有界渲染。 |
| src/common/file-list-window.ts、src/views/ObjectTable.vue | UI-02 已接入按需文件分页、1000 项分页缓存和最多 200 行的虚拟表格。 | 完成真实提供者性能验收与后台会话缓存预算评审。 |
| src/views/StorageView.vue、src/views/TargetStorageView.vue | UI-03 已接入双侧独立导航、路径、历史、搜索与有界文件列表。 | 继续完成可信上下文和真实提供者验收。目标仍为仅浏览。 |
| electron/preload/storage/read-only-browser.ts | 目标浏览使用独立只读客户端，不修改源的全局 storage 上下文。 | Renderer 配置与会话 ID 不是主进程授权证明。 |
| electron/common/storage-workbench/copy-spec.ts | createCopyExecutionSpec 校验目录或单文件 copy。 | 补充多选与传输参数合同后再接线。 |
| electron/common/storage-workbench/ipc.ts | 已定义 prepareCopy。结果为 specificationOnly。 | 该结果不能直接用于运行。 |
| electron/main/storage-workbench/copy-preparation.ts | 已有受限准备服务。生产可信上下文尚未发布。 | 先完成连接、节点和权限注册。 |
| docs/prototypes/file-browser-v2 | 已有 v0.4 交互原型。 | 原型数据不能充当真实存储证据。 |

静态代码检查不证明真实后端行为。
当前规格编译器不接受并发、带宽、重试、覆盖或过滤字段。
当前规格编译器不接受多文件清单。
开发人员禁止删除不支持的字段后继续提交。

### 2.3 旧合同修订

旧 REQ-004 使用“左右面板分别保存标签”。
本轮将其收敛为“工作区持有源 Tab 集合，右侧持有独立目标会话”。
PaneSession 不再持有 Tab 集合。
StorageView 不持有业务状态副本。

旧稿中的“活动连接”只适用于旧页面。
新工作台中的每个操作必须指定会话或位置。
focusedSide 只表示键盘焦点。
focusedSide 不是源目标方向，也不是授权依据。

## 3. 术语与组件边界

| 术语 | 唯一定义 | 唯一状态所有者 |
| --- | --- | --- |
| WorkspaceSession | 一个窗口中的文件工作区。 | WorkspaceStore。 |
| SourceTab | 顶部一个源存储标签。 | WorkspaceStore。 |
| PaneSession | 一个可独立导航的位置会话。 | PaneSessionStore。 |
| StorageView | PaneSession 的目录树与内容组合。 | 无业务状态副本。 |
| TargetSlot | 工作区保留的目标会话引用。 | WorkspaceStore。 |
| ComparisonSession | 一对位置的比较结果与查询状态。 | ComparisonStore。 |
| TaskDraft | 用户正在编辑的任务配置。 | DraftStore。 |
| JobDefinition | 受控服务保存的任务定义。 | DefinitionService。 |
| TransferPreset | 受控服务保存的白名单模板。 | PresetService。 |
| JobRun | 一次提交的运行事实。 | JobService。 |

~~~text
ApplicationShell
├─ ConnectionSidebar
├─ FileWorkspace
│  ├─ SourceTabBar
│  ├─ SourceActionToolbar
│  ├─ ComparisonToolbar                 双存储时显示
│  ├─ Source StorageView
│  │  ├─ PaneHeader
│  │  ├─ DirectoryTree
│  │  └─ BreadcrumbBar + ObjectTable
│  ├─ Target StorageView                双存储时显示
│  │  ├─ TargetConnectionSelector
│  │  ├─ DirectoryTree
│  │  └─ BreadcrumbBar + ObjectTable
│  └─ CopyDirectionBar                 双存储时显示
├─ TaskWorkspace
│  ├─ DefinitionList / PresetList
│  └─ TaskEditor / PreviewReview
├─ TransferDrawer
└─ SettingsWorkspace
~~~

FileWorkspace 和 TaskWorkspace 共享应用壳。
切换工作入口不得销毁文件会话。
配置中心关闭后必须返回原工作入口。
任务管理器不得显示文件目录树。

## 4. 会话模型与所有权

下列类型是目标 UI 合同。
这些类型不是当前 preload 已导出的接口。
LocationRef、SelectionSpec 和 FileEntry 沿用 DS-02 的领域定义。

~~~typescript
type PaneId = string
type TabId = string
type WorkspaceId = string
type Side = 'source' | 'target'

type EndpointRef =
  | Readonly<{ kind: 'connection', connectionId: string }>
  | Readonly<{ kind: 'local', nodeId: string }>

type SourceTab = Readonly<{
  tabId: TabId
  paneId: PaneId
  endpointRef: EndpointRef
  label: string
}>

type WorkspaceSession = {
  workspaceId: WorkspaceId
  sourceTabs: SourceTab[]
  activeSourceTabId: TabId | null
  targetPaneId: PaneId | null
  layoutMode: 'single' | 'dual'
  focusedSide: Side
  operationRevision: number
}

type PaneSession = {
  paneId: PaneId
  workspaceId: WorkspaceId
  location: LocationRef | null
  locationRevision: number
  history: LocationRef[]
  historyIndex: number
  treeHidden: boolean
  expandedNodeIds: Set<string>
  treeNodes: Map<string, DirectoryNodeState>
  filter: string
  sort: SortSpec
  cursor: string | null
  selection: SelectionSpec | null
  selectionLocationRevision: number | null
  listGeneration: number
  entries: FileEntry[]
  listStatus: 'idle' | 'loading' | 'ready' | 'partial' | 'error'
}

type DirectoryNodeState = {
  nodeId: string
  parentNodeId: string | null
  location: LocationRef
  generation: number
  status: 'idle' | 'loading' | 'ready' | 'partial' | 'error'
  childNodeIds: string[]
  cursor: string | null
  errorCode: string | null
}
~~~

SortSpec 沿用 DS-03 的显式排序合同。
建议 SortSpec 包含 field、direction 和 sortScope。
服务必须拒绝不支持的排序。
服务不得把单页排序标成全局排序。

### 4.1 所有权不变量

1. 每个 SourceTab 必须引用一个源 PaneSession。
2. TargetSlot 必须引用另一个 PaneSession。
3. 两侧可以引用同一个 StorageConnection。
4. 两侧禁止引用同一个 PaneSession。
5. PaneSession 必须属于一个 WorkspaceSession。
6. 关闭会话后禁止复用旧 paneId。
7. 组件只接收 paneId 和只读投影。
8. 服务必须独立检查位置权限。
9. paneId、tabId 和 side 禁止作为授权证据。
10. SourceTab 的 endpointRef 必须与所属 PaneSession 位置一致。
11. 同一 connectionId 可以对应多个 tabId。
12. 系统禁止使用 connectionId 作为 Tab 或 PaneSession 的唯一缓存键。

### 4.2 核心派生关系

- activeSourcePaneId 来自 activeSourceTabId。
- 复制源来自 activeSourcePaneId 的当前 LocationRef。
- 复制目标来自 targetPaneId 的当前 LocationRef。
- 顶部标签高亮来自 activeSourceTabId。
- Connection 栏高亮跟随源连接。
- 目标连接标签来自目标 PaneSession。
- 树高亮来自本侧当前 LocationRef。
- 比较有效性来自两个位置及其修订。

系统禁止将上述关系缓存为独立可写变量。
系统禁止以连接显示名构造存储身份。
DirectoryNodeState 不另存 expanded 副本。
目录展开状态只来自 expandedNodeIds。

### 4.3 S3 与节点 local 的统一视图

EndpointRef 只标识入口，不表示已获得访问权限。
S3 入口引用 connectionId。
local 入口必须引用明确的 nodeId。
本机节点和远程节点必须使用不同身份。

两侧 StorageView 都必须接收明确的 LocationRef。
local 内容通过 BrowserService 列举。
local 允许根由可信节点配置提供。
根发现遵守 DS-11。
远程节点不可用时，系统禁止显示桌面目录替代。

任务执行节点与浏览节点必须分别标识。
服务必须检查执行节点是否能访问两个位置。
服务禁止自动把桌面文件桥接到远程节点。
源 Tab 的连接高亮仅适用于 connection 类型入口。
local 入口必须显示所属节点。

### 连接配置与浏览位置

连接模型遵守 DS-02。新 UI 不把旧 Connection 对象直接作为所有提供商的公共表单。
配置中心分开显示连接信息、凭据、访问范围与默认打开位置。当前只提供 S3 配置及必要节点绑定。
连接访问范围控制浏览器能够显示的位置。默认打开位置只初始化新会话，不限制为唯一目录，也不替代范围校验。
活动路径只保存在 PaneSession 中。用户导航不得修改连接默认位置、访问范围、任务快照或挂载目标。
修改默认位置不影响已打开 Tab。修改连接范围或凭据按修订失效请求和待执行计划，不静默扩大已有授权。
连接分享创建与导入本轮不显示为可用入口。已导入连接继续按配置锁定、访问范围和凭据生命周期处理。
对象行上的分享图标不是连接分享。本轮未接线时仍显示明确提示，不因连接分享后置而冒称已生成签名链接。
同连接多 Tab、每侧独立导航和重启不恢复工作区的规则不变。

## 5. 顶部 Tab 和命令路由

### 5.1 切换源 Tab

条件：用户选择另一个顶部 Tab。

1. WorkspaceStore 找到该 Tab 的 paneId。
2. WorkspaceStore 更新 activeSourceTabId。
3. FileWorkspace 显示该 PaneSession 的状态。
4. WorkspaceStore 保持 targetPaneId 不变。
5. OperationCoordinator 增加 operationRevision。
6. ComparisonStore 使旧比较失效。
7. PreviewReview 使工作台待提交计划失效。
8. BrowserController 按缓存新鲜度刷新新源内容。

刷新结果必须通过第 7 节的接收检查。
旧源请求可以取消。
未取消的旧源请求只能更新其原会话。
旧源请求禁止更新新源视图。

恢复勾选不等于恢复执行授权。
服务必须重新校验勾选对象及位置修订。
TaskDraft 和已提交 JobRun 不跟随顶部 Tab 改写。

### 5.2 命令归属表

| 入口 | 明确作用对象 | 禁止的隐式行为 |
| --- | --- | --- |
| 顶部存储 Tab | 所选源 PaneSession。 | 按 focusedSide 更换目标。 |
| Connection 栏连接项 | 打开或选择源 Tab。 | 静默更换目标连接。 |
| 右侧连接选择器 | 目标 PaneSession。 | 同时更换源 Tab。 |
| 本侧目录树 | 本侧 LocationRef。 | 改变另一侧目录。 |
| 本侧面包屑或历史按钮 | 本侧 LocationRef。 | 根据全局活动连接取路径。 |
| 本侧搜索框 | 本侧查询。 | 清除另一侧过滤。 |
| 本侧导航开关 | 本侧 treeHidden。 | 收起另一侧目录树。 |
| 全局上传、下载、删除按钮 | 当前源会话。 | 因右侧获得焦点而转向目标。 |
| 行菜单或预览入口 | 命令中固定的 paneId 与 FileEntry 身份。 | 在异步完成后重新读取活动行。 |
| 创建任务 | 当前源、可用目标及源选择的快照。 | 让草稿持续绑定活动 Tab。 |
| 比较过滤 | 当前 ComparisonSession。 | 改写任一侧文件选择。 |
| 预演复制 | 当前源目标和明确范围。 | 直接调用运行接口。 |
| 传输抽屉操作 | 明确的 runId。 | 用当前浏览位置重建运行。 |

双存储时，顶部 Tab 区应显示“源存储”提示。
全局文件按钮应提供“作用于源位置”提示。
此提示属于后续 UI 接线项。
当前原型不作为该提示已经实现的证据。

键盘命令必须解析到显式 CommandTarget。
当焦点不属于文件视图时，系统不得猜测文件目标。
Delete、覆盖和执行等命令必须再次显示位置与范围。

### 5.3 同连接多 Tab

每次明确新建源 Tab 时，系统必须生成新的 tabId 和 paneId。
新 Tab 可以引用已有 connectionId。
新 Tab 禁止复用已有 PaneSession。
同连接 Tab 分别保存路径、历史、展开、搜索、排序、分页和选择。
共享连接配置不等于共享浏览状态。

Connection 栏普通点击应优先选中该连接已有的源 Tab。
该连接没有源 Tab 时，普通点击应创建源 Tab。
该连接有多个源 Tab 时，应选择最近活动的那个 Tab。
Connection 栏应提供明确的“在新标签页打开”入口。
目录菜单可以用同名入口打开指定 LocationRef。
新 Tab 必须重新校验该位置。
新 Tab 不继承文件勾选、cursor、预演或批准。

Tab 标题应包含连接名和当前目录提示。
无障碍名称必须区分同连接的多个 Tab。
切换同连接 Tab 仍须执行源切换程序。
系统禁止因 connectionId 相同而跳过 Tab 切换。
关闭一个 Tab 不得清除同连接其他 Tab 的状态。
连接修订或连接删除必须通知所有关联 Tab。
目标视图仍使用独立 PaneSession。

当前原型以连接名关联部分 Tab 状态。
该实现不满足同连接多 Tab 合同。
后续必须改为以 tabId 和 paneId 关联状态。
本轮文档确认不表示原型或生产实现已经支持该能力。

### 5.4 源目标相同

系统允许两侧浏览同一连接。
系统允许两侧浏览同一目录。
OperationService 必须拒绝无效的同位置复制。
OperationService 必须拒绝目标位于源范围内的禁止组合。
服务必须使用可信存储身份判断重叠。
服务禁止只比较连接 ID 或显示名。

## 6. 导航事件与失效矩阵

| 事件 | 本侧变更 | 另一侧结果 | 比较与待提交计划 |
| --- | --- | --- | --- |
| 展开分支 | 增加该分支 generation。按需查询子目录。 | 不变。 | 不失效。 |
| 折叠分支 | 收起该分支。取消或忽略其在途请求。 | 不变。 | 不失效。 |
| 选择目录 | 更新 locationRevision。清除本侧旧目录选择。 | 不变。 | 失效。 |
| 表格进入目录 | 执行同一导航程序。 | 不变。 | 失效。 |
| 后退或前进 | 移动 historyIndex。恢复目标路径。 | 不变。 | 失效。 |
| 切换顶部 Tab | 恢复新源会话。 | 目标不变。 | 失效。 |
| 更换目标连接 | 重置目标路径、历史、树、选择和查询。 | 源不变。 | 失效。 |
| 修改文件名搜索 | 筛选本侧当前缓存。保留分页游标。 | 不变。 | 比较失效。计划仅在选择范围变化时失效。 |
| 改变排序 | 更新本侧缓存排序。保留分页游标。 | 不变。 | 范围未变时不失效。 |
| 勾选源文件 | 更新源 SelectionSpec。 | 不变。 | 比较不变。计划失效。 |
| 收起导航 | 更新本侧 treeHidden。 | 不变。 | 不失效。 |
| 刷新目录 | 增加本侧 listGeneration。标记选择待复核。 | 不变。 | 失效。 |
| 连接修订变化 | 标记关联会话和引用过期。 | 同连接会话也过期。 | 关联结果失效。 |
| 后端文件变更 | 失效匹配位置缓存。 | 匹配范围时失效。 | 关联结果失效。 |
| 切到任务或设置 | 保留文件会话。 | 不变。 | 到期和后台变更规则继续生效。 |

文件名搜索是浏览过滤。
文件名搜索不自动成为传输过滤。
目标连接尚未选择有效位置时，系统必须禁用预演复制。
更换目标连接后，系统只允许进入该连接已授权的位置。
系统禁止从源位置推断目标 Bucket 或目录。
“选择全部”必须说明当前页或完整查询范围。
系统禁止将当前页数组当作整个目录范围。

选中目录后，系统只加载该目录的直接子项。
系统可以补齐已知祖先的树高亮。
系统禁止递归枚举整个 Bucket 来定位高亮。
S3 前缀必须保留大小写、重复斜杠和原始键语义。
浏览层不得使用 Windows 路径规则转换 S3 Key。
当前编译器拒绝点路径段时，编辑器必须显示此限制。

导航历史必须保存路径序列和游标。
后退后进入新目录时，系统必须移除前进分支。
原型中的单个 previousFolder 不满足生产历史合同。

## 7. 浏览接口与异步隔离

### 7.1 服务职责

BrowserController 管理 UI 请求生命周期。
BrowserService 检查访问范围并调用适配器。
主进程必须将会话绑定到调用窗口。
每个请求仍须重新检查连接和节点权限。
窗口绑定不能替代权限检查。

下列接口均为拟议有限 IPC。
当前唯一新工作台接口仍为 prepareCopy。

| 拟议接口 | 输入要点 | 输出要点 |
| --- | --- | --- |
| openBrowseSession | workspaceId、paneId、browseNodeId、LocationRef。 | 窗口绑定句柄、可信连接及能力修订。 |
| listEntries | 会话句柄、位置、generation、排序、过滤、cursor、pageSize。 | FileEntry 页面、完整性和查询证据。 |
| listDirectories | 会话句柄、分支位置、分支 generation、cursor、pageSize。 | 直接子目录、分支完整性和下一页。 |
| cancelBrowseRequest | 会话句柄、requestId。 | 取消请求的接收结果。 |
| closeBrowseSession | 会话句柄。 | 句柄撤销结果。 |

输入和输出必须包含同一个 RequestStamp。
RequestStamp 至少包含 windowEpoch、paneId、requestId、locationRevision、connectionRevision 和 queryDigest。
RequestStamp 还必须绑定 browseNodeId 和 capabilityRevision。
列表请求还包含 listGeneration。
分支请求还包含 nodeId 和 branchGeneration。
服务必须从可信注册表确认连接修订。
服务必须从可信注册表确认浏览节点与能力修订。
客户端回传的 RequestStamp 不是可信授权数据。

### 7.2 响应接收程序

条件：BrowserController 收到一个响应。

1. 检查窗口 epoch 是否匹配。
2. 检查 PaneSession 是否仍存在。
3. 检查 requestId 是否仍是该查询的有效请求。
4. 检查位置和连接修订是否匹配。
   控制器同时检查浏览节点与能力修订。
5. 检查 queryDigest 是否匹配。
6. 检查列表或分支 generation 是否匹配。
7. 将响应写入该 PaneSession。

任一检查失败时，控制器必须丢弃响应。
控制器禁止把失败检查解释为空目录。
取消请求只是资源回收措施。
generation 检查仍是必要的正确性措施。

目标分支请求不得递增源 listGeneration。
同一目录的两个分支必须使用不同分支状态。
cursor 必须绑定位置、修订、排序和查询。
服务禁止接受其他会话的 cursor。

### 7.3 列表与目录树状态

| 状态 | UI 结果 | 后续动作 |
| --- | --- | --- |
| idle | 显示未加载分支。 | 展开后请求。 |
| loading | 显示本分支或本列表的加载状态。 | 可取消。 |
| ready | 显示完整的已请求范围。 | 无下一页时结束。 |
| partial | 保留已取得结果。显示“加载更多”或中断原因。 | 使用同一查询的下一页。 |
| error | 保留可用旧结果并标记过期。显示明确错误。 | 用户重试该查询。 |

只有完整响应可以证明目录为空。
权限错误、超时和部分响应均不能证明目录为空。
S3 CommonPrefixes 与目录标记必须保留明确类型。
同名文件和虚拟目录禁止合并为同一 FileEntry。

### 7.4 有界数据预算

沿用 NFR-01、NFR-02、NFR-03 和 NFR-04。

| 对象 | 已有要求或建议值 | 超限处理 |
| --- | --- | --- |
| 列表请求 | 默认 200 行。最多 500 行。 | 服务拒绝更大 pageSize。 |
| 单面板文件缓存 | 最多 1000 行。 | 清理旧页。保留选择规格。 |
| 单列表 DOM | 最多 200 行。 | 使用虚拟列表。500 行响应不等于 500 行 DOM。 |
| 历史结果视图 | 最多缓存 500 行。 | 服务端分页。 |
| 目录树缓存 | 建议每会话最多 1000 个节点。 | 清理非活动折叠分支。重新展开时再查询。 |
| 目录树 DOM | 建议单树最多 200 行。 | 虚拟化可见展开节点。 |
| 导航历史 | 建议每会话最多 100 个位置。 | 移除最旧位置。 |
| 后台源会话重缓存 | 建议每窗口最多保留 3 份。 | 其余会话仅保留轻量状态。 |

目录树与后台缓存的建议值必须在 G0 预算评审固定。
轻量状态禁止保存全部 FileEntry 或全量树节点。
大量选择必须使用受控 manifest 或 query 引用。
系统禁止用缓存清理扩大或缩小传输选择。

本轮 UI-02 实现采用按需读取。进入目录只请求首批。
用户点击“加载下一批”后，列表才读取下一批。
滚动只改变缓存内的渲染窗口，不自动扫描整个目录。
分页缓存最多保留 1000 项和 5 批。读取新批次时清理相反方向的旧批次。
系统最多保存 100 个轻量游标检查点。缺少较早游标时，用户可以返回目录开头。
刷新返回目录开头。失败时保留旧缓存。取消时保留重试方向和游标。
同连接各 Tab 分别保存分页窗口、选择引用和滚动位置。

本轮搜索只筛选当前缓存。界面必须显示该范围。
本轮名称、大小和修改时间排序只作用于本侧当前缓存。目录排在文件前面。
排序不请求新页面，不重置分页游标，不改变选择身份或另一侧顺序。
前端补齐合同及模拟边界见 [前端合同](14-frontend-demo-contract.md) 第 7.2 至 7.5 节。
本轮选择使用对象类型和原始 objectName 组成的轻量键。
清理分页不清理选择键。已选项重新进入缓存后，界面恢复勾选。
本轮最多保留 1000 个明确选择键。超过上限时拒绝本次变更，不截断旧选择。
清单服务尚未接线。本轮禁止用本地全选代替目录级查询选择。
批量操作缺少任一所选项的缓存元数据时，必须阻断提交。
用户必须重新读取相关批次，或明确清空选择后重新选择。
这些读取控制不开放新的任务执行能力。


## 8. 双存储比较与复制上下文

ComparisonSession 必须绑定一对明确位置。
该绑定不依赖 focusedSide。

| 字段 | 含义 |
| --- | --- |
| comparisonId | 本次比较实例。 |
| sourcePaneId / targetPaneId | 两侧会话身份。 |
| sourceLocationRevision / targetLocationRevision | 比较开始时的位置修订。 |
| sourceQueryDigest / targetQueryDigest | 比较采用的查询范围。 |
| sourceConnectionRevision / targetConnectionRevision | 比较采用的连接修订。 |
| generation | 本次比较请求代次。 |
| completeness | complete、partial 或 unknown。 |
| method | 本次实际使用的元信息或内容检查方法。 |

比较结果必须按相对对象身份关联两侧条目。
比较结果不得按表格行号关联。
两侧排序不同不得改变关联结果。
未枚举完整时，系统禁止判定“目标不存在”。
同大小和同时间只能表示“元信息一致”。
没有内容检查证据时，系统禁止显示“内容相同”。

任一侧路径、连接修订或比较查询变化时，系统必须使比较失效。
失效后可以保留旧结果供查看。
旧结果必须显示“已过期”。
系统禁止把旧结果用于新的预演批准。
比较过滤只投影结果。
比较过滤不得修改源 SelectionSpec。

复制底栏必须显示源位置、目标位置和范围类型。
位置过长时，系统可以省略中间显示段。
完整位置必须可查看。
显示省略不得修改 LocationRef。

## 9. 任务草稿、定义与预设

### 9.1 草稿来源和隔离

| 来源 | 初始化规则 | 后续隔离规则 |
| --- | --- | --- |
| 新建任务 | 新建空白源目标。 | 用户明确选择位置。 |
| 文件工作台创建 | 复制当前源目标和明确选择。 | 后续 Tab 和目录导航不修改草稿。 |
| 编辑任务 | 读取明确的 definitionId 与 revision。 | 保存时检查该 revision。 |
| 套用参数预设 | 复制参数。位置保持未选择。 | 不读取当前活动连接。 |
| 套用位置预设 | 复制参数和位置引用。 | 服务重新检查引用与范围。 |

TaskDraft 必须包含 draftId 和 draftRevision。
用户修改执行相关字段时，编辑器必须增加 draftRevision。
选择范围必须绑定源位置修订。
源位置变化后，编辑器必须使旧选择失效。
用户必须重新选择范围。
系统禁止自动把失效的明确勾选改成整个目录。

从文件工作台进入草稿时，系统必须显示固定方向。
系统禁止因目标面板随后关闭而清除草稿目标。
编辑器应提供“返回来源位置”。
该入口只导航到来源，不覆盖已编辑草稿。

### 9.2 保存合同

| 操作 | 主进程输入 | 主进程结果 | 禁止结果 |
| --- | --- | --- | --- |
| 保存任务 | 白名单草稿、expectedRevision。 | 新定义或定义新 revision。 | 创建 JobRun。 |
| 保存预设 | 名称、参数、可选位置引用、expectedRevision。 | 新预设或预设新 revision。 | 保存选择句柄或批准。 |
| 套用预设 | presetId、presetRevision。 | 独立 TaskDraft。 | 修改原预设。 |
| 删除定义 | definitionId、expectedRevision。 | 删除或停用未来定义。 | 删除历史 JobRun。 |

服务必须拒绝修订冲突。
UI 必须保留用户未保存内容。
UI 必须提供重新加载和人工合并入口。
UI 禁止静默覆盖另一个窗口的更新。

预设只保存白名单配置。
预设不得保存凭据原文、签名 URL 或解析后的引擎请求。
预设不得保存选择清单、预演、批准或运行身份。
预设引用失效时，编辑器必须显示具体字段。
系统禁止把失效引用换成默认连接。

预设名称重复时，首期要求用户改名。
显式覆盖属于后续可选交互。
定义与预设服务不得仅以名称作为主键。

### 9.3 传输参数与现有编译器差距

下列 UI 字段不是现有 prepareCopy 的附加参数。
新增参数必须先形成版本化规格。
规格摘要必须包含全部副作用相关字段。

| 用户字段 | 目标内部表达 | 当前支持状态 | 开放前条件 |
| --- | --- | --- | --- |
| 操作 | operation。 | 仅 copy。 | sync、move、delete 继续禁用。 |
| 源与目标 | LocationRef 与可信连接修订。 | S3 与必要 local。 | 节点根、权限和引用复核。 |
| 目录范围 | SelectionSpec 的目录意图。 | 已有目录规格。尚无执行接线。 | 受控枚举与完整性检查。 |
| 明确多选 | 精确对象或 manifest 引用。 | 现编译器仅支持单文件。 | 新清单合同与逐项范围校验。 |
| 并发 | 有界正整数 transfers。 | 未接入规格。 | 验证引擎映射与并发隔离。 |
| 带宽 | 字节每秒。0 表示不限制。 | 未接入规格。 | 明确 UI 单位换算与实际限速证据。 |
| 重试次数 | 有界 retries。 | 未接入规格。 | 区分安全重试与未知写入核对。 |
| 同名策略 | difference、skipExisting 或 overwriteAll 意图。 | 未接入规格。 | 验证实际比较及覆盖语义。 |
| 校验策略 | default、checksum 或 readback 意图。 | 三种意图已校验。能力和运行未验证。 | 不支持时拒绝。不得静默降级。 |
| 包含与排除 | 有序结构化规则。 | 未接入规格。 | 验证优先级、精确键与清单交集。 |
| 传输路线 | autoOnSelectedNode。 | 仅自动路线意图。 | 严格路线继续遵守 DS-04。 |

编辑器沿用原型中的参数初值时，必须标记其来源。
原型初值包括并发 4、重试 3 和不限速。
这些初值不证明引擎行为。
过滤初值 *.tmp 与 *.part 也不证明过滤已接线。

编译器不支持字段时，预演入口必须拒绝该配置。
系统可以保存未就绪草稿。
未就绪定义必须显示“不可运行”和原因。
系统禁止保存后显示“可运行”，再忽略参数执行。

定义 revision 不等于执行 schemaVersion。
扩展 CopyExecutionSpec 时必须显式迁移 schemaVersion。
旧 schemaVersion 1 的摘要和验证合同必须保持可追溯。
旧 schema 禁止静默填入新的覆盖或过滤默认值。

## 10. 预演、批准与运行隔离

### 10.1 预演流程

条件：用户请求预演一个工作台操作或 TaskDraft。

1. UI 固定当前操作快照。
2. 主进程检查调用窗口和输入结构。
3. OperationService 读取可信连接与节点上下文。
4. OperationService 检查位置、范围和参数。
5. SpecCompiler 生成无秘密规格和 specDigest。
6. PreviewService 使用该规格生成 PreviewPlan。
7. UI 检查返回结果的操作或草稿修订。
8. UI 显示方向、范围、节点、影响和完整性。

第 7 步检查失败时，UI 必须丢弃该次结果。
UI 必须显示“配置已变化，请重新预演”。
现有 specificationOnly 结果只能完成规格准备阶段。
系统禁止将该结果显示为“预演完成”。

### 10.2 批准绑定

每个预演还必须绑定 contextRef。
contextRef 必须区分工作台上下文和独立任务草稿。
主进程服务持有该上下文的有效 epoch。
影响执行的编辑必须先撤销该上下文的旧计划。
同一上下文的变更与提交必须按顺序处理。
UI 发出上下文变更时必须立即禁用提交。
服务确认新的 epoch 前，UI 不得恢复提交。
变更请求失败时，UI 必须保持旧计划失效。
提交请求必须携带 contextRef 和 expectedEpoch。
服务必须拒绝已撤销上下文的提交。
服务必须检查提交规格与上下文中的位置和参数一致。

批准至少绑定下列事实：

- specDigest。
- 定义或草稿修订。
- 可信连接和凭据引用修订。
- 节点身份与能力修订。
- 预演清单、完整性和到期时间。
- 批准人或批准窗口身份。

operationRevision 只是 UI 失效辅助字段。
服务不得只信任 operationRevision。
服务必须重新核对权威摘要及相关修订。
视觉布局变化不影响规格。
执行相关字段变化必须使批准失效。

系统只允许批准完整且有效的计划。
系统禁止批准 incomplete、failed、stale 或 expired 计划。
同名策略、校验方法和过滤规则变化均属于执行变更。
到期时间沿用 DS-06 的拟议 15 分钟。
G0 未固定该初值前，不得对外承诺。

### 10.3 提交程序

1. UI 发送计划引用、批准引用和 requestId。
2. JobService 检查批准是否有效且未消费。
3. JobService 核对规格、引用修订和节点身份。
4. JobService 事务化记录提交意图及 requestId。
5. 唯一执行所有者提交固定规格。
6. JobService 记录接受证据或进入核对状态。
7. UI 通过 runId 查看运行事实。

数据库事务不能覆盖外部 RC 请求。
提交前后崩溃必须进入 DS-05 与 DS-06 的核对程序。
服务禁止仅凭本地事务宣称外部写入恰好一次。
同一 requestId 的重复请求必须返回原提交关系。
结果不明时，系统禁止自动再发写操作。

### 10.4 运行与浏览解耦

JobRun 固定规格后，不再读取活动 Tab。
用户切源 Tab 不取消 JobRun。
用户更换目标连接不重定向 JobRun。
用户关闭目标面板不删除 JobRun。
用户修改预设不修改已有定义或运行。
重试必须创建关联的新运行。
取消请求必须指定 runId。
浏览请求取消接口禁止接受 runId。

## 11. 生命周期与持久化

### 11.1 会话生命周期

| 事件 | 处理程序 | 运行影响 |
| --- | --- | --- |
| 打开目标 | 创建或恢复目标 PaneSession。 | 不自动执行。 |
| 收起目标面板 | 取消目标后台浏览。保留目标轻量状态是拟议默认。 | 已提交运行不变。 |
| 收起本侧目录导航 | 保留当前路径和展开意图。 | 无影响。 |
| 关闭非活动源 Tab | 取消其请求并销毁其会话。 | 无影响。 |
| 关闭活动源 Tab | 建议选择相邻 Tab。使工作台比较与预演失效。 | 已提交运行不变。 |
| 关闭最后一个源 Tab | 显示选择源存储的空状态。禁用源文件操作。 | 保留运行入口。 |
| 删除或停用连接 | 将关联会话标为不可用。禁止自动选择替代连接。 | 运行按固定事实核对。 |
| 关闭窗口 | 撤销该窗口浏览句柄和订阅。 | 应用退出策略沿用既有运行合同。 |

目标面板收起后，后端事件只标记缓存过期。
再次打开目标时，控制器必须重新检查引用与能力。
后台事件不得强制展开目标面板。

未保存 TaskDraft 的离开操作应显示保存、放弃和继续编辑。
用户选择放弃前，系统禁止清除草稿。
关闭文件 Tab 不等于关闭任务编辑器。

### 11.2 持久化边界

| 数据 | 目标存储 | 恢复限制 |
| --- | --- | --- |
| JobDefinition / TransferPreset | 主进程受控 SQLite。 | revision 冲突检查和 schema 迁移。 |
| PreviewPlan / 批准记录 | DS-07 的受控表。 | 恢复时重新检查有效期与状态。 |
| JobRun / RunItem | DS-07 的运行事实表；含已接受的临时上传、下载和复制。 | 重启先核对未决运行；不要求先保存定义。 |
| 可选逐文件台账 | DS-13 的独立保留投影。 | 关闭/到期不删除必需审计或恢复依赖；完整性单独展示。 |
| 活跃文件会话 | 仅存当前窗口内存。 | 重启不恢复源 Tab、目标位置和浏览状态。 |
| 未保存 TaskDraft | 仅存当前窗口内存。 | 离开提示。重启不恢复。 |
| FileEntry 页面与目录树缓存 | 有界内存或受控临时索引。 | 不是执行事实。 |

重启后，系统按既定启动规则创建新的文件会话。
新会话不得读取上次 Tab、目标位置或目录状态。
系统禁止从浏览器或应用持久存储重建上次文件会话。
系统禁止自动恢复未保存 TaskDraft。
正常关闭时，未保存草稿仍须执行保存或放弃确认。
异常退出后，系统不保证未保存草稿可恢复。
已保存任务与预设必须可重新读取。
未决 JobRun 仍须按 DS-06 和 DS-07 核对。
“不恢复工作区”禁止解释为“不恢复或核对运行事实”。
已接受临时任务也属于运行事实，不属于未保存 TaskDraft。
运行页与 TransferDrawer 复用同一分页服务、runId 和恢复状态。
临时提交必须先持久成功再显示已加入；不可降级为会话队列。
应用级主题和普通设置不属于本项工作区状态。

原型仍使用 bucketview.prototype.v03.task-library。
该键仅保存演示任务和演示模板。
生产实现禁止读取该键生成可信任务。
生产迁移不得把原型预演或运行标记导入可信历史。

## 12. 接口、错误与安全边界

### 12.1 服务合同清单

| 服务 | 业务接口 | 必须检查的条件 |
| --- | --- | --- |
| ConnectionService | 查询公共连接、订阅修订。 | 字段脱敏、访问权限、连接 revision。 |
| BrowserService | 打开会话、列举、取消、关闭。 | 窗口、位置、cursor、请求预算。 |
| ComparisonService | 创建比较、分页查询、取消。 | 两侧位置、完整性、请求代次。 |
| DefinitionService | 分页查询、读取、保存、删除。 | expectedRevision、白名单、失效引用。 |
| PresetService | 分页查询、保存、套用、删除。 | 无秘密、revision、独立草稿。 |
| OperationService | 校验草稿、准备规格。 | 节点、范围、同位置、参数能力。 |
| OperationService | 创建或更新操作上下文、撤销旧计划。 | 窗口、contextRef、expectedEpoch、命令顺序。 |
| PreviewService | 生成、读取、批准计划。 | 摘要、完整性、到期、批准所有者。 |
| JobService | 提交、取消、重试、查询、订阅。 | 批准消费、幂等、运行所有权。 |

所有新增服务通过有限 preload 入口暴露。
接口名称与 TypeScript DTO 必须先经过合同评审。
本文表格不授权开放通用 invoke 或任意 RC 调用。
窗口重建后，服务必须撤销旧窗口句柄。
多窗口事件必须带资源身份和修订。
renderer 不得提交可信 grants、credentialRevision 或引擎结果。

### 12.2 错误投影

下表描述目标错误分类。
现有 CopySpecErrorCode 的名称继续保持兼容。
新增错误名须在共享 DTO 中显式登记。

| 分类 | UI 结果 | 恢复动作 |
| --- | --- | --- |
| 连接不存在或已删除 | 标记引用失效。 | 用户明确重选。 |
| CONNECTION_CHANGED | 标记配置过期。 | 重新读取后预演。 |
| SCOPE_DENIED | 显示无权限。 | 检查授权。不得自动换凭据。 |
| CAPABILITY_UNAVAILABLE | 显示缺少的能力。 | 更改明确参数或等待能力开放。 |
| OVERLAPPING_LOCATIONS | 显示冲突位置。 | 用户更改范围。 |
| 分支超时或中断 | 保留 partial 与错误。 | 重试该分支。 |
| 定义或模板修订冲突 | 保留编辑内容。 | 重新加载并人工合并。 |
| 预演失效或到期 | 禁止提交。 | 重新预演。 |
| 提交结果不明 | 显示 reconciling 或 unknown。 | 核对原运行。禁止自动重发。 |
| UI 持久化失败 | 显示“本次会话内有效”。 | 导出允许配置或稍后重试。 |
| 临时任务接受持久化失败 | 显示未加入任务，保留当前窗口编辑内容。 | 修复数据库后重试；禁止内存队列或 cwd 回退。 |

“本次会话内有效”仅适用于允许降级的 UI 偏好，不适用于任务接受、定义保存、运行事实或审计。

错误消息必须给出对象、失败动作和下一步。
错误消息不得回显秘密、签名 URL 或完整引擎请求。
诊断记录必须包含 requestId 或 runId。
诊断记录不得以用户输入拼接任意日志模板。

## 13. 现有组件复用与迁移顺序

下列新增路径是建议位置。
开发人员必须先检查仓库约定。
本次文档不创建这些生产文件。

| 现有文件 | 保留部分 | 拆分或适配部分 |
| --- | --- | --- |
| src/views/FileManage.vue | Tab 外观、工具栏、路径、已有预览入口。 | 拆出 WorkspaceSession。移除新路径对全局 storage 上下文的依赖。 |
| src/views/ObjectTable.vue | 列、选择、分页和既有操作外观。 | 显式输入 rows、selection 和 paneId。事件携带稳定对象身份。 |
| src/views/TransferDrawer.vue | 抽屉和运行入口。 | 使用 runId 查询。禁止从活动目录构造运行结果。 |
| src/views/settings/SettingsWorkspace.vue | 配置中心壳和四个顶级 Tab。 | 订阅连接 revision。关闭后返回原入口。 |
| src/store/config.ts | 连接入口与既有配置行为。 | 公共元数据与秘密引用分离。 |
| src/store/transfer.ts | 旧队列事实和迁移所需状态。 | 新 JobService 接线后按 DS-10 退役旧提交所有者。 |
| electron/common/storage-workbench | 现有规格与 IPC 类型。 | 新合同逐项扩展。不得无版本改变旧摘要。 |

建议新增组合：StorageView、DirectoryTree、PaneHeader 和 ComparisonToolbar。
建议新增状态模块：WorkspaceStore、PaneSessionStore、ComparisonStore 和 DraftStore。
组件内部状态仅限焦点、浮层开关等短期表现状态。
组件卸载不得删除服务持有的定义或运行。

### 13.1 实施切片

| 切片 | 归属 | 交付 | 开放条件 |
| --- | --- | --- | --- |
| UI-01 | WP-07 | 源 Tab 与 PaneSession 隔离。 | 旧请求不能覆盖新源。 |
| UI-02 | WP-05、WP-06、WP-07 | 单侧目录树、分页与历史。 | 分支错误与大目录预算通过。 |
| UI-03 | WP-07 | 双 StorageView 和目标局部导航。 | 两侧导航、搜索、收起独立。 |
| UI-04 | WP-07、WP-10 | 比较与工作台预演上下文。 | 源 Tab 变化使计划失效。 |
| UI-05 | WP-03、WP-04、WP-11 | 定义、草稿和预设服务。 | 保存不执行。修订冲突可恢复。 |
| UI-06 | WP-02、WP-08、WP-09、WP-10、WP-11 | 参数编译、批准与运行。 | 所有副作用字段进入固定规格。 |
| UI-07 | WP-18 | 旧能力回归与发布开关。 | 平台、迁移和退出证据齐备。 |

UI-01 至 UI-03 可以先使用受控模拟适配器。
模拟通过不允许开放真实写入。
UI-06 必须等待可信上下文和唯一执行所有者。
回退时必须停用新提交。
回退不得同时恢复两个执行消费者。

### 13.2 实施证据

[UI-01 首批实现记录](validation/2026-11-10-ui01-implementation.md) 列出已交付范围和保留门禁。
会话模型和配置桥接已进入生产源码。
UI-01 仍为部分实现。静态检查不等于真实窗口验收。
[UI-02 首批实现记录](validation/2026-11-10-ui02-directory-navigation.md) 列出目录树、显式列表目标和页面验证范围。
目录树位于源 StorageView 内。目录树不并入 Connection 栏。
同连接 Tab 分别保存目录树、展开集合与隐藏状态。
连接修订会清空相关缓存。活动目录树会重新加载根节点。
[UI-02 文件列表预算记录](validation/2026-11-10-ui02-file-list-budget.md) 补充缓存、虚拟表格和跨页选择证据。
文件分页缓存与列表 DOM 的受控模拟检查已通过。
UI-02 仍为部分实现。真实存储性能、可信浏览上下文和后台缓存预算评审尚未通过。
[UI-03 双存储实现记录](validation/2026-11-10-ui03-dual-storage.md) 补充两个完整 StorageView 与目标局部导航证据。
顶部源 Tab 切换不重建目标视图。关闭最后一个源 Tab 也保留目标视图。
目标浏览使用独立只读客户端。目标不显示真实跨存储写入入口。
UI-03 仍为部分实现。只读浏览会话不是主进程授权上下文。
UI-04 至 UI-06 不因本次接线而自动通过。

## 14. 验收与追踪

| 合同 | 需求 | 验收 | 工作包 |
| --- | --- | --- | --- |
| 每侧目录树与内容 | REQ-053 | AT-076 | WP-07。 |
| 顶部 Tab 只切源，同连接 Tab 状态独立 | REQ-004、REQ-056 | AT-079 | WP-07。 |
| 分支、列表与跨窗口响应隔离 | REQ-005、REQ-056 | AT-080 | WP-05、WP-06、WP-07。 |
| 草稿不跟随浏览 | REQ-054、REQ-056 | AT-077、AT-081 | WP-11。 |
| 位置变化使批准失效 | REQ-054、REQ-056 | AT-082 | WP-10、WP-11。 |
| 关闭、连接停用及重启不恢复工作区 | REQ-004、REQ-056 | AT-083 | WP-07、WP-11。 |
| 参数不丢弃和规格版本化 | REQ-054 | AT-084 | WP-02、WP-08、WP-10、WP-11。 |
| 预设无秘密与引用复核 | REQ-055 | AT-078 | WP-11。 |

测试必须包含以下交错序列：

1. 在源 A 发起列表请求。
2. 在目标 B 展开 product 分支。
3. 切换顶部源 Tab 到 C。
4. 将目标切换到 D。
5. 先返回 C 的列表。
6. 再返回 A 的旧列表。
7. 最后返回 B 的旧分支。

预期：C 和 D 的视图不出现 A 或 B 的数据。
预期：任务草稿保持创建时的快照。
预期：旧预演不可提交。
预期：已有 JobRun 仍显示原固定位置。

视觉验收必须覆盖 1440 × 960。
双存储验收必须同时显示两棵目录树。
仅收起目标导航时，源视图宽度必须保持。
当前目录名必须可读。
页面禁止横向溢出。
长路径可以在本侧受控滚动或压缩显示。

Ardot 文件为 741930672666016。
v0.4 页面为 3151:1。
画板与截图见 [设计清单](../../prototypes/file-browser-v2/ardot-manifest.json)。
原型说明见 [交互入口](../../prototypes/file-browser-v2/README.md)。
原型历史检查不证明本文新增合同已经实现。

## 15. 已确认事项与实施门禁

### 15.1 产品确认记录

确认日期：2026-11-10。

| 原问题 | 用户确认 | 对应决定 | 实施要求 |
| --- | --- | --- | --- |
| UI-Q01 | 重启不用恢复工作区和未保存草稿。 | UI-C11。 | 文件会话与未保存草稿只存当前窗口。已保存定义、预设与运行事实仍持久化。 |
| UI-Q02 | 允许同一个连接多 Tab。 | UI-C10。 | 每个 Tab 使用独立 tabId 和 paneId。禁止按 connectionId 合并会话。 |

UI-Q01 和 UI-Q02 均已解决。
原“每连接一个源 Tab”的拟议默认失效。
原“跨重启恢复待确认”的状态失效。
UI-01 必须交付同连接多 Tab 隔离。
UI-05 不包含未保存草稿的跨重启恢复。

### 15.2 工程待验证

- 验证参数与固定 rclone 版本的精确映射。
- 验证多选清单与传输过滤的交集。
- 验证 SQLite 工作进程和迁移合同。
- 固定目录树及后台会话预算。
- 验证各平台窗口关闭与运行存续行为。
- 验证真实 Electron sender、frame 和窗口撤销。

工程未验证项不得交给 UI 猜测。
缺少证据时，系统必须保持对应执行能力关闭。

## 16. 本次文档验证边界

0.10 补充合同见 [11-durable-transfers-and-sync-policies.md](11-durable-transfers-and-sync-policies.md)。新增运行页、策略和台账尚未修改 Vue、原型或 Ardot。AT-086 至 AT-098 均需独立实现与验收。

本次只交付系统设计和关联规范。
本次不修改 Vue、Electron、原型布局或 Ardot 图层。
本次不运行真实传输。
本次不将新增验收项标为 passed。

结构检查入口为 node scripts/verify-storage-specs.mjs。
该检查只验证定义、引用、链接和文档结构。
检查不验证英文词典，也不证明中文规则没有歧义。
本次复核记录见 [文档评审记录](validation/2026-11-10-ui-system-design-review.md)。
