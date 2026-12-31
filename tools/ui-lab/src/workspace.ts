import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { WorkspaceSession } from '../../../src/common/workspace-session';
import type { PaneSession } from '../../../src/common/workspace-session';
import { applyFilePage, beginFilePage, cancelFilePage, createFileListWindow, failFilePage, fileEntryKey, mergeVisibleSelection } from '../../../src/common/file-list-window';
import type { FileListWindow, FilePageDirection } from '../../../src/common/file-list-window';
import { applyDirectoryPage, beginDirectoryRequest, directoryNodeId, resetDirectoryTree, setDirectoryRoot } from '../../../src/common/directory-navigation';
import type { DirectoryLocation } from '../../../src/common/directory-navigation';
import { isS3LocationAllowed } from '../../../src/common/storage-connection';
import { connections, fixtureDirectories, readFixturePage } from './fixtures';
import type { LabEntry } from './fixtures';
import { pathSegments } from './raw-path';

export interface LabBrowserState {
  location: DirectoryLocation;
  window: FileListWindow<LabEntry>;
  selected: string[];
  search: string;
  scrollTop: number;
  history: DirectoryLocation[];
  historyIndex: number;
  sort: { key: 'name' | 'size' | 'modified' | null; direction: 'ascending' | 'descending' };
}
export type LabPane = PaneSession<LabBrowserState>;
export type RendererMode = 'existing' | 'tanstack';

export const useLabWorkspace = defineStore('ui-lab-workspace', () => {
  const session = reactive(new WorkspaceSession<LabBrowserState>());
  const theme = ref<'light' | 'dark'>('light');
  const renderer = ref<RendererMode>('existing');
  const delay = ref(80);
  const failNext = ref(false);
  const notice = ref('');
  const controllers = new Map<string, AbortController>();
  const source = computed(() => session.activeSourcePane);
  const target = computed(() => session.targetPaneId ? session.panes[session.targetPaneId] : undefined);

  function connection(pane: LabPane) {
    return connections.find(item => pane.endpointRef.kind === 'connection' && item.id === pane.endpointRef.connectionId)!;
  }

  function initialize(pane: LabPane) {
    const profile = connection(pane).profile;
    const scope = profile.scopePolicy;
    const rootLocation = scope.kind === 'allAuthorizedBuckets' ? { bucket: '', prefix: '' }
      : { bucket: scope.bucket, prefix: scope.kind === 'prefix' ? scope.prefix : '' };
    const initial = profile.defaultLocation;
    const location = initial ? { bucket: initial.container, prefix: initial.rawPath } : rootLocation;
    pane.browserState = { location, window: createFileListWindow<LabEntry>(), selected: [], search: '', scrollTop: 0,
      history: [location], historyIndex: 0, sort: { key: null, direction: 'ascending' } };
    const root = setDirectoryRoot(pane, { label: rootLocation.prefix || rootLocation.bucket || '全部已授权 Bucket', location: rootLocation });
    expand(pane, root.nodeId);
    reveal(pane);
  }

  function cancel(pane: LabPane) {
    controllers.get(pane.paneId)?.abort();
    controllers.delete(pane.paneId);
    if (pane.browserState) cancelFilePage(pane.browserState.window);
  }

  async function loadPage(pane: LabPane, direction: FilePageDirection = 'reset') {
    const browser = pane.browserState!;
    if (direction === 'reset') cancel(pane);
    const request = beginFilePage(browser.window, direction);
    if (!request) return;
    const owner = session.beginListRequest(pane.paneId);
    const location = browser.location;
    const controller = new AbortController();
    controllers.set(pane.paneId, controller);
    const fail = failNext.value;
    failNext.value = false;
    try {
      const response = await readFixturePage(location, request.cursor, { signal: controller.signal, delay: delay.value, fail });
      if (session.acceptsListRequest(owner) && browser.location === location) applyFilePage(browser.window, request, response.entries, response.nextCursor);
    } catch (error) {
      if (session.acceptsListRequest(owner)) failFilePage(browser.window, request,
        error instanceof DOMException && error.name === 'AbortError' ? 'REQUEST_CANCELLED' : 'READ_FAILED');
    } finally {
      if (controllers.get(pane.paneId) === controller) controllers.delete(pane.paneId);
    }
  }

  function activate(tabId: string) {
    if (session.activeSourceTabId !== tabId && source.value) cancel(source.value);
    session.activateSourceTab(tabId);
    if (source.value && !source.value.browserState!.window.pages.length) void loadPage(source.value);
  }

  function openSource(connectionId: string) {
    if (!connections.find(item => item.id === connectionId)?.profile.enabled) { notice.value = '该连接已停用。请在配置中心启用连接。'; return; }
    if (source.value) cancel(source.value);
    const item = connections.find(candidate => candidate.id === connectionId)!;
    const tab = session.openSourceTab({ kind: 'connection', connectionId }, item.label);
    const pane = session.panes[tab.paneId];
    initialize(pane);
    void loadPage(pane);
  }

  function selectConnection(connectionId: string) {
    const tab = session.findSourceTabForConnection(connectionId);
    if (tab) activate(tab.tabId);
    else openSource(connectionId);
  }

  function closeTab(tabId: string) {
    const tab = session.sourceTabs.find(candidate => candidate.tabId === tabId);
    if (tab) cancel(session.panes[tab.paneId]);
    session.closeSourceTab(tabId);
    if (source.value && !source.value.browserState!.window.pages.length) void loadPage(source.value);
  }

  function closeTarget() {
    if (target.value) cancel(target.value);
    session.closeTarget();
  }

  function openTarget(connectionId = 'backup') {
    if (!connections.find(item => item.id === connectionId)?.profile.enabled) { notice.value = '该连接已停用。请在配置中心启用连接。'; return; }
    closeTarget();
    const created = session.setTarget({ kind: 'connection', connectionId });
    const pane = session.panes[created.paneId];
    initialize(pane);
    void loadPage(pane);
  }

  function expand(pane: LabPane, nodeId: string, refresh = false) {
    const node = pane.treeNodes.get(nodeId);
    if (!node) return;
    pane.expandedNodeIds.add(nodeId);
    if (node.status !== 'idle' && !refresh) return;
    const request = beginDirectoryRequest(pane, nodeId, null);
    const entries = fixtureDirectories(node.location, pane.browserState!.location);
    for (const childId of node.childNodeIds) {
      const child = pane.treeNodes.get(childId)!;
      if (!entries.some(entry => directoryNodeId(entry.location) === childId)) entries.push(child);
    }
    applyDirectoryPage(pane, request, { entries, nextCursor: null },
      directoryNodeId(pane.browserState!.location));
  }

  function reveal(pane: LabPane) {
    const location = pane.browserState!.location;
    const root = pane.treeNodes.get(pane.treeRootNodeId!)!;
    let parent = root;
    const ancestors = [{ bucket: location.bucket, prefix: '' }, ...pathSegments(location.prefix).map(segment => ({ bucket: location.bucket, prefix: segment.prefix }))];
    for (const ancestor of ancestors) {
      if (!ancestor.bucket || directoryNodeId(ancestor) === root.nodeId || (root.location.bucket && ancestor.prefix.length < root.location.prefix.length)) continue;
      const nodeId = directoryNodeId(ancestor);
      expand(pane, parent.nodeId, !pane.treeNodes.has(nodeId));
      const node = pane.treeNodes.get(nodeId);
      if (!node) { notice.value = '目录树缓存达到上限；内容位置仍保持原始路径。'; return; }
      parent = node;
    }
    expand(pane, parent.nodeId);
  }

  function navigate(pane: LabPane, location: DirectoryLocation, appendHistory = true) {
    const profile = connection(pane).profile;
    if (!(profile.scopePolicy.kind === 'allAuthorizedBuckets' && location.bucket === '' && location.prefix === '') && !isS3LocationAllowed(profile, { connectionId: profile.id, container: location.bucket,
      rawPath: location.prefix, scopeRevision: profile.scopeRevision })) {
      notice.value = '该位置超出示例连接的访问范围；原视图保持不变。';
      return;
    }
    const browser = pane.browserState!;
    if (directoryNodeId(browser.location) === directoryNodeId(location)) return;
    cancel(pane);
    browser.location = { ...location };
    browser.window = createFileListWindow<LabEntry>();
    browser.selected = [];
    browser.search = '';
    browser.scrollTop = 0;
    if (appendHistory) {
      browser.history = browser.history.slice(0, browser.historyIndex + 1);
      browser.history.push(browser.location);
      browser.history = browser.history.slice(-100);
      browser.historyIndex = browser.history.length - 1;
    }
    session.operationRevision += 1;
    reveal(pane);
    void loadPage(pane);
  }

  function history(pane: LabPane, step: number) {
    const browser = pane.browserState!;
    const index = browser.historyIndex + step;
    if (index < 0 || index >= browser.history.length) return;
    browser.historyIndex = index;
    navigate(pane, browser.history[index], false);
  }

  function select(pane: LabPane, entries: readonly LabEntry[], selected: readonly string[]) {
    const merged = mergeVisibleSelection(pane.browserState!.selected, entries, selected);
    if (merged) pane.browserState!.selected = merged;
    else notice.value = '最多选择 1000 项；已保留原选择。';
  }

  function toggleEntry(pane: LabPane, entry: LabEntry) {
    const key = fileEntryKey(entry);
    select(pane, [entry], pane.browserState!.selected.includes(key) ? [] : [key]);
  }

  function dispose() {
    for (const pane of Object.values(session.panes)) cancel(pane);
  }

  function resetConnection(connectionId: string) {
    for (const pane of Object.values(session.panes)) {
      if (pane.endpointRef.kind !== 'connection' || pane.endpointRef.connectionId !== connectionId) continue;
      cancel(pane); resetDirectoryTree(pane); initialize(pane);
      if (pane === source.value || pane === target.value) void loadPage(pane);
    }
  }

  return { session, source, target, theme, renderer, delay, failNext, notice, connection, openSource, selectConnection,
    activate, closeTab, openTarget, closeTarget, expand, navigate, history, select, toggleEntry, loadPage, cancel, resetConnection, dispose };
});
