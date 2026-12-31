<template>
  <StorageView :pane-id="pane.paneId" side="target" @focus="workspace.session.focusedSide = 'target'"
    @dragenter.stop.prevent @dragleave.stop @dragover.stop.prevent @drop.stop.prevent
    @keydown="handleKeydown" @mouseup="handleMouseButton" @contextmenu.prevent>
    <template #navigation>
      <DirectoryNavigation v-if="!pane.treeHidden" :pane-id="pane.paneId" :rows="treeRows"
        @toggle="toggleNode" @expand="expandNode" @collapse="pane.expandedNodeIds.delete($event)"
        @navigate="navigateNode" @more="moreNode" @retry="retryNode" @refresh="refreshTree" />
    </template>
    <div class="target-toolbar">
      <a-button :aria-label="pane.treeHidden ? '显示目录导航' : '隐藏目录导航'" @click="pane.treeHidden = !pane.treeHidden">
        <MenuUnfoldOutlined v-if="pane.treeHidden" /><MenuFoldOutlined v-else />
      </a-button>
      <a-input v-model:value="state.searchKeyword" placeholder="搜索文件名" allow-clear />
      <span class="browse-only">仅浏览</span>
    </div>
    <form class="target-path" @submit.prevent="submitPath">
      <a-button aria-label="后退" :disabled="state.historyIndex <= 0" @click="moveHistory(-1)"><ArrowLeftOutlined /></a-button>
      <a-button aria-label="前进" :disabled="state.historyIndex >= state.history.length - 1" @click="moveHistory(1)"><ArrowRightOutlined /></a-button>
      <a-button aria-label="返回连接根目录" @click="navigate({ bucket: connection?.bucket || '', prefix: '' })"><HomeOutlined /></a-button>
      <a-button aria-label="刷新文件列表" @click="loadPage('reset')"><ReloadOutlined /></a-button>
      <span v-if="!connection?.bucket && state.bucket" class="target-bucket">{{ state.bucket }}</span>
      <input v-model="pathInput" aria-label="目标目录路径" placeholder="输入目录路径后回车" />
    </form>
    <p v-if="notice" class="target-notice" role="status">{{ notice }}</p>
    <ObjectTable :key="pane.paneId + ':' + state.bucket + ':' + state.currentDirectory" browse-only compact
      :data-source="visibleRows" :selected-row-keys="state.selectedRowKeys" :loading="list.status === 'loading' && !rows.length"
      :is-virtual-bucket-list="!state.bucket" :list-loading-more="list.status === 'loading'"
      :list-status="list.status" :list-error="list.errorCode" :next-continuation-token="nextFileCursor(list)"
      :list-loaded-pages="list.pages.at(-1) ? list.pages.at(-1)!.index + 1 : 0" :window-start-page="list.pages[0]?.index || 0"
      :has-previous-page="!!previousFileCursor(list)" :cached-row-count="rows.length" :selected-outside-window="selectedOutside"
      :search-keyword="state.searchKeyword" :initial-scroll-top="state.listScrollTop"
      :endpoint="connection ? `${connection.useSSL ? 'https' : 'http'}://${connection.endpoint}` : ''"
      :scope="[state.bucket, connection?.pathPrefix].filter(Boolean).join('/')"
      v-model:page-current="state.paginationCurrent" v-model:page-size="state.paginationPageSize"
      @selection-change="selectRows" @row-dblclick="openDirectory" @row-click="selectRow"
      @load-more="loadPage('next')" @load-previous="loadPage('previous')" @restart-list="loadPage('reset')"
      @retry-list="loadPage(list.retryDirection || 'reset')" @cancel-load="cancelFilePage(list)"
      @clear-selection="state.selectedRowKeys = []" @scroll-change="state.listScrollTop = $event" />
  </StorageView>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, toRaw, watch } from 'vue';
import { ArrowLeftOutlined, ArrowRightOutlined, HomeOutlined, MenuFoldOutlined, MenuUnfoldOutlined, ReloadOutlined } from '@ant-design/icons-vue';
import type { ObjectInfo, PreloadStorage } from '../../electron/preload/types';
import type { PaneSession } from '../common/workspace-session';
import type { BrowserSnapshot } from '../store/workspace';
import { createStorageBrowserTransport } from '../common/storage-browser-transport';
import { useWorkspaceStore } from '../store/workspace';
import { useConfigStore } from '../store/config';
import { useSettingStore } from '../store/setting';
import { sortObjectInfos } from '../common/object-list';
import { setDirectoryRoot, resetDirectoryTree, directoryNodeId, directoryRows, revealDirectoryLocation, beginDirectoryRequest, applyDirectoryPage, failDirectoryRequest, cancelDirectoryRequests, DIRECTORY_PAGE_SIZE } from '../common/directory-navigation';
import type { DirectoryLocation, DirectoryViewRow } from '../common/directory-navigation';
import { createFileListWindow, beginFilePage, applyFilePage, failFilePage, cancelFilePage, fileListRows, nextFileCursor, previousFileCursor, fileEntryKey, FILE_LIST_PAGE_SIZE, FILE_SELECTION_LIMIT } from '../common/file-list-window';
import type { FilePageDirection } from '../common/file-list-window';
import StorageView from './StorageView.vue';
import DirectoryNavigation from './DirectoryNavigation.vue';
import ObjectTable from './ObjectTable.vue';

const props = defineProps<{ pane: PaneSession<BrowserSnapshot> }>();
const workspace = useWorkspaceStore();
const config = useConfigStore();
const settings = useSettingStore();
const storage = (window as any).storage as PreloadStorage;
const browserTransport = createStorageBrowserTransport(storage);
const connection = computed(() => {
  const endpoint = props.pane.endpointRef;
  return endpoint.kind === 'connection' ? config.enabledConnections.find(entry => entry.id === endpoint.connectionId) : undefined;
});
const emptyState = (): BrowserSnapshot => ({ tableSource: [], listWindow: createFileListWindow<ObjectInfo>(),
  currentDirectory: '', searchDirectory: '', breadcrumbDirectory: [], searchKeyword: '', nextContinuationToken: null,
  paginationCurrent: 1, paginationPageSize: Math.max(1, Math.min(100, settings.defaultPageSize || 20)), listLoadedPages: 0,
  listScrollTop: 0, selectedRowKeys: [], bucket: connection.value?.bucket || '', history: [], historyIndex: -1, cachedAt: Date.now() });
if (!props.pane.browserState) props.pane.browserState = emptyState();
const state = computed(() => props.pane.browserState!);
const list = computed(() => state.value.listWindow);
const rows = computed(() => {
  const entries = fileListRows(list.value);
  sortObjectInfos(entries);
  return entries;
});
const visibleRows = computed(() => rows.value.filter(entry => entry.name.toLowerCase().includes(state.value.searchKeyword.trim().toLowerCase())));
const selectedOutside = computed(() => state.value.selectedRowKeys.filter(key => !rows.value.some(entry => fileEntryKey(entry) === key)).length);
const location = computed<DirectoryLocation>(() => ({ bucket: state.value.bucket, prefix: state.value.currentDirectory }));
const treeRows = computed<DirectoryViewRow[]>(() => directoryRows(props.pane).map(row => {
  const node = props.pane.treeNodes.get(row.nodeId)!;
  return { ...row, label: node.label, expanded: props.pane.expandedNodeIds.has(row.nodeId),
    selected: row.kind === 'node' && row.nodeId === directoryNodeId(location.value), errorCode: node.errorCode };
}));
const pathInput = ref(state.value.currentDirectory);
const notice = ref('');
let sessionId = '';
let disposed = false;
const pendingNodes = new Map<string, Promise<void>>();
const isAttached = () => !disposed && workspace.session.panes[props.pane.paneId] === props.pane;
const target = (bucket: string) => ({ connectionId: connection.value!.id, bucket,
  pathPrefix: connection.value!.bucket ? connection.value!.pathPrefix || '' : '' });
const errorCode = (description = '') => /access.?denied|forbidden|403/i.test(description) ? 'ACCESS_DENIED' : 'READ_FAILED';

async function loadPage(direction: FilePageDirection) {
  if (!sessionId || !connection.value || !isAttached()) return;
  const window = list.value;
  if (direction === 'reset') cancelFilePage(window);
  const request = beginFilePage(window, direction);
  if (!request) return;
  const ownerSession = sessionId;
  const ownerLocation = { ...location.value };
  const paneRequest = workspace.session.beginListRequest(props.pane.paneId);
  const isCurrent = () => isAttached() && ownerSession === sessionId && list.value === window
    && workspace.session.acceptsListRequest(paneRequest) && directoryNodeId(location.value) === directoryNodeId(ownerLocation);
  try {
    const response = await browserTransport.list(ownerSession, ownerLocation.prefix, request.cursor, {
      target: target(ownerLocation.bucket), pageSize: FILE_LIST_PAGE_SIZE,
    });
    if (!isCurrent()) return;
    if (!response.success) { failFilePage(window, request, errorCode(response.desc)); return; }
    if (applyFilePage(window, request, response.objectInfos, response.nextContinuationToken || null)) {
      state.value.paginationCurrent = Math.min(state.value.paginationCurrent,
        Math.max(1, Math.ceil(rows.value.length / state.value.paginationPageSize)));
    }
  } catch {
    if (isCurrent()) failFilePage(window, request, 'READ_FAILED');
  }
}

async function loadNode(nodeId: string, cursor: string | null = null, force = false): Promise<void> {
  const node = props.pane.treeNodes.get(nodeId);
  if (!sessionId || !node || !isAttached()) return;
  if (!force && pendingNodes.has(nodeId)) return pendingNodes.get(nodeId);
  const ownerSession = sessionId;
  const request = beginDirectoryRequest(props.pane, nodeId, cursor);
  const pending = (async () => {
    try {
      const response = await browserTransport.list(ownerSession, node.location.prefix, cursor, {
        target: target(node.location.bucket), pageSize: DIRECTORY_PAGE_SIZE,
      });
      if (!isAttached() || ownerSession !== sessionId) return;
      if (!response.success) { failDirectoryRequest(props.pane, request, errorCode(response.desc)); return; }
      const entries = response.objectInfos.filter(entry => entry.type === 'directory').map(entry => ({
        label: node.location.bucket ? entry.objectName.slice(node.location.prefix.length).replace(/\/$/, '') || '（空名称）' : entry.name,
        location: node.location.bucket ? { bucket: node.location.bucket, prefix: entry.objectName.endsWith('/') ? entry.objectName : entry.objectName + '/' }
          : { bucket: entry.objectName, prefix: '' },
      }));
      applyDirectoryPage(props.pane, request, { entries, nextCursor: response.nextContinuationToken || null }, directoryNodeId(location.value));
    } catch {
      if (isAttached() && ownerSession === sessionId) failDirectoryRequest(props.pane, request, 'READ_FAILED');
    }
  })();
  pendingNodes.set(nodeId, pending);
  await pending;
  if (pendingNodes.get(nodeId) === pending) pendingNodes.delete(nodeId);
}

function expandNode(nodeId: string) {
  props.pane.expandedNodeIds.add(nodeId);
  const node = props.pane.treeNodes.get(nodeId);
  if (node?.status === 'idle' || node?.errorCode === 'REQUEST_CANCELLED') void loadNode(nodeId, node.retryCursor);
}
function toggleNode(nodeId: string) {
  if (props.pane.expandedNodeIds.has(nodeId)) props.pane.expandedNodeIds.delete(nodeId);
  else expandNode(nodeId);
}
function moreNode(nodeId: string) {
  const node = props.pane.treeNodes.get(nodeId);
  if (node?.cursor && node.status !== 'loading') void loadNode(nodeId, node.cursor);
}
function retryNode(nodeId: string) {
  const node = props.pane.treeNodes.get(nodeId);
  if (node && node.status !== 'loading') void loadNode(nodeId, node.retryCursor).then(revealLocation);
}
async function revealLocation() {
  if (props.pane.treeHidden || !sessionId) return;
  const selected = directoryNodeId(location.value);
  const ownerSession = sessionId;
  await revealDirectoryLocation(props.pane, { ...location.value }, loadNode,
    () => isAttached() && ownerSession === sessionId && !props.pane.treeHidden && selected === directoryNodeId(location.value));
}
function refreshTree() {
  if (props.pane.treeRootNodeId) void loadNode(props.pane.treeRootNodeId, null, true).then(revealLocation);
}
function navigate(next: DirectoryLocation, addHistory = true) {
  if (next.prefix.startsWith('/') || next.prefix.includes('//')) { notice.value = '暂不支持空名称目录。当前路径保持不变。'; return; }
  cancelFilePage(list.value);
  state.value.listWindow = createFileListWindow<ObjectInfo>();
  state.value.bucket = next.bucket;
  state.value.currentDirectory = next.prefix;
  state.value.selectedRowKeys = [];
  state.value.listScrollTop = 0;
  state.value.paginationCurrent = 1;
  pathInput.value = next.prefix;
  notice.value = '';
  if (addHistory) {
    state.value.history.splice(state.value.historyIndex + 1);
    state.value.history.push({ bucket: next.bucket, path: next.prefix });
    if (state.value.history.length > 100) state.value.history.shift();
    state.value.historyIndex = state.value.history.length - 1;
  }
  workspace.session.operationRevision += 1;
  void loadPage('reset');
  void revealLocation();
}
function navigateNode(nodeId: string) {
  const node = props.pane.treeNodes.get(nodeId);
  if (node) navigate(node.location);
}
function openDirectory(entry: ObjectInfo) {
  if (entry.type !== 'directory') return;
  navigate(state.value.bucket ? { bucket: state.value.bucket, prefix: entry.objectName.endsWith('/') ? entry.objectName : entry.objectName + '/' }
    : { bucket: entry.objectName, prefix: '' });
}
function submitPath() {
  if (!state.value.bucket && pathInput.value) { notice.value = '请先选择存储桶，再输入目录路径。'; return; }
  const prefix = pathInput.value;
  navigate({ bucket: state.value.bucket, prefix: prefix && !prefix.endsWith('/') ? prefix + '/' : prefix });
}
function moveHistory(offset: number) {
  const index = state.value.historyIndex + offset;
  const entry = state.value.history[index];
  if (!entry) return;
  state.value.historyIndex = index;
  navigate({ bucket: entry.bucket, prefix: entry.path }, false);
}
function selectRows(keys: (string | number)[]) {
  if (keys.length > FILE_SELECTION_LIMIT) { notice.value = '选择超过 1000 项。未改变原选择。'; return; }
  state.value.selectedRowKeys = keys;
  notice.value = '';
}
function selectRow(event: MouseEvent, entry: ObjectInfo) {
  if ((event.target as HTMLElement).closest('input, button, .ant-checkbox-wrapper')) return;
  const key = fileEntryKey(entry);
  selectRows(event.ctrlKey || event.metaKey
    ? state.value.selectedRowKeys.includes(key) ? state.value.selectedRowKeys.filter(value => value !== key) : [...state.value.selectedRowKeys, key]
    : [key]);
}
function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's')) {
    event.preventDefault(); event.stopPropagation(); void loadPage('reset');
  }
}
function handleMouseButton(event: MouseEvent) {
  if (event.button !== 3 && event.button !== 4) return;
  event.preventDefault(); event.stopPropagation(); moveHistory(event.button === 3 ? -1 : 1);
}
function closeSession() {
  cancelFilePage(list.value);
  cancelDirectoryRequests(props.pane);
  pendingNodes.clear();
  const old = sessionId;
  sessionId = '';
  if (old) browserTransport.close(old);
}
watch(() => JSON.stringify(connection.value), () => {
  closeSession();
  resetDirectoryTree(props.pane);
  props.pane.browserState = emptyState();
  pathInput.value = '';
  if (!connection.value) return;
  try {
    sessionId = browserTransport.open(structuredClone(toRaw(connection.value)));
    const root = setDirectoryRoot(props.pane, { label: connection.value.bucket || '存储桶', location: { bucket: connection.value.bucket || '', prefix: '' } });
    if (!props.pane.treeHidden) void loadNode(root.nodeId);
    navigate({ bucket: connection.value.bucket || '', prefix: '' });
  } catch { notice.value = '目标浏览会话创建失败。请重新选择目标连接。'; }
}, { immediate: true });
watch(() => props.pane.treeHidden, hidden => {
  if (hidden) { cancelDirectoryRequests(props.pane); pendingNodes.clear(); }
  else {
    const root = props.pane.treeRootNodeId ? props.pane.treeNodes.get(props.pane.treeRootNodeId) : undefined;
    if (root?.status === 'idle' || root?.errorCode === 'REQUEST_CANCELLED') void loadNode(root.nodeId, root.retryCursor).then(revealLocation);
    else void revealLocation();
  }
});
watch(() => [state.value.searchKeyword, state.value.paginationPageSize], () => { state.value.paginationCurrent = 1; });
onUnmounted(() => { disposed = true; closeSession(); });
</script>

<style scoped>
.target-toolbar, .target-path { display: flex; align-items: center; gap: 6px; padding: 8px; border-bottom: 1px solid var(--ant-color-border-secondary); }
.target-toolbar :deep(.ant-input-affix-wrapper) { flex: 1; min-width: 80px; }
.browse-only, .target-bucket { flex-shrink: 0; color: var(--ant-color-text-secondary); font-size: 12px; }
.target-path input { width: 0; flex: 1; min-width: 60px; background: transparent; color: var(--ant-color-text); border: 1px solid var(--ant-color-border); border-radius: 4px; padding: 5px 7px; }
.target-path .ant-btn { padding: 4px 7px; }
.target-toolbar .ant-btn, .target-path .ant-btn { color: var(--ant-color-text-secondary); background: var(--ant-color-bg-container); border-color: var(--ant-color-border); }
.target-toolbar .ant-btn:disabled, .target-path .ant-btn:disabled { color: var(--ant-color-text-disabled); }
.target-notice { padding: 4px 10px; margin: 0; color: var(--ant-color-error); }
</style>
