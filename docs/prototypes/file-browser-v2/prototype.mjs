import { createTaskUI } from './task-ui.mjs';

export const screens = [
  { key: 'browse', title: '01 · 文件浏览 · 数据区内导航与内容' },
  { key: 'compare', title: '02 · 双存储 · 各自导航与内容' },
  { key: 'preflight', title: '03 · 复制预演与确认' },
  { key: 'transfers', title: '04 · 传输列表与运行详情' },
  { key: 'settings', title: '05 · 配置中心 · 连接管理' },
  { key: 'mounts', title: '06 · 配置中心 · 挂载设置' },
  { key: 'uncertain', title: '07 · 中断运行 · 待核对' },
  { key: 'tasks', title: '08 · 任务管理器' },
  { key: 'task-edit', title: '09 · 源目标与传输参数' },
  { key: 'task-preset', title: '10 · 保存预设模板' },
  { key: 'presets', title: '11 · 预设模板库' },
  { key: 'task-review', title: '12 · 任务预演与确认' },
  { key: 'navigation', title: '13 · 数据区目录树 · 多层展开与联动' },
  { key: 'compare-navigation', title: '14 · 双存储 · 独立多层目录' },
  { key: 'compare-target-hidden', title: '15 · 双存储 · 仅收起目标导航' },
];
const paths = {
  bucket: '<path d="M4 6h16l-2 14H6L4 6Zm0 0V3h16v3M8 10h8"/>',
  folder: '<path d="M3 7V5h6l2 2h10v12H3V7Z"/>',
  file: '<path d="M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  left: '<path d="m14 5-7 7 7 7M7 12h14"/>',
  right: '<path d="m10 5 7 7-7 7M3 12h14"/>',
  refresh: '<path d="M19 8a8 8 0 1 0 1 7M19 3v6h-6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  settings: '<path d="m9 3-1 3-3 1-2 4 2 2v4l4 2 3-1 3 1 4-2v-4l2-2-2-4-3-1-1-3H9Z"/><circle cx="12" cy="11" r="3"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  transfer: '<path d="M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4"/>',
  trash: '<path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  home: '<path d="m3 10 9-7 9 7M6 8v13h12V8M10 21v-7h4v7"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m9 11 6-4M9 13l6 4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 10v7m0-11v1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  cloud: '<path d="M6 18a5 5 0 0 1-1-10 7 7 0 0 1 13-1 5 5 0 0 1 0 11H6Z"/>',
  collapse: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m8-12-4 4 4 4"/>',
  log: '<path d="M5 3h14v18H5V3Zm3 5h8m-8 4h8m-8 4h5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4m-4 4v3"/>',
};
const icon = name => {
  const markup = paths[name] || paths.file;
  const segments = [...markup.matchAll(/<path d="([^"]*)"/g)].map(match=>match[1]);
  for (const circle of markup.matchAll(/<circle cx="([^"]*)" cy="([^"]*)" r="([^"]*)"/g)) {
    const centerX = Number(circle[1]), centerY = Number(circle[2]), radius = Number(circle[3]);
    segments.push('M' + (centerX-radius) + ' ' + centerY + 'a' + radius + ' ' + radius + ' 0 1 0 ' + radius*2 + ' 0a' + radius + ' ' + radius + ' 0 1 0 ' + -radius*2 + ' 0');
  }
  for (const rectangle of markup.matchAll(/<rect x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)"/g)) {
    const left = Number(rectangle[1]), top = Number(rectangle[2]), width = Number(rectangle[3]), height = Number(rectangle[4]);
    segments.push('M' + left + ' ' + top + 'h' + width + 'v' + height + 'h' + -width + 'Z');
  }
  return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + segments.join(' ') + '"/></svg>';
};
const escape = value => String(value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const button = (label, action, symbol = '', kind = '', disabled = false) => '<button class="btn ' + kind + '" data-action="' + action + '"' + (disabled ? ' disabled' : '') + '>' + (symbol ? icon(symbol) : '') + label + '</button>';
const tool = (symbol, title, action) => '<button class="btn icon-btn" title="' + title + '" aria-label="' + title + '" data-action="' + action + '">' + icon(symbol) + '</button>';
const files = [
  ['campaigns', 'directory', '—', '2026-11-06 10:24', '—'],
  ['product', 'directory', '—', '2026-11-07 14:30', '—'],
  ['thumbnails', 'directory', '—', '2026-11-08 09:12', '—'],
  ['autumn-cover.png', 'file', '42.8 MB', '2026-11-08 16:42', 'Standard'],
  ['brand-assets.zip', 'file', '28.4 MB', '2026-11-08 16:36', 'Standard'],
  ['catalog-2026.pdf', 'file', '15.1 MB', '2026-11-08 15:20', 'Standard'],
  ['hero-desktop.webp', 'file', '2.6 MB', '2026-11-07 18:04', 'Standard'],
  ['manifest.json', 'file', '4.2 KB', '2026-11-07 17:50', 'Standard'],
  ['readme.txt', 'file', '1.8 KB', '2026-11-07 17:50', 'Standard'],
  ['social-banner.png', 'file', '3.2 MB', '2026-11-06 11:26', 'Standard'],
  ['summer-archive.zip', 'file', '128.5 MB', '2026-11-05 09:15', 'Standard'],
  ['video-poster.jpg', 'file', '1.4 MB', '2026-11-04 10:32', 'Standard'],
];
const selectedFiles = ['autumn-cover.png', 'brand-assets.zip', 'catalog-2026.pdf'];
const connections = ['生产存储', '备份存储', '测试 MinIO'];
const taskUI = createTaskUI({ icon, escape, button });
const initialState = key => ({ ...taskUI.initialState(key), key, treeExpanded: new Set(['', 'campaigns', 'campaigns/autumn-launch']), targetTreeExpanded: new Set(key === 'compare-navigation' ? ['', 'product', 'product/catalog'] : ['']), treeHidden: false, targetTreeHidden: key === 'compare-target-hidden', tab: '生产存储', tabs: connections.slice(), folder: ['navigation','compare-navigation'].includes(key) ? 'campaigns/autumn-launch/images' : '', targetFolder: key === 'compare-navigation' ? 'product/catalog' : '', sessions: {}, selected: new Set(key === 'compare-navigation' || key === 'browse' || key === 'navigation' || key === 'settings' || key === 'mounts' ? [] : selectedFiles), filter: '', targetFilter: '', compareFilter: 'all', settingTab: '连接管理', connectionTab: key === 'mounts' ? '挂载设置' : '基本信息', collapsed: false, connection: '生产存储', target: '备份存储', confirmed: false, submitted: false, reconciled: false, cancelRequested: false, previousFolder: '', overlayReturn: 'browse' });
const sourceLocation = state => state.tab + ' / media-assets / 2026' + (state.folder ? ' / ' + state.folder : '');
const targetLocation = state => state.target + ' / media-backup / 2026' + (state.targetFolder ? ' / ' + state.targetFolder : '');
const badge = (name, small = false) => '<span class="connection-badge' + (small ? ' small' : '') + '">' + escape(name.slice(0, 1)) + '</span>';
function sidebar(state) {
  const taskMode = taskUI.routes.includes(state.key);
  const groups = [['生产环境', connections.slice(0, 2)], ['开发环境', connections.slice(2)]];
  return '<aside class="hotbar' + (state.collapsed ? ' collapsed' : '') + '" aria-label="Connection 连接栏"><nav class="workspace-nav"><button data-action="browse" aria-label="文件浏览" class="' + (!taskMode ? 'active' : '') + '">' + icon('folder') + '<span>文件浏览</span></button><button data-action="tasks" aria-label="任务管理器" class="' + (taskMode ? 'active' : '') + '">' + icon('log') + '<span>任务管理器</span></button></nav><div class="connection-list">' + groups.map(([group,names])=>'<div class="group-label">' + group + '</div>' + names.map(name=>'<button class="connection-item' + (state.tab === name && !taskMode ? ' active' : '') + '" data-action="tab" data-value="' + name + '" aria-label="' + name + '">' + badge(name) + '<span>' + name + '</span></button>').join('')).join('') + '</div><div class="sidebar-bottom"><button class="sidebar-shortcut" data-action="transfers" title="传输列表">' + icon('transfer') + '<span>传输列表</span><span class="count">2</span></button><button class="sidebar-shortcut" data-action="audit" title="操作日志">' + icon('log') + '<span>操作日志</span></button><div class="sidebar-tools">' + tool('settings','配置中心','settings') + tool('sun','主题说明','theme') + tool('collapse','收起或展开连接栏','collapse') + '</div></div></aside>';
}
const directoryChildren = {
  '': ['campaigns', 'product', 'thumbnails'],
  campaigns: ['autumn-launch', 'spring-launch'],
  'campaigns/autumn-launch': ['images', 'documents'],
  'campaigns/autumn-launch/images': ['desktop', 'mobile'],
  product: ['catalog', 'renders'],
  'product/catalog': ['2026-edition'],
  thumbnails: ['web', 'mobile'],
};
const childPath = (parent, name) => parent ? parent + '/' + name : name;
const parentPath = path => path.split('/').slice(0, -1).join('/');
function directoryRows(folder) {
  if (!folder) return files;
  const directories = (directoryChildren[folder] || []).map(name=>[name, 'directory', '—', '2026-11-08 10:42', '—']);
  const names = folder.endsWith('/images') ? ['hero-desktop.webp', 'autumn-cover.png'] : folder.endsWith('/documents') ? ['launch-brief.pdf', 'readme.txt'] : ['campaign-preview.png', 'campaign-notes.txt'];
  return [...directories, ...names.map((name,index)=>[name, 'file', index ? '2.1 KB' : '1.8 MB', '2026-11-08 10:36', 'Standard'])];
}
function directoryTree(state, side = 'source') {
  const target = side === 'target';
  if (target ? state.targetTreeHidden : state.treeHidden) return '';
  const folder = target ? state.targetFolder : state.folder;
  const expanded = target ? state.targetTreeExpanded : state.treeExpanded;
  const branch = (path, depth) => {
    const children = directoryChildren[path] || [];
    const name = path ? path.split('/').at(-1) : '2026';
    return '<div class="directory-branch"><div class="directory-row' + (folder === path ? ' active' : '') + '" style="padding-left:' + (10 + depth * 16) + 'px"><button class="directory-toggle" aria-label="' + (expanded.has(path) ? '折叠 ' : '展开 ') + escape(name) + '"' + (children.length ? ' aria-expanded="' + expanded.has(path) + '"' : ' disabled') + ' data-action="directory-toggle" data-side="' + side + '" data-value="' + escape(path) + '">' + (children.length ? icon(expanded.has(path) ? 'down' : 'right') : '') + '</button><button class="directory-select" data-action="directory-open" data-side="' + side + '" data-value="' + escape(path) + '"' + (folder === path ? ' aria-current="location"' : '') + '>' + icon('folder') + '<span>' + escape(name) + '</span></button></div>' + (expanded.has(path) ? children.map(name=>branch(childPath(path,name),depth+1)).join('') : '') + '</div>';
  };
  return '<aside class="directory-navigation" data-side="' + side + '" aria-label="' + (target ? '目标' : '源') + '目录导航"><header><strong>目录导航</strong></header><div class="directory-context">' + badge(target ? state.target : state.tab,true) + '<span>' + escape(target ? state.target : state.tab) + '</span></div><div class="directory-scroll"><div class="directory-bucket">' + icon('bucket') + (target ? 'media-backup' : 'media-assets') + '</div>' + branch('',0) + '</div><footer>展开分支 · 点击目录查看内容</footer></aside>';
}
function tabbar(state) {
  return '<nav class="storage-tabs" aria-label="存储标签页">' + state.tabs.map(name => '<div class="storage-tab' + (state.tab === name ? ' active' : '') + '"><button class="tab-select" data-action="tab" data-value="' + name + '">' + badge(name, true) + escape(name) + '</button><button class="tab-close" aria-label="关闭 ' + name + '" data-action="close-tab" data-value="' + name + '">' + icon('close') + '</button></div>').join('') + tool('plus','添加存储连接','settings') + '</nav>';
}
function breadcrumbs(state, target = false, compact = false) {
  const folder = target ? state.targetFolder : state.folder;
  const segments = folder ? folder.split('/') : [];
  const side = target ? 'target' : 'source';
  const visibleSegments = compact && segments.length > 1 ? segments.slice(-1) : segments;
  const segmentOffset = segments.length - visibleSegments.length;
  return '<div class="breadcrumbs"><div class="history">' + tool('left','返回上一级',target ? 'target-back' : 'back') + tool('right','前进',target ? 'target-forward' : 'forward') + tool('refresh','刷新文件列表','refresh') + '</div><span class="breadcrumb-path" title="' + escape(target ? targetLocation(state) : sourceLocation(state)) + '"><span class="crumb">' + icon('home') + escape(target ? state.target : state.tab) + '</span><span class="separator">/</span><span class="crumb">' + (target ? 'media-backup' : 'media-assets') + '</span><span class="separator">/</span><button class="crumb' + (!folder ? ' current' : '') + '" data-action="directory-open" data-side="' + side + '" data-value="">2026</button>' + (segmentOffset ? '<span class="separator">/</span><span class="crumb" title="' + escape(folder) + '">…</span>' : '') + visibleSegments.map((segment,index)=>'<span class="separator">/</span><button class="crumb' + (index + segmentOffset === segments.length-1 ? ' current' : '') + '" data-action="directory-open" data-side="' + side + '" data-value="' + escape(segments.slice(0,index+segmentOffset+1).join('/')) + '">' + escape(segment) + '</button>').join('') + '</span><span class="spacer"></span>' + tool('more','路径与历史记录','path-info') + '</div>';
}
function fileTable(state, split = false, target = false) {
  const rows = directoryRows(target ? state.targetFolder : state.folder);
  const available = rows;
  const visible = available.filter(row=>row[0].toLowerCase().includes((target ? state.targetFilter : state.filter).toLowerCase())).filter(row=>!split || state.compareFilter === 'all' || (state.compareFilter === 'different' ? row[0] === 'brand-assets.zip' : row[0] === 'autumn-cover.png'));
  return '<div class="table-scroll"><table class="file-table' + (split ? ' compact-table' : '') + '"><thead><tr><th class="selection-col">' + (target ? '' : '<input type="checkbox" aria-label="选择当前列表全部文件" data-action="select-all"' + (available.every(row=>state.selected.has(row[0])) ? ' checked' : '') + '>') + '</th><th>名称 ' + icon('down') + '</th><th>大小</th>' + (!split ? '<th>最后修改</th><th>存储类型</th><th class="row-actions-heading">操作</th>' : '<th>比较结果</th>') + '</tr></thead><tbody>' + (visible.length ? visible.map(row=> {
    const selected = !target && state.selected.has(row[0]);
    const missing = target && row[0] === 'autumn-cover.png';
    const status = row[1] === 'directory' ? '目录' : row[0] === 'autumn-cover.png' ? (target ? '目标不存在' : '仅源端') : row[0] === 'brand-assets.zip' ? '大小不同' : '疑似相同';
    return '<tr class="' + (selected ? 'selected' : '') + '"><td>' + (target ? '' : '<input type="checkbox" aria-label="选择 ' + row[0] + '" data-action="select" data-value="' + row[0] + '"' + (selected ? ' checked' : '') + '>') + '</td><td><button class="filename ' + row[1] + '" data-action="' + (row[1] === 'directory' ? (target ? 'target-folder' : 'folder') : 'preview') + '" data-value="' + row[0] + '">' + icon(row[1] === 'directory' ? 'folder' : 'file') + '<span>' + (missing ? '—' : row[0]) + '</span></button></td><td class="muted numeric">' + (missing ? '—' : target && row[0] === 'brand-assets.zip' ? '24.1 MB' : row[2]) + '</td>' + (!split ? '<td class="muted numeric">' + row[3] + '</td><td class="muted">' + row[4] + '</td><td><div class="row-actions">' + tool('eye','查看属性与预览','preview') + tool('download','下载到本机','download') + tool('share','分享文件','share') + '</div></td>' : '<td class="' + (status === '大小不同' ? 'warning-text' : 'muted') + '">' + status + '</td>') + '</tr>';
  }).join('') : '<tr><td colspan="6" class="empty-row">没有匹配的文件</td></tr>') + '</tbody></table></div>';
}
function storageView(state, side) {
  const target = side === 'target';
  const hidden = target ? state.targetTreeHidden : state.treeHidden;
  const label = target ? '目标' : '源';
  const connection = target ? '<select aria-label="选择目标连接"><option' + (state.target === '备份存储' ? ' selected' : '') + '>备份存储</option><option' + (state.target === '测试 MinIO' ? ' selected' : '') + '>测试 MinIO</option></select>' : badge(state.tab, true) + '<span>' + escape(state.tab) + '</span>';
  return '<section class="pane storage-view' + (target ? ' target' : '') + '" data-side="' + side + '" aria-label="' + label + '存储视图"><header class="pane-label"><strong>' + label + '位置</strong><div class="pane-connection">' + connection + '</div><span class="spacer"></span><label class="pane-search">' + icon('search') + '<input aria-label="搜索' + label + '文件名" data-side="' + side + '" placeholder="搜索' + label + '文件名" value="' + escape(target ? state.targetFilter : state.filter) + '"></label><button class="btn icon-btn" data-action="directory-visibility" data-side="' + side + '" aria-label="' + (hidden ? '展开' : '收起') + label + '目录导航" title="' + (hidden ? '展开' : '收起') + label + '目录导航">' + icon('folder') + '</button></header><div class="storage-body">' + directoryTree(state, side) + '<section class="directory-content" aria-label="' + label + '目录内容">' + breadcrumbs(state, target, true) + fileTable(state, true, target) + '</section></div></section>';
}
function browser(state) {
  const split = ['compare','preflight','compare-navigation','compare-target-hidden'].includes(state.key);
  const toolbar = '<div class="toolbar">' + (split ? '<span class="split-description">双存储工作区 · 两侧独立导航</span>' : tool('folder',state.treeHidden ? '展开目录导航' : '收起目录导航','directory-visibility') + '<label class="search">' + icon('search') + '<input aria-label="搜索文件名" placeholder="搜索文件名" value="' + escape(state.filter) + '"></label>') + '<div class="toolbar-actions">' + button('上传','upload','upload','primary') + button('下载','download','download','',!state.selected.size) + tool('trash','删除所选文件','delete') + '<span class="divider"></span>' + button('创建任务','task-from-browser','log') + button(split ? '收起目标面板' : '打开目标面板',split ? 'browse' : 'compare','split',split ? 'soft' : '') + '<span class="transfer-trigger">' + tool('transfer','查看传输列表','transfers') + '<span class="dot-count">2</span></span></div></div>';
  const content = split ? '<div class="compare-bar"><strong>目录比较</strong><span class="muted">按名称、大小与时间比较，未校验内容</span><span class="spacer"></span><button class="filter-chip' + (state.compareFilter === 'all' ? ' active' : '') + '" data-action="compare-filter" data-value="all">全部</button><button class="filter-chip' + (state.compareFilter === 'source' ? ' active' : '') + '" data-action="compare-filter" data-value="source">仅源端 1</button><button class="filter-chip' + (state.compareFilter === 'different' ? ' active' : '') + '" data-action="compare-filter" data-value="different">大小不同 1</button></div><div class="panes">' + storageView(state, 'source') + storageView(state, 'target') + '</div><div class="copy-bar"><span>已选择 <strong>' + state.selected.size + '</strong> 项</span><span class="copy-direction">' + escape(sourceLocation(state)) + ' ' + icon('right') + ' ' + escape(targetLocation(state)) + '</span><span class="spacer"></span>' + button('预演复制','preflight','right','primary',!state.selected.size) + '</div>' : breadcrumbs(state) + fileTable(state);
  return '<main class="file-workspace">' + tabbar(state) + (state.tabs.length ? toolbar + '<div class="data-view">' + (split ? '' : directoryTree(state)) + '<section class="directory-content" aria-label="当前目录数据内容">' + content + '</section></div>' + '<footer class="file-status"><span>' + icon('folder') + directoryRows(state.folder).filter(row=>row[1] === 'directory').length + ' 个目录</span><span>' + icon('file') + directoryRows(state.folder).filter(row=>row[1] === 'file').length + ' 个文件</span><span>已选 ' + state.selected.size + ' 项</span><span class="spacer"></span><span>' + icon('cloud') + 's3.example.invalid</span><span>' + directoryRows(state.folder).length + ' 项</span>' + button('上一页','page','left','',true) + '<span class="page-number">1</span>' + button('下一页','page','right','',true) + '</footer>' : '<div class="blank-state">从左侧连接栏打开一个存储标签页</div>') + '</main>';
}
const field = (label, value) => '<div class="field"><span class="field-label">' + label + '</span><div class="field-value">' + value + '</div></div>';
function preflight(state) {
  const total = state.selected.size;
  const containsDirectories = [...state.selected].some(name=>directoryRows(state.folder).some(row=>row[0] === name && row[1] === 'directory'));
  const exactExample = selectedFiles.every(name=>state.selected.has(name)) && total === 3;
  return '<div class="overlay"><section class="drawer preflight"><header class="drawer-header"><div><h2>复制前确认</h2><p>先核对范围，再提交一次复制运行</p></div>' + tool('close','关闭复制确认','compare') + '</header><div class="drawer-body"><div class="step-line"><span class="step-complete">1</span>选择文件<span class="line"></span><span class="step-current">2</span>预演确认<span class="line"></span><span>3</span>查看传输</div><h3>复制方向</h3><div class="location-box">' + field('源',escape(sourceLocation(state))) + '<div class="direction-rule">' + icon('down') + '</div>' + field('目标',escape(targetLocation(state))) + '</div>' + field('执行位置','本机桌面 <span class="muted">· 两个 S3 连接均由本机访问</span>') + '<h3>本次范围</h3><div class="summary-line"><strong>' + total + ' 项</strong><span>' + (exactExample ? '86.3 MB' : '待计算预演大小') + '</span><span class="muted">' + (containsDirectories ? '所选目录包含其下文件；正式提交前需展开预演' : '仅复制勾选文件，不包含整个目录') + '</span></div><div class="review-list">' + [...state.selected].map(name=>'<div>' + icon(directoryRows(state.folder).some(row=>row[0] === name && row[1] === 'directory') ? 'folder' : 'file') + escape(name) + '<span class="spacer"></span><span class="muted">' + (files.some(row=>row[0] === name && row[1] === 'directory') ? '目录范围 · 含子项' : name === 'brand-assets.zip' ? '同名 · 将覆盖' : '复制') + '</span></div>').join('') + '</div><div class="notice warning">' + icon('info') + '<span>目标中的同名文件可能被覆盖。预演不锁定远端，提交时需再次验证规格；本次不删除目标文件。</span></div><label class="acknowledge"><input type="checkbox" aria-label="确认复制范围和覆盖策略" data-action="acknowledge"' + (state.confirmed ? ' checked' : '') + '>我已核对复制方向、所选范围及同名覆盖策略</label></div><footer class="drawer-footer">' + button('返回调整','compare') + button('确认并开始复制','submit-copy','right','primary',!state.confirmed) + '</footer></section></div>';
}
function transfers(state) {
  const unknown = state.key === 'uncertain' && !state.reconciled;
  const status = unknown ? '待核对' : state.reconciled ? '已完成 · 示例核对结果' : state.cancelRequested ? '取消请求已提交' : '正在复制';
  return '<div class="overlay"><section class="drawer transfers"><header class="drawer-header"><div><h2>传输列表</h2><p>沿用原有入口 · 无需离开文件浏览</p></div>' + tool('close','关闭传输列表','close-overlay') + '</header><div class="drawer-body"><div class="subtabs"><button class="active">全部</button><button data-action="active-tasks">进行中 ' + (unknown || state.reconciled ? 0 : 1) + '</button><button data-action="uncertain">待核对 ' + (unknown ? 1 : 0) + '</button></div><button class="transfer-card selected-transfer" data-action="run-detail"><div class="transfer-card-top"><strong>' + escape(state.runTaskName || (state.submitted ? '所选文件复制' : '媒体资源备份')) + '</strong><span class="' + (unknown ? 'warning-text' : 'blue-text') + '">' + status + '</span></div><p>' + escape(state.runSource || sourceLocation(state)) + ' ' + icon('right') + ' ' + escape(state.runTarget || targetLocation(state)) + '</p><div class="progress"><span style="width:' + (state.reconciled ? 100 : 65) + '%"></span></div><div class="transfer-card-bottom"><span>' + (state.reconciled ? '3 / 3 个文件 · 86.3 MB' : '已完成 1 / 3 个文件 · 56.1 / 86.3 MB') + '</span><span>' + (state.runTaskOptions ? '模拟进度 · 非真实传输' : unknown ? '执行节点连接中断' : state.reconciled ? '核对完成' : state.cancelRequested ? '等待执行节点确认' : '8.4 MB/s · 约 4 秒') + '</span></div></button><div class="run-details"><div class="section-heading"><h3>运行详情</h3><span class="muted">run-demo-0142</span></div><div class="details-grid">' + field('执行位置','本机桌面') + field('操作','复制 · 不删除目标') + field('开始时间','今天 16:42:08') + field('同名文件','覆盖前重新验证') + '</div>' + (unknown ? '<div class="notice warning">' + icon('info') + '<div><strong>连接中断不等于任务失败</strong><p>暂时无法确认执行结果。请先重新连接并核对，避免重复提交相同文件。</p>' + button('重新连接并核对','reconcile','refresh') + '</div></div>' : state.reconciled ? '<div class="notice success">' + icon('check') + '示例核对完成：3 个文件已复制，无需重试。</div>' : '<div class="run-file"><span>当前文件</span><strong>brand-assets.zip</strong><span class="muted">正在复制</span></div>') + '<div class="inline-actions">' + button('查看文件结果','file-results','log') + button('查看运行日志','run-log','log') + button(unknown ? '核对后可重试' : '请求取消','cancel-run','', '', unknown || state.cancelRequested || state.reconciled) + '</div></div><button class="transfer-card quiet-transfer" data-action="legacy"><div class="transfer-card-top"><strong>历史上传</strong><span class="muted">已完成</span></div><p>hero-desktop.webp · 原有传输记录</p></button></div><footer class="drawer-footer"><span class="muted">' + (state.submitted ? '示例运行已创建，未执行真实文件操作' : '本页为示例数据，不连接真实存储') + '</span><span class="spacer"></span>' + button('返回文件浏览','close-overlay') + '</footer></section></div>';
}
function connectionForm(state) {
  return '<div class="settings-columns"><aside class="connection-master"><div class="section-heading"><h3>存储连接 <span class="muted">3</span></h3>' + button('新建','new-connection','plus','primary') + '</div><label class="search">' + icon('search') + '<input aria-label="搜索连接" placeholder="搜索连接名、节点或分组..."></label>' + connections.map(name=>'<button class="connection-card' + (state.connection === name ? ' selected-connection' : '') + '" data-action="config-connection" data-value="' + name + '"><div>' + icon('cloud') + '<strong>' + name + '</strong><span class="spacer"></span><span class="status-dot"></span></div><p>https://' + (name === '生产存储' ? 's3' : name === '备份存储' ? 'backup' : 'minio') + '.example.invalid</p><span class="subtle-tag">' + (name === '测试 MinIO' ? '开发环境' : '生产环境') + '</span><span class="subtle-tag">S3 兼容</span></button>').join('') + '<div class="master-footer">' + button('导入连接','import','download') + '</div></aside><section class="connection-detail"><div class="connection-title"><div><h2>' + escape(state.connection) + '</h2><p>连接、凭据与挂载仍在同一个配置中心维护</p></div><span class="spacer"></span>' + button('测试连接','test-connection','refresh') + button('保存','save-settings','','primary') + '</div><nav class="detail-tabs">' + ['基本信息','挂载设置','高级配置'].map(name=>'<button class="' + (state.connectionTab === name ? 'active' : '') + '" data-action="connection-tab" data-value="' + name + '">' + name + '</button>').join('') + '</nav>' + (state.connectionTab === '挂载设置' ? mountForm() : state.connectionTab === '高级配置' ? '<div class="form-content"><h3>访问与传输</h3>' + field('只读访问','关闭') + field('连接超时','30 秒') + field('重试次数','3 次') + field('操作日志',button('查看此连接日志','connection-audit','log')) + '<p class="help">高级设置按需展开，不进入文件浏览主界面。</p></div>' : '<div class="form-content"><div class="form-grid">' + field('连接名称','<input aria-label="连接名称" value="' + escape(state.connection) + '">') + field('分组','<select aria-label="连接分组"><option>生产环境</option><option>开发环境</option></select>') + '</div>' + field('Endpoint','<input aria-label="Endpoint" value="https://' + (state.connection === '备份存储' ? 'backup' : 's3') + '.example.invalid">') + '<div class="form-grid">' + field('Access Key','<input aria-label="Access Key" value="DEMO_ACCESS_KEY" autocomplete="off">') + field('Secret Key','<input aria-label="Secret Key" type="password" value="demo-secret-not-real" autocomplete="off">') + '</div><div class="form-grid">' + field('Bucket 范围','<input aria-label="Bucket 范围" value="全部 Bucket">') + field('区域','<input aria-label="区域" value="us-east-1">') + '</div><h3>执行位置</h3>' + field('访问此连接','<select aria-label="执行位置"><option>本机桌面 · 默认</option><option disabled>远程节点 · 待接入</option></select>') + '<p class="help">连接与执行节点分开建模；本机路径不会被当作服务器路径。</p><div class="form-divider"></div><div class="section-heading"><div><h3>需要挂载为本地磁盘？</h3><p class="muted">沿用原有挂载入口，VFS 缓存不混入复制队列。</p></div>' + button('设置挂载','mounts','folder') + '</div></div>') + '</section></div>';
}
function mountForm() {
  return '<div class="form-content"><div class="section-heading"><div><h3>挂载目标</h3><p class="muted">按连接配置，文件浏览侧栏仍可快捷开关</p></div>' + button('添加挂载','add-mount','plus') + '</div><div class="mount-row">' + icon('folder') + '<div><strong>media-assets / 2026</strong><p class="muted">M:\\Media · 本机桌面</p></div><span class="spacer"></span><span class="status-dot"></span><span>已挂载</span>' + button('打开目录','open-mount') + '</div><h3>缓存与访问</h3><div class="form-grid">' + field('VFS 缓存模式','<select aria-label="缓存模式"><option>Writes · 写入时缓存</option><option>Full · 完整缓存</option></select>') + field('最大缓存','<input aria-label="最大缓存" value="20 GB">') + '</div>' + field('缓存目录','<input aria-label="缓存目录" value="C:\\Users\\demo\\AppData\\Local\\BucketView\\cache">') + '<p class="help">挂载状态、缓存空间与复制任务独立展示，不使用同一完成进度。</p></div>';
}
function settings(state) {
  const tabs = ['连接管理','扩展插件','系统设置','关于'];
  let content = connectionForm(state);
  if (state.settingTab === '扩展插件') content = '<div class="simple-settings"><h2>扩展插件</h2><p class="muted">延续现有插件中心，不新增一级导航。</p><div class="mount-row">' + icon('folder') + '<div><strong>rclone 挂载支持</strong><p class="muted">管理依赖版本与安装状态</p></div><span class="spacer"></span><span>示例已安装</span></div></div>';
  if (state.settingTab === '系统设置') content = '<div class="simple-settings"><h2>系统设置</h2><nav class="detail-tabs">' + ['通用','执行节点','操作日志'].map(name=>'<button class="' + (state.systemSection === name || (!state.systemSection && name === '通用') ? 'active' : '') + '" data-action="system-section" data-value="' + name + '">' + name + '</button>').join('') + '</nav>' + (state.systemSection === '操作日志' ? '<h3>操作日志</h3><div class="log-row">16:42:08　创建复制运行　run-demo-0142</div><div class="log-row">16:41:52　确认复制范围　3 个文件</div><p class="help">所有记录均为演示数据。</p>' : state.systemSection === '执行节点' ? '<h3>执行节点</h3><div class="mount-row">' + icon('home') + '<strong>本机桌面</strong><span class="spacer"></span><span>当前默认</span></div><p class="help">远程节点接入后在这里维护，不作为文件浏览的一级导航。</p>' : '<h3>显示与行为</h3>' + field('默认布局','单面板文件浏览 · 保留存储 Tab') + field('主题','沿用系统与现有连接主题色') + field('危险操作','需要确认操作范围与影响')) + '</div>';
  if (state.settingTab === '关于') content = '<div class="simple-settings"><h2>BucketView</h2><p>文件浏览器延续版 · 产品原型 v0.2</p><p class="muted">保留已有操作习惯，让新能力按需出现。</p><p class="help">本原型不执行真实网络、挂载或传输操作。</p></div>';
  return '<section class="settings-overlay"><header class="settings-header"><div class="settings-heading">' + button('返回','close-overlay','left') + '<span class="muted">/</span><h2>配置中心</h2></div><nav class="settings-nav">' + tabs.map(name=>'<button class="' + (state.settingTab === name ? 'active' : '') + '" data-action="setting-tab" data-value="' + name + '">' + name + '</button>').join('') + '</nav></header>' + content + '</section>';
}
export function render(key = 'browse', suppliedState) {
  const state = suppliedState || initialState(key);
  return '<div class="app"><header class="titlebar"><div class="app-brand">' + icon('bucket') + '<strong>BucketView</strong></div><span class="title-caption">文件与任务工作台</span><span class="spacer"></span><span class="prototype-label">交互原型 · 示例数据</span><span class="window-controls">—　□　×</span></header><div class="app-layout"' + (['preflight','transfers','uncertain','settings','mounts','task-preset'].includes(state.key) ? ' inert aria-hidden="true"' : '') + '>' + sidebar(state) + (taskUI.routes.includes(state.key) ? taskUI.render(state, tabbar(state)) : browser(state)) + '</div>' + (state.key === 'preflight' ? preflight(state) : ['transfers','uncertain'].includes(state.key) ? transfers(state) : ['settings','mounts'].includes(state.key) ? settings(state) : '') + taskUI.overlay(state) + '<div class="toast" role="status" aria-live="polite"></div></div>';
}
if (typeof document !== 'undefined') {
  const app = document.querySelector('#app');
  let state = initialState(screens.some(screen=>screen.key === location.hash.slice(1)) ? location.hash.slice(1) : 'browse');
  let toastTimer;
  const draw = () => { app.innerHTML = render(state.key, state); };
  const notify = message => { const toast = document.querySelector('.toast'); clearTimeout(toastTimer); toast.textContent = message; toast.classList.add('visible'); toastTimer = setTimeout(()=>toast.classList.remove('visible'),4000); };
  const navigate = key => { state.key = key; if (location.hash !== '#' + key) history.pushState(null,'','#' + key); draw(); };
  const selectRows = () => directoryRows(state.folder).map(row=>row[0]);
  const saveSession = () => { state.sessions[state.tab] = { folder: state.folder, previousFolder: state.previousFolder, filter: state.filter, selected: [...state.selected], treeExpanded: [...state.treeExpanded], treeHidden: state.treeHidden }; };
  const restoreSession = name => { const session = state.sessions[name]; state.tab = name; state.folder = session?.folder || ''; state.previousFolder = session?.previousFolder || ''; state.filter = session?.filter || ''; state.selected = new Set(session?.selected || []); state.treeExpanded = new Set(session?.treeExpanded || ['']); state.treeHidden = session?.treeHidden || false; };
  const openDirectory = (path, target = false) => {
    if (target) { state.targetPreviousFolder = state.targetFolder; state.targetFolder = path; }
    else { state.previousFolder = state.folder; state.folder = path; state.selected.clear(); }
    const expanded = target ? state.targetTreeExpanded : state.treeExpanded;
    expanded.add('');
    path.split('/').slice(0,-1).forEach((segment,index,segments)=>expanded.add(segments.slice(0,index+1).join('/')));
    state.confirmed = false;
    draw();
  };
  app.addEventListener('click', event => {
    const control = event.target.closest('[data-action]');
    if (!control || control.disabled) return;
    const action = control.dataset.action;
    const value = control.dataset.value;
    if (taskUI.action(action, value, state, { navigate, draw, notify })) return;
    if (action === 'directory-visibility') { if (control.dataset.side === 'target') state.targetTreeHidden = !state.targetTreeHidden; else state.treeHidden = !state.treeHidden; draw(); return; }
    if (action === 'directory-toggle') { const expanded = control.dataset.side === 'target' ? state.targetTreeExpanded : state.treeExpanded; if (expanded.has(value)) expanded.delete(value); else expanded.add(value); draw(); return; }
    if (action === 'directory-open') { openDirectory(value, control.dataset.side === 'target'); return; }
    if (['select','select-all','acknowledge'].includes(action)) return;
    if (action === 'tab') { saveSession(); restoreSession(value); if (!state.tabs.includes(value)) state.tabs.push(value); if (taskUI.routes.includes(state.key)) navigate('browse'); else draw(); }
    else if (action === 'close-tab') { saveSession(); state.tabs = state.tabs.filter(name=>name !== value); delete state.sessions[value]; if (state.tab === value) restoreSession(state.tabs[0] || ''); draw(); }
    else if (action === 'collapse') { state.collapsed = !state.collapsed; draw(); }
    else if (action === 'target-folder') openDirectory(childPath(state.targetFolder, value), true);
    else if (action === 'target-back') openDirectory(parentPath(state.targetFolder), true);
    else if (action === 'target-forward') openDirectory(state.targetPreviousFolder || '', true);
    else if (action === 'folder') openDirectory(childPath(state.folder, value));
    else if (action === 'root') openDirectory('');
    else if (action === 'back') openDirectory(parentPath(state.folder));
    else if (action === 'forward') openDirectory(state.previousFolder);
    else if (action === 'compare-filter') { state.compareFilter = value; draw(); }
    else if (action === 'compare') { state.confirmed = false; navigate('compare'); }
    else if (action === 'preflight') { if (state.selected.size) { state.confirmed = false; navigate('preflight'); } }
    else if (action === 'submit-copy') { if (state.confirmed) { state.submitted = true; state.runSource = sourceLocation(state); state.runTarget = targetLocation(state); state.overlayReturn = 'compare'; navigate('transfers'); } }
    else if (action === 'transfers') { state.overlayReturn = state.key; navigate('transfers'); }
    else if (action === 'close-overlay') navigate(state.overlayReturn || 'browse');
    else if (action === 'settings') { state.overlayReturn = state.key; state.settingTab = '连接管理'; navigate('settings'); }
    else if (action === 'mounts') { state.connectionTab = '挂载设置'; navigate('mounts'); }
    else if (action === 'setting-tab') { state.settingTab = value; draw(); }
    else if (action === 'connection-tab') { state.connectionTab = value; draw(); }
    else if (action === 'config-connection') { state.connection = value; draw(); }
    else if (action === 'system-section') { state.systemSection = value; draw(); }
    else if (action === 'audit') { state.overlayReturn = state.key; state.settingTab = '系统设置'; state.systemSection = '操作日志'; navigate('settings'); }
    else if (action === 'uncertain') { state.reconciled = false; navigate('uncertain'); }
    else if (action === 'reconcile') { state.reconciled = true; draw(); }
    else if (action === 'cancel-run') { state.cancelRequested = true; draw(); notify('示例：已发出取消请求，等待执行节点确认，并非立即取消成功。'); }
    else if (action === 'active-tasks') { state.reconciled = false; navigate('transfers'); }
    else if (action === 'browse') navigate('browse');
    else {
      const messages = { refresh:'示例：文件列表已刷新。', preview:'复用现有预览与对象属性入口；生产实现继续使用已有预览组件。', share:'复用现有分享链接交互；此原型不会创建真实链接。', upload:'复用现有上传选择器与队列；此原型不上传文件。', download:'复用现有下载流程；此原型不下载文件。', delete:'危险操作保留原有确认；未删除任何文件。', 'new-connection':'复用现有新建连接表单；此版重点验证导航与动线。', import:'保留 MC Config 与分享连接导入入口。', 'test-connection':'示例连接，不访问网络；真实实现沿用现有连接测试。', 'save-settings':'演示反馈：配置不会写入生产应用。', theme:'沿用现有明暗主题和连接主题色；本轮先评审浅色布局。', 'path-info':'保留现有路径编辑、复制路径与历史记录。', 'target-root':'目标面板使用独立导航会话；此版展示固定目标路径。', 'add-mount':'沿用现有添加挂载配置表单；本原型不挂载磁盘。', 'open-mount':'沿用现有打开本地目录能力；本原型不访问文件系统。', 'run-detail':'下方显示此运行的执行位置、覆盖策略与当前文件。', 'file-results':'示例结果：autumn-cover.png 已复制；brand-assets.zip 复制中；catalog-2026.pdf 待传输。', 'run-log':'示例日志：运行已创建 → 范围核对 → 复制中。', 'connection-audit':'此连接的操作日志将沿用原有审计入口。', legacy:'保留已有上传、下载历史，不伪装成新运行记录。' };
      notify(messages[action] || '此处延续现有交互。');
    }
  });
  app.addEventListener('change', event => {
    const control = event.target;
    const taskChange = taskUI.inputEvent(control, state);
    if (taskChange) { if (taskChange === 'draw') draw(); return; }
    if (control.dataset.action === 'select') { if (control.checked) state.selected.add(control.dataset.value); else state.selected.delete(control.dataset.value); draw(); }
    if (control.dataset.action === 'select-all') { if (control.checked) selectRows().filter(name=>name.toLowerCase().includes(state.filter.toLowerCase())).filter(name=>state.compareFilter === 'all' || (state.compareFilter === 'different' ? name === 'brand-assets.zip' : name === 'autumn-cover.png')).forEach(name=>state.selected.add(name)); else state.selected.clear(); draw(); }
    if (control.dataset.action === 'acknowledge') { state.confirmed = control.checked; draw(); }
    if (control.getAttribute('aria-label') === '选择目标连接') { state.target = control.value; state.targetFolder = ''; state.targetPreviousFolder = ''; state.targetTreeExpanded = new Set(['']); state.targetFilter = ''; state.targetTreeHidden = false; state.confirmed = false; draw(); }
  });
  app.addEventListener('input', event => {
    const taskChange = taskUI.inputEvent(event.target, state);
    if (taskChange) {
      if (taskChange === 'draw') draw();
      if (taskChange === 'search') { const cursor = event.target.selectionStart; draw(); const search = app.querySelector('[data-task-search]'); search.focus(); search.setSelectionRange(cursor,cursor); }
      return;
    }
    if (!event.target.matches('[aria-label="搜索文件名"], .pane-search input')) return;
    const label = event.target.getAttribute('aria-label');
    if (event.target.dataset.side === 'target') state.targetFilter = event.target.value;
    else state.filter = event.target.value;
    const cursor = event.target.selectionStart;
    draw();
    const input = app.querySelector('[aria-label="' + label + '"]');
    input.focus(); input.setSelectionRange(cursor,cursor);
  });
  window.addEventListener('popstate',()=>{ state = initialState(screens.some(screen=>screen.key === location.hash.slice(1)) ? location.hash.slice(1) : 'browse'); draw(); });
  draw();
}
