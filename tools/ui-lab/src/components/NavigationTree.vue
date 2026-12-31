<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ChevronRight, Copy, Database, Folder, FolderClosed, FolderOpen, ListPlus, RefreshCw } from '@lucide/vue';
import { DIRECTORY_DOM_LIMIT, directoryNodeId, directoryRows } from '../../../../src/common/directory-navigation';
import { useLabWorkspace } from '../workspace';
import type { LabPane } from '../workspace';
import { useDemo } from '../demo';
import { copyContextPath, usePaneMenuScope } from '../context-menu';
import type { ContextAction } from '../context-menu';
import WorkbenchContextMenu from './WorkbenchContextMenu.vue';

const props = defineProps<{ pane: LabPane; sideLabel: string }>();
const workspace = useLabWorkspace();
const demo = useDemo();
const menuScope = usePaneMenuScope(() => props.pane);
const contextNodeId = ref<string>();
const contextNode = computed(() => props.pane.treeNodes.get(contextNodeId.value || ''));
const menuActions = computed<ContextAction[]>(() => {
  const node = contextNode.value;
  if (!node) return [];
  const expanded = props.pane.expandedNodeIds.has(node.nodeId);
  return [
    { label: '打开目录', icon: FolderOpen, run: () => workspace.navigate(props.pane, node.location) },
    { label: expanded ? '收起目录' : '展开目录', icon: expanded ? FolderClosed : FolderOpen, run: () => toggle(node.nodeId) },
    { label: '以此目录创建任务', icon: ListPlus, run: () => demo.taskFromPane(props.pane, node.location.prefix, [], node.location.bucket), disabled: !node.location.bucket, separator: true },
    { label: '复制目录路径', icon: Copy, run: () => { void copyContextPath(`${node.location.bucket}/${node.location.prefix}`); }, disabled: !node.location.bucket },
    { label: '刷新目录内容', icon: RefreshCw, run: () => {
      if (node.nodeId === selected.value) void workspace.loadPage(props.pane);
      else workspace.navigate(props.pane, node.location);
    }, disabled: props.pane.browserState!.window.status === 'loading', separator: true },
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
let observer: ResizeObserver;

function toggle(nodeId: string) {
  if (props.pane.expandedNodeIds.has(nodeId)) props.pane.expandedNodeIds.delete(nodeId);
  else workspace.expand(props.pane, nodeId);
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
  [...(nodes || [])].find(node => node.dataset.nodeId === nodeId)?.focus();
}

function keydown(event: KeyboardEvent, nodeId: string) {
  const index = rows.value.findIndex(row => row.nodeId === nodeId);
  const node = props.pane.treeNodes.get(nodeId)!;
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'ArrowDown') void focusNode(rows.value[Math.min(index + 1, rows.value.length - 1)].nodeId);
  else if (event.key === 'ArrowUp') void focusNode(rows.value[Math.max(index - 1, 0)].nodeId);
  else if (event.key === 'Home') void focusNode(rows.value[0].nodeId);
  else if (event.key === 'End') void focusNode(rows.value.at(-1)!.nodeId);
  else if (event.key === 'ArrowRight') {
    if (!props.pane.expandedNodeIds.has(nodeId)) workspace.expand(props.pane, nodeId);
    else if (node.childNodeIds[0]) void focusNode(node.childNodeIds[0]);
  } else if (event.key === 'ArrowLeft') {
    if (props.pane.expandedNodeIds.has(nodeId)) props.pane.expandedNodeIds.delete(nodeId);
    else if (node.parentNodeId) void focusNode(node.parentNodeId);
  } else workspace.navigate(props.pane, node.location);
}

watch(rows, current => {
  if (!current.some(row => row.nodeId === focused.value)) focused.value = current[0]?.nodeId ?? null;
});
onMounted(() => {
  observer = new ResizeObserver(() => { height.value = viewport.value?.clientHeight || 600; });
  observer.observe(viewport.value!);
});
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <WorkbenchContextMenu :title="contextNode?.label || '目录导航'" :actions="menuActions" :scope="menuScope" @request="contextMenu">
  <aside class="directory-navigator" :aria-label="sideLabel + '目录导航'" tabindex="-1" data-context-target>
    <div class="section-label">目录导航</div>
    <div class="tree-connection"><span class="connection-badge small">{{ workspace.connection(pane).badge }}</span>{{ workspace.connection(pane).displayName }}</div>
    <div ref="viewport" class="tree-viewport" role="tree" :aria-label="sideLabel + '存储目录'" @scroll="scrollTop = viewport!.scrollTop">
      <div :style="{ paddingTop: start * rowHeight + 'px', paddingBottom: Math.max(0, rows.length - end) * rowHeight + 'px' }" role="none">
        <div v-for="row in rows.slice(start, end)" :key="row.nodeId" role="treeitem" class="tree-row"
          data-context-target
          :class="{ selected: row.nodeId === selected }" :data-node-id="row.nodeId" :aria-label="pane.treeNodes.get(row.nodeId)!.label"
          :aria-level="row.depth + 1" :aria-selected="row.nodeId === selected" :aria-expanded="pane.expandedNodeIds.has(row.nodeId)"
          :aria-posinset="pane.treeNodes.get(row.nodeId)!.parentNodeId ? pane.treeNodes.get(pane.treeNodes.get(row.nodeId)!.parentNodeId!)!.childNodeIds.indexOf(row.nodeId) + 1 : 1"
          :aria-setsize="pane.treeNodes.get(row.nodeId)!.parentNodeId ? pane.treeNodes.get(pane.treeNodes.get(row.nodeId)!.parentNodeId!)!.childNodeIds.length : 1"
          :tabindex="row.nodeId === focused ? 0 : -1" :style="{ paddingLeft: 8 + row.depth * 14 + 'px' }"
          @focus="focused = row.nodeId" @keydown="keydown($event, row.nodeId)" @click="workspace.navigate(pane, pane.treeNodes.get(row.nodeId)!.location)">
          <button type="button" class="tree-expand" tabindex="-1" :aria-label="(pane.expandedNodeIds.has(row.nodeId) ? '收起 ' : '展开 ') + pane.treeNodes.get(row.nodeId)!.label"
            @click.stop="toggle(row.nodeId)"><ChevronRight :size="13" :class="{ expanded: pane.expandedNodeIds.has(row.nodeId) }" /></button>
          <component :is="row.nodeId === pane.treeRootNodeId ? Database : pane.expandedNodeIds.has(row.nodeId) ? FolderOpen : Folder" :size="14" class="folder-icon" />
          <span class="truncate" :title="pane.treeNodes.get(row.nodeId)!.label">{{ pane.treeNodes.get(row.nodeId)!.label }}</span>
        </div>
      </div>
    </div>
    <footer class="tree-hint">展开分支 · 点击目录查看内容</footer>
  </aside>
  </WorkbenchContextMenu>
</template>
