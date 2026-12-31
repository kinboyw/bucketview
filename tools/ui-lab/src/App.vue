<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { ArrowLeftRight, ChevronRight, ClipboardList, Folder, ListTodo, Moon, PanelLeftClose, PanelLeftOpen, Plus, Settings, Sun, X } from '@lucide/vue';
import { connections } from './fixtures';
import { useLabWorkspace } from './workspace';
import ResizablePair from './components/ResizablePair.vue';
import StorageView from './components/StorageView.vue';
import WorkbenchActions from './components/WorkbenchActions.vue';
import DemoTasks from './components/DemoTasks.vue';
import DemoSettings from './components/DemoSettings.vue';
import DemoOverlays from './components/DemoOverlays.vue';
import DemoPages from './components/DemoPages.vue';
import WorkbenchMenu from './components/WorkbenchMenu.vue';
import { useDemo } from './demo';
import type { DemoSection } from './demo';
import WorkbenchContextMenu from './components/WorkbenchContextMenu.vue';
import type { ContextAction } from './context-menu';

const workspace = useLabWorkspace();
const demo = useDemo();
const sidebarCollapsed = ref(false);
const canCompare = computed(() => !!workspace.source?.browserState?.location.bucket && !!workspace.target?.browserState?.location.bucket);
const connectionGroups = ['生产环境', '开发环境'];
const tabMenuScope = computed(() => [workspace.session.activeSourceTabId, ...workspace.session.sourceTabs.map(tab => tab.tabId), demo.section, demo.modal]);
const additionalPages: { label: string; section: DemoSection }[] = [
  { label: '执行节点', section: 'nodes' }, { label: '挂载管理', section: 'mounts' },
  { label: '自动化（后续）', section: 'automation' }, { label: '状态与异常演示', section: 'states' }, { label: '平台与诊断', section: 'platform' },
];

async function moveTab(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const tabs = workspace.session.sourceTabs;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  workspace.activate(tabs[next].tabId);
  await nextTick();
  document.getElementById('tab-' + tabs[next].tabId)?.focus();
}

function tabConnection(connectionId?: string) {
  return connections.find(item => item.id === connectionId);
}

function tabActions(tabId: string): ContextAction[] {
  const tabs = workspace.session.sourceTabs;
  const index = tabs.findIndex(tab => tab.tabId === tabId);
  const close = async (ids: string[]) => {
    for (const id of ids) workspace.closeTab(id);
    await nextTick();
    (document.getElementById('tab-' + workspace.session.activeSourceTabId) || document.querySelector<HTMLElement>('.connection-main'))?.focus();
  };
  return [
    { label: '关闭当前标签', icon: X, run: () => { void close([tabId]); } },
    { label: '关闭其他标签', icon: X, run: () => { void close(tabs.filter(tab => tab.tabId !== tabId).map(tab => tab.tabId)); }, disabled: tabs.length < 2 },
    { label: '关闭右侧标签', icon: X, run: () => { void close(tabs.slice(index + 1).map(tab => tab.tabId)); }, disabled: index === tabs.length - 1 },
    { label: '关闭全部源标签', icon: X, run: () => { void close(tabs.map(tab => tab.tabId)); }, separator: true },
  ];
}

function connectionActions(connectionId: string): ContextAction[] {
  return [
    { label: '在新源标签打开', icon: Plus, run: () => { workspace.openSource(connectionId); demo.section = 'files'; }, disabled: !tabConnection(connectionId)?.profile.enabled },
    { label: '编辑连接配置', icon: Settings, run: () => { demo.settingsConnectionId = connectionId; } },
  ];
}

onMounted(() => workspace.openSource('production'));
onUnmounted(workspace.dispose);
</script>

<template>
  <div class="workbench-shell" :data-theme="workspace.theme">
    <header class="titlebar"><div class="brand"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 4h16l-2 17H6L4 4Z M7 8h10 M9 12h6" /></svg><strong>BucketView</strong></div>
      <span class="title-caption">文件与任务工作台</span><span class="spacer" /><span class="lab-badge">UI 重构预览 · 示例数据 · 不执行真实传输</span></header>
    <div class="application-body">
      <aside class="connection-sidebar" :class="{ collapsed: sidebarCollapsed }" aria-label="连接侧栏">
        <nav class="app-navigation" aria-label="工作台导航">
          <button class="sidebar-action" :class="{ active: demo.section === 'files' }" :aria-current="demo.section === 'files' ? 'page' : undefined" title="文件浏览" @click="demo.section = 'files'"><Folder :size="15" /><span>文件浏览</span></button>
          <button class="sidebar-action" :class="{ active: demo.section === 'tasks' }" :aria-current="demo.section === 'tasks' ? 'page' : undefined" title="任务管理器" @click="demo.section = 'tasks'"><ListTodo :size="15" /><span>任务管理器</span></button>
        </nav>
        <div class="connection-groups">
          <section v-for="group in connectionGroups" :key="group" class="connection-group" :aria-label="group">
            <div class="section-label">{{ group }}</div>
            <WorkbenchContextMenu v-for="item in connections.filter(connection => connection.group === group)" :key="item.id" :title="item.displayName" :actions="connectionActions(item.id)" :scope="[item.profile.revision, demo.section, demo.modal]">
            <div class="connection-item" data-context-target tabindex="-1"
              :class="{ active: workspace.source?.endpointRef.kind === 'connection' && workspace.source.endpointRef.connectionId === item.id }">
              <button class="connection-main" :aria-label="'选择连接 ' + item.label" :title="item.displayName" @click="workspace.selectConnection(item.id); demo.section = 'files'">
                <span class="connection-badge">{{ item.badge }}</span><strong>{{ item.displayName }}</strong>
              </button>
              <button class="icon-button new-tab" :aria-label="'新建源标签 ' + item.label" @click="workspace.openSource(item.id); demo.section = 'files'"><Plus :size="13" /></button>
            </div></WorkbenchContextMenu>
          </section>
        </div>
        <div class="sidebar-footer">
          <button class="sidebar-action" title="传输列表" aria-label="传输列表" @click="demo.showTransfers()"><ArrowLeftRight :size="15" /><span>传输列表 <small>{{ demo.activeCount }}</small></span></button>
          <button class="sidebar-action" :class="{ active: demo.section === 'audit' }" title="操作日志" @click="demo.section = 'audit'"><ClipboardList :size="15" /><span>操作日志</span></button>
          <div class="demo-more-navigation"><WorkbenchMenu label="更多工作台" :actions="additionalPages.map(item => ({ label: item.label, run: () => demo.section = item.section }))" /><span v-if="!sidebarCollapsed" class="muted">更多工作台</span></div>
          <div class="sidebar-tools">
            <DemoSettings />
            <button class="icon-button" aria-label="切换明暗主题" title="切换明暗主题" @click="workspace.theme = workspace.theme === 'light' ? 'dark' : 'light'"><component :is="workspace.theme === 'light' ? Sun : Moon" :size="16" /></button>
            <button class="icon-button" :aria-label="sidebarCollapsed ? '展开连接侧栏' : '收起连接侧栏'" :aria-expanded="!sidebarCollapsed" @click="sidebarCollapsed = !sidebarCollapsed"><component :is="sidebarCollapsed ? PanelLeftOpen : PanelLeftClose" :size="15" /></button>
          </div>
        </div>
      </aside>
      <main class="workbench-main">
          <div class="source-tabs-bar"><div class="source-tabs" role="tablist" aria-label="源存储标签">
            <WorkbenchContextMenu v-for="(tab, index) in workspace.session.sourceTabs" :key="tab.tabId" :title="'源标签 ' + (index + 1)" :actions="tabActions(tab.tabId)" :scope="tabMenuScope">
            <div class="source-tab" data-context-target tabindex="-1" :class="{ active: tab.tabId === workspace.session.activeSourceTabId }">
              <button :id="'tab-' + tab.tabId" role="tab" :aria-selected="tab.tabId === workspace.session.activeSourceTabId" :aria-controls="tab.tabId === workspace.session.activeSourceTabId ? 'pane-' + tab.paneId : undefined"
                :tabindex="tab.tabId === workspace.session.activeSourceTabId ? 0 : -1" @click="workspace.activate(tab.tabId)" @keydown="moveTab($event, index)">
                <span class="connection-badge small">{{ tabConnection(tab.endpointRef.kind === 'connection' ? tab.endpointRef.connectionId : undefined)?.badge }}</span>
                <span>{{ tabConnection(tab.endpointRef.kind === 'connection' ? tab.endpointRef.connectionId : undefined)?.displayName || tab.label }}</span>
              </button>
              <button class="icon-button tab-close" :aria-label="'关闭源标签 ' + (index + 1)" @click="workspace.closeTab(tab.tabId)"><X :size="12" /></button>
            </div></WorkbenchContextMenu>
          </div><button class="button square-button add-tab" aria-label="新建当前连接源标签" :disabled="!workspace.source" @click="workspace.openSource(workspace.connection(workspace.source!).id)"><Plus :size="16" /></button></div>
        <div v-show="demo.section === 'files'" class="file-workbench">
          <div v-if="workspace.target" class="workspace-toolbar"><span class="workspace-description">双存储工作区 · 两侧独立导航</span><WorkbenchActions /></div>
          <div v-if="workspace.target" class="comparison-bar"><strong>目录比较</strong><span>{{ demo.compareResult ? '固定示例差异 · 仅当前缓存；不证明内容相同' : '未比较 · 两侧独立浏览，不推定内容相同' }}</span><span class="spacer" /><select v-if="demo.compareResult" v-model="demo.compareFilter" aria-label="比较结果筛选"><option value="all">全部示例</option><option value="different">有差异</option><option value="same">相同（示例）</option></select><button class="button" :disabled="!canCompare" @click="demo.compareResult = true; demo.compareFilter = 'all'">模拟比较</button></div>
          <div class="storage-workspace" :class="{ dual: workspace.target }">
            <ResizablePair v-if="workspace.target" name="源与目标存储">
              <template #first><StorageView v-if="workspace.source" :key="workspace.source.paneId" :pane="workspace.source" side="source" /><div v-else class="empty-state">从连接侧栏打开源存储；目标位置保持不变。</div></template>
              <template #second><StorageView :key="workspace.target.paneId" :pane="workspace.target" side="target" /></template>
            </ResizablePair>
            <StorageView v-else-if="workspace.source" :key="workspace.source.paneId" :pane="workspace.source" side="source" />
            <div v-else class="empty-state">从连接侧栏打开一个存储标签。</div>
          </div>
          <div v-if="workspace.target && workspace.source" class="copy-direction"><span>已选择 {{ workspace.source.browserState!.selected.length }} 项</span><span class="truncate">{{ workspace.connection(workspace.source).displayName }} / {{ workspace.source.browserState!.location.bucket || '全部已授权 Bucket' }} / {{ workspace.source.browserState!.location.prefix || '根目录' }}</span><ChevronRight :size="14" /><span class="truncate">{{ workspace.connection(workspace.target).displayName }} / {{ workspace.target.browserState!.location.bucket || '全部已授权 Bucket' }} / {{ workspace.target.browserState!.location.prefix || '根目录' }}</span><span class="spacer" /><button class="button primary" :disabled="!canCompare" @click="demo.newTask(true, false, true)">预演复制</button></div>
        </div>
        <DemoTasks v-if="demo.section === 'tasks'" />
        <DemoPages v-else-if="demo.section !== 'files'" />
        <div v-if="workspace.notice" class="inline-error workbench-notice" role="alert"><span>{{ workspace.notice }}</span><button class="text-button" @click="workspace.notice = ''">关闭提示</button></div>
      </main>
    </div>
    <DemoOverlays />
  </div>
</template>
