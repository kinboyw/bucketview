<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ChevronRight, Copy, Database, Folder, FolderClosed, FolderOpen, HardDrive, ListPlus, RefreshCw } from '@lucide/vue';
import { DIRECTORY_DOM_LIMIT, directoryNodeId, directoryRows } from '../../common/directory-navigation';
import { formatSiblingDirectoryNames, type FormattedDirectoryName } from '../../common/directory-display-format';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';
import type { WorkbenchPane } from '../types';
import WorkbenchContextMenu from './WorkbenchContextMenu.vue';
import type { ContextAction } from './WorkbenchContextMenu.vue';
import DirectoryNameLabel from './DirectoryNameLabel.vue';

const props = defineProps<{ pane: WorkbenchPane; sideLabel: string }>();
const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();

const menuScope = computed(() => [
  props.pane.browserState,
  props.pane.browserState?.window.generation,
  props.pane.browserState?.location,
  workspace.session.activeSourceTabId,
  workspace.target?.paneId,
  app.section,
]);

const contextNodeId = ref<string>();
const contextNode = computed(() => props.pane.treeNodes.get(contextNodeId.value || ''));

async function copyPath(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    app.showToast('已复制路径。', 'success');
  } catch {
    workspace.notice = '无法访问剪贴板，请使用路径栏手动复制。';
  }
}

function formatNodePath(location: { bucket: string; prefix: string }): string {
  if (props.pane.endpointRef.kind === 'localRoot') {
    const root = workspace.localRootFor(props.pane.endpointRef);
    return root ? `${root.path}${location.prefix ? (root.path.endsWith('\\') || root.path.endsWith('/') ? '' : '/') + location.prefix : ''}` : location.prefix;
  }
  return `${location.bucket}/${location.prefix}`;
}

const menuActions = computed<ContextAction[]>(() => {
  const node = contextNode.value;
  if (!node) return [];
  const expanded = props.pane.expandedNodeIds.has(node.nodeId);
  const canCreateTask = props.pane.endpointRef.kind === 'localRoot' || !!node.location.bucket;
  return [
    { label: '打开目录', icon: FolderOpen, run: () => workspace.navigate(props.pane, node.location) },
    { label: expanded ? '收起目录' : '展开目录', icon: expanded ? FolderClosed : FolderOpen, run: () => toggle(node.nodeId) },
    {
      label: '以此目录创建复制任务',
      icon: ListPlus,
      run: () => app.copyFromPane(props.pane, node.location.prefix),
      disabled: !canCreateTask,
      separator: true,
    },
    {
      label: '复制目录路径',
      icon: Copy,
      run: () => { void copyPath(formatNodePath(node.location)); },
      disabled: !canCreateTask,
    },
    {
      label: '刷新目录内容',
      icon: RefreshCw,
      run: () => {
        if (node.nodeId === selected.value) void workspace.loadPage(props.pane);
        else workspace.navigate(props.pane, node.location);
      },
      disabled: props.pane.browserState?.window.status === 'loading',
      separator: true,
    },
  ];
});

function contextMenu(event: MouseEvent) {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-node-id]');
  contextNodeId.value = row?.dataset.nodeId || props.pane.treeRootNodeId || undefined;
}

const viewport = ref<HTMLElement>();
const scrollTop = ref(0);
const height = ref(600);
const focused = ref(props.pane.treeRootNodeId);
const rowHeight = 32;
const rows = computed(() => directoryRows(props.pane).filter(row => row.kind === 'node'));
const start = computed(() => Math.max(0, Math.min(Math.floor(scrollTop.value / rowHeight) - 6, rows.value.length - 1)));
const end = computed(() => Math.min(rows.value.length, start.value + Math.min(DIRECTORY_DOM_LIMIT, Math.ceil(height.value / rowHeight) + 12)));
const selected = computed(() => directoryNodeId(props.pane.browserState!.location));
const visibleTreeRows = computed(() => rows.value.slice(start.value, end.value));
const formattedLabelsByNode = computed(() => {
  const byParent = new Map<string, ReadonlyMap<string, FormattedDirectoryName>>();
  const out = new Map<string, FormattedDirectoryName>();
  for (const row of visibleTreeRows.value) {
    const node = props.pane.treeNodes.get(row.nodeId);
    if (!node) continue;
    const parentId = node.parentNodeId;
    if (!parentId) continue;
    let siblingMap = byParent.get(parentId);
    if (!siblingMap) {
      const parent = props.pane.treeNodes.get(parentId);
      const siblingNames = (parent?.childNodeIds || [])
        .map(id => props.pane.treeNodes.get(id)?.label)
        .filter((label): label is string => !!label);
      siblingMap = formatSiblingDirectoryNames(siblingNames, 24);
      byParent.set(parentId, siblingMap);
    }
    const fmt = siblingMap.get(node.label);
    if (fmt) out.set(row.nodeId, fmt);
  }
  return out;
});
function formattedLabel(nodeId: string) {
  return formattedLabelsByNode.value.get(nodeId);
}
let observer: ResizeObserver;

function toggle(nodeId: string) {
  if (props.pane.expandedNodeIds.has(nodeId)) props.pane.expandedNodeIds.delete(nodeId);
  else void workspace.expand(props.pane, nodeId);
}

async function focusNode(nodeId: string) {
  focused.value = nodeId;
  const index = rows.value.findIndex(row => row.nodeId === nodeId);
  if (viewport.value && index >= 0) {
    const top = index * rowHeight;
    if (top < viewport.value.scrollTop) viewport.value.scrollTop = top;
    else if (top + rowHeight > viewport.value.scrollTop + height.value) viewport.value.scrollTop = top + rowHeight - height.value;
    scrollTop.value = viewport.value.scrollTop;
  }
  await nextTick();
  const nodes = viewport.value?.querySelectorAll<HTMLElement>('[role="treeitem"]');
  Array.from(nodes || []).find(node => node.dataset.nodeId === nodeId)?.focus();
}

function keydown(event: KeyboardEvent, nodeId: string) {
  const index = rows.value.findIndex(row => row.nodeId === nodeId);
  const node = props.pane.treeNodes.get(nodeId);
  if (!node) return;
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'ArrowDown') void focusNode(rows.value[Math.min(index + 1, rows.value.length - 1)].nodeId);
  else if (event.key === 'ArrowUp') void focusNode(rows.value[Math.max(index - 1, 0)].nodeId);
  else if (event.key === 'Home') void focusNode(rows.value[0].nodeId);
  else if (event.key === 'End') void focusNode(rows.value.at(-1)!.nodeId);
  else if (event.key === 'ArrowRight') {
    if (!props.pane.expandedNodeIds.has(nodeId)) void workspace.expand(props.pane, nodeId);
    else if (node.childNodeIds[0]) void focusNode(node.childNodeIds[0]);
  } else if (event.key === 'ArrowLeft') {
    if (props.pane.expandedNodeIds.has(nodeId)) props.pane.expandedNodeIds.delete(nodeId);
    else if (node.parentNodeId) void focusNode(node.parentNodeId);
  } else {
    workspace.navigate(props.pane, node.location);
  }
}

watch(rows, current => {
  if (!current.some(row => row.nodeId === focused.value)) focused.value = current[0]?.nodeId ?? null;
});

onMounted(() => {
  observer = new ResizeObserver(() => { height.value = viewport.value?.clientHeight || 600; });
  if (viewport.value) observer.observe(viewport.value);
});
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <WorkbenchContextMenu :title="contextNode?.label || '目录导航'" :actions="menuActions" :scope="menuScope" @request="contextMenu">
    <aside class="directory-navigator" :aria-label="sideLabel + '目录导航'" tabindex="-1" data-context-target>
      <div class="section-label">目录导航</div>
      <div class="tree-connection">
        <span class="connection-badge small">{{ workspace.endpointBadge(pane.endpointRef) }}</span>
        <span class="bv-truncate">{{ workspace.endpointLabel(pane.endpointRef) }}</span>
      </div>
      <div ref="viewport" class="tree-viewport" role="tree" :aria-label="sideLabel + '存储目录'" @scroll="scrollTop = viewport!.scrollTop">
        <div :style="{ paddingTop: start * rowHeight + 'px', paddingBottom: Math.max(0, rows.length - end) * rowHeight + 'px' }" role="none">
          <div
            v-for="row in visibleTreeRows"
            :key="row.nodeId"
            role="treeitem"
            class="tree-row"
            data-context-target
            :class="{ selected: row.nodeId === selected }"
            :data-node-id="row.nodeId"
            :aria-label="pane.treeNodes.get(row.nodeId)!.label"
            :aria-level="row.depth + 1"
            :aria-selected="row.nodeId === selected"
            :aria-expanded="pane.expandedNodeIds.has(row.nodeId)"
            :tabindex="row.nodeId === focused ? 0 : -1"
            :style="{ paddingLeft: 8 + row.depth * 14 + 'px' }"
            @focus="focused = row.nodeId"
            @keydown="keydown($event, row.nodeId)"
            @click="workspace.navigate(pane, pane.treeNodes.get(row.nodeId)!.location)"
          >
            <button
              type="button"
              class="tree-expand"
              tabindex="-1"
              :aria-label="(pane.expandedNodeIds.has(row.nodeId) ? '收起 ' : '展开 ') + pane.treeNodes.get(row.nodeId)!.label"
              @click.stop="toggle(row.nodeId)"
            >
              <ChevronRight :size="13" :class="{ expanded: pane.expandedNodeIds.has(row.nodeId) }" />
            </button>
            <component
              :is="row.nodeId === pane.treeRootNodeId ? (pane.endpointRef.kind === 'localRoot' ? HardDrive : Database) : pane.expandedNodeIds.has(row.nodeId) ? FolderOpen : Folder"
              :size="14"
              class="folder-icon"
            />
            <span class="bv-truncate" :title="pane.treeNodes.get(row.nodeId)!.label">
              <DirectoryNameLabel
                :formatted="formattedLabel(row.nodeId)"
                :fallback="pane.treeNodes.get(row.nodeId)!.label"
              />
            </span>
          </div>
        </div>
      </div>
      <footer class="tree-hint">展开分支 · 点击目录查看内容</footer>
    </aside>
  </WorkbenchContextMenu>
</template>
