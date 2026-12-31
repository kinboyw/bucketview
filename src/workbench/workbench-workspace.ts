import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import type { S3StorageConnection } from '../common/storage-connection';
import { isS3LocationAllowed } from '../common/storage-connection';
import { WorkspaceSession } from '../common/workspace-session';
import type { EndpointRef } from '../common/workspace-session';
import {
  applyDirectoryPage,
  beginDirectoryRequest,
  cancelDirectoryRequests,
  DIRECTORY_PAGE_SIZE,
  directoryNodeId,
  failDirectoryRequest,
  resetDirectoryTree,
  revealDirectoryLocation,
  setDirectoryRoot,
} from '../common/directory-navigation';
import type { DirectoryEntry, DirectoryLocation } from '../common/directory-navigation';
import {
  applyFilePage,
  beginFilePage,
  cancelFilePage,
  createFileListWindow,
  failFilePage,
  FILE_LIST_PAGE_SIZE,
  fileEntryKey,
  mergeVisibleSelection,
} from '../common/file-list-window';
import type { FilePageDirection } from '../common/file-list-window';
import type { LocalRootSnapshotView, LocalRootView } from '../../electron/common/storage-workbench/local-root-ipc';
import {
  CHAIN_FOLD_CONCURRENCY,
  CHAIN_FOLD_MAX_DEPTH,
  CHAIN_FOLD_MAX_ITEMS,
  type FoldedDirectoryHint,
} from '../common/directory-chain-fold';
import { pathSegments } from './raw-path';
import type { RemoteSearchState, RendererMode, SearchScopeMode, WorkbenchBrowserState, WorkbenchEntry, WorkbenchPane } from './types';

export function createEmptyRemoteSearch(): RemoteSearchState {
  return {
    status: 'idle',
    query: '',
    requestId: '',
    entries: [],
    scannedTotal: 0,
    nextCursor: null,
    error: '',
  };
}

interface BrowseSessionRecord {
  sessionId: string;
  connectionId: string;
  revision: string;
}

export function normalizeLocalPrefix(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
  if (!cleaned) return '';
  return cleaned.endsWith('/') ? cleaned : cleaned + '/';
}

export function joinLocalAbsolutePath(rootPath: string, relativePath: string): string {
  const isWindows = /^[A-Za-z]:[\\/]/.test(rootPath);
  const sep = isWindows ? '\\' : '/';
  const trimmedRoot = rootPath.length > 3 && (rootPath.endsWith('\\') || rootPath.endsWith('/'))
    ? rootPath.slice(0, -1)
    : rootPath;
  const trimmedRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!trimmedRel) return trimmedRoot;
  const parts = trimmedRel.split('/').filter(Boolean);
  const base = trimmedRoot.endsWith(sep) ? trimmedRoot.slice(0, -1) : trimmedRoot;
  return base + sep + parts.join(sep);
}

export const useWorkbenchWorkspace = defineStore('workbench-workspace', () => {
  const session = reactive(new WorkspaceSession<WorkbenchBrowserState>());
  const connections = ref<S3StorageConnection[]>([]);
  const localRootSnapshot = ref<LocalRootSnapshotView>({ generation: 0, platform: '', takenAt: 0, roots: [] });
  const knownBuckets = reactive<Record<string, string[]>>({});
  const renderer = ref<RendererMode>('existing');
  const notice = ref('');

  const browseSessions = new Map<string, BrowseSessionRecord>();
  const pendingBrowseOpen = new Map<string, Promise<string>>();

  const localRoots = computed<readonly LocalRootView[]>(() => localRootSnapshot.value.roots);
  const enabledConnections = computed(() => connections.value.filter(item => item.enabled));
  const source = computed(() => session.activeSourcePane);
  const target = computed(() => (session.targetPaneId ? session.panes[session.targetPaneId] : undefined));

  function connectionFor(endpointRef: EndpointRef): S3StorageConnection | undefined {
    return endpointRef.kind === 'connection'
      ? connections.value.find(item => item.id === endpointRef.connectionId)
      : undefined;
  }

  function localRootFor(endpointRef: EndpointRef): LocalRootView | undefined {
    return endpointRef.kind === 'localRoot'
      ? localRoots.value.find(item => item.id === endpointRef.rootId)
      : undefined;
  }

  function endpointLabel(endpointRef: EndpointRef): string {
    if (endpointRef.kind === 'connection') return connectionFor(endpointRef)?.displayName || endpointRef.connectionId;
    if (endpointRef.kind === 'localRoot') return localRootFor(endpointRef)?.label || endpointRef.rootId;
    return endpointRef.nodeId;
  }

  function endpointBadge(endpointRef: EndpointRef): string {
    if (endpointRef.kind === 'localRoot') return '本';
    const name = endpointLabel(endpointRef);
    return name.slice(0, 1).toUpperCase() || 'S';
  }

  function describeBrowseError(code: string): string {
    const map: Record<string, string> = {
      REQUEST_CANCELLED: '已停止当前目录加载，保留已加载内容。',
      BROWSE_CONNECTION_UNAVAILABLE: '当前连接未启用或暂时不可用。',
      BROWSE_CONNECTION_CHANGED: '连接配置已更新，请点击重试刷新目录。',
      BROWSE_SESSION_CLOSED: '目录会话已过期，请点击重试重新连接。',
      BROWSE_SCOPE_DENIED: '当前路径超出连接的授权访问范围。',
      LOCAL_ROOT_NOT_FOUND: '本地目录不存在或已被移动。',
      LOCAL_ROOT_ACCESS_DENIED: '没有访问该本地目录的系统权限。',
      LOCAL_ROOT_OUTSIDE_SCOPE: '请求路径超出了已登记的本地目录范围。',
      ENDPOINT_UNREACHABLE: '无法连接到存储服务端点，请检查网络或地址配置。',
      ACCESS_DENIED: '存储服务拒绝访问，请检查密钥权限与 Bucket 范围。',
    };
    return map[code] || '读取目录失败，请检查网络连接或访问权限后重试。';
  }

  function rootLocationFor(pane: WorkbenchPane): DirectoryLocation {
    if (pane.endpointRef.kind === 'localRoot') {
      return { bucket: pane.endpointRef.rootId, prefix: '' };
    }
    const profile = connectionFor(pane.endpointRef);
    if (!profile) return { bucket: '', prefix: '' };
    const scope = profile.scopePolicy;
    return scope.kind === 'allAuthorizedBuckets'
      ? { bucket: '', prefix: '' }
      : { bucket: scope.bucket, prefix: scope.kind === 'prefix' ? scope.prefix : '' };
  }

  async function refreshCatalog(): Promise<void> {
    const [connRes, rootRes] = await Promise.allSettled([
      window.workbenchBrowse ? window.workbenchBrowse.connections() : Promise.resolve([]),
      window.workbenchLocalRoots ? window.workbenchLocalRoots.list() : Promise.resolve(null),
    ]);
    if (connRes.status === 'fulfilled') {
      connections.value = [...connRes.value];
    } else {
      notice.value = '连接配置暂时无法读取，本地目录仍可正常浏览。';
    }
    if (rootRes.status === 'fulfilled' && rootRes.value?.success) {
      localRootSnapshot.value = rootRes.value.value;
    }
  }

  function closeBrowseSession(paneId: string): void {
    const existing = browseSessions.get(paneId);
    if (!existing) return;
    browseSessions.delete(paneId);
    void window.workbenchBrowse?.close(existing.sessionId).catch(() => {});
  }

  async function ensureBrowseSession(pane: WorkbenchPane, profile: S3StorageConnection): Promise<string> {
    const existing = browseSessions.get(pane.paneId);
    if (existing && existing.connectionId === profile.id && existing.revision === profile.revision) {
      return existing.sessionId;
    }
    if (existing) closeBrowseSession(pane.paneId);
    const pending = pendingBrowseOpen.get(pane.paneId);
    if (pending) return pending;
    const promise = (async () => {
      const sessionId = await window.workbenchBrowse.open(profile.id, profile.revision);
      if (session.panes[pane.paneId] !== pane) {
        void window.workbenchBrowse.close(sessionId).catch(() => {});
        throw new Error('PANE_CLOSED');
      }
      browseSessions.set(pane.paneId, { sessionId, connectionId: profile.id, revision: profile.revision });
      return sessionId;
    })();
    pendingBrowseOpen.set(pane.paneId, promise);
    try {
      return await promise;
    } finally {
      if (pendingBrowseOpen.get(pane.paneId) === promise) pendingBrowseOpen.delete(pane.paneId);
    }
  }

  async function fetchEndpointPage(
    pane: WorkbenchPane,
    location: DirectoryLocation,
    cursor: string | null,
    pageSize: number
  ): Promise<{ entries: WorkbenchEntry[]; nextCursor: string | null }> {
    if (pane.endpointRef.kind === 'localRoot') {
      const root = localRootFor(pane.endpointRef);
      if (!root) throw new Error('LOCAL_ROOT_NOT_FOUND');
      const result = await window.workbenchLocalRoots.listEntries({
        rootId: root.id,
        relativePath: location.prefix,
        cursor,
        pageSize,
      });
      if (!result.success) throw new Error(result.error);
      return {
        entries: result.value.entries.map(item => ({
          name: item.name,
          objectName: item.relativePath,
          ...(item.type === 'directory' ? { type: 'directory' as const } : {}),
          size: item.size ?? 0,
          modified: item.lastModified ?? '',
        })),
        nextCursor: result.value.nextCursor,
      };
    }

    const profile = connectionFor(pane.endpointRef);
    if (!profile || !profile.enabled) throw new Error('BROWSE_CONNECTION_UNAVAILABLE');
    const sessionId = await ensureBrowseSession(pane, profile);
    try {
      const page = await window.workbenchBrowse.list(
        sessionId,
        { bucket: location.bucket, rawPath: location.prefix },
        cursor,
        pageSize
      );
      if (!location.bucket && !location.prefix) {
        const names = page.entries.filter(item => item.type === 'directory').map(item => item.name);
        const merged = new Set([...(knownBuckets[profile.id] || []), ...names]);
        knownBuckets[profile.id] = [...merged];
      }
      return {
        entries: page.entries.map(item => ({
          name: item.name,
          objectName: item.objectName,
          ...(item.type === 'directory' ? { type: 'directory' as const } : {}),
          size: item.size ?? 0,
          modified: item.lastModified ?? '',
          ...(!location.bucket ? { bucket: item.name } : {}),
        })),
        nextCursor: page.nextCursor,
      };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code.includes('BROWSE_SESSION_CLOSED') || code.includes('BROWSE_CONNECTION_CHANGED')) {
        browseSessions.delete(pane.paneId);
      }
      throw error;
    }
  }

  function initialize(pane: WorkbenchPane): void {
    const rootLoc = rootLocationFor(pane);
    let initial = rootLoc;
    let rootTitle = '根目录';
    if (pane.endpointRef.kind === 'connection') {
      const profile = connectionFor(pane.endpointRef);
      if (profile?.defaultLocation) {
        initial = { bucket: profile.defaultLocation.container, prefix: profile.defaultLocation.rawPath };
      }
      rootTitle = rootLoc.prefix || rootLoc.bucket || '全部已授权 Bucket';
    } else if (pane.endpointRef.kind === 'localRoot') {
      const root = localRootFor(pane.endpointRef);
      rootTitle = root?.label || pane.endpointRef.rootId;
    }

    pane.browserState = {
      location: initial,
      window: createFileListWindow<WorkbenchEntry>(),
      selected: [],
      search: '',
      scrollTop: 0,
      history: [initial],
      historyIndex: 0,
      sort: { key: null, direction: 'ascending' },
      foldedChains: {},
      searchMode: 'local',
      remoteSearch: createEmptyRemoteSearch(),
    };

    const rootNode = setDirectoryRoot(pane, { label: rootTitle, location: rootLoc });
    void expand(pane, rootNode.nodeId);
    if (initial.bucket !== rootLoc.bucket || initial.prefix !== rootLoc.prefix) {
      revealLocation(pane, initial);
    }
  }

  function revealLocation(pane: WorkbenchPane, location: DirectoryLocation): void {
    void revealDirectoryLocation(
      pane,
      location,
      (nodeId, cursor) => loadDirectoryNode(pane, nodeId, cursor),
      () => session.panes[pane.paneId] === pane
    );
  }

  function stopRemoteSearch(pane: WorkbenchPane): void {
    const browser = pane.browserState;
    if (!browser?.remoteSearch) return;
    const reqId = browser.remoteSearch.requestId;
    const existing = browseSessions.get(pane.paneId);
    if (reqId && existing && window.workbenchBrowse?.cancelSearch) {
      void window.workbenchBrowse.cancelSearch(existing.sessionId, reqId).catch(() => {});
    }
    if (browser.remoteSearch.status === 'scanning') {
      browser.remoteSearch = { ...browser.remoteSearch, status: 'done', requestId: '' };
    }
  }

  function resetRemoteSearch(pane: WorkbenchPane, switchToLocal = false): void {
    stopRemoteSearch(pane);
    if (!pane.browserState) return;
    pane.browserState.remoteSearch = createEmptyRemoteSearch();
    if (switchToLocal) {
      pane.browserState.searchMode = 'local';
      pane.browserState.search = '';
    }
  }

  function setSearchMode(pane: WorkbenchPane, mode: SearchScopeMode): void {
    const browser = pane.browserState;
    if (!browser) return;
    if (mode === 'remote' && (pane.endpointRef.kind !== 'connection' || !browser.location.bucket)) {
      notice.value = '请先进入具体的 S3 Bucket 后再启用远端递归检索。';
      return;
    }
    if (browser.searchMode === mode) return;
    resetRemoteSearch(pane, false);
    browser.searchMode = mode;
    if (mode === 'remote' && browser.search.trim()) {
      void runRemoteSearch(pane, false);
    }
  }

  async function runRemoteSearch(pane: WorkbenchPane, continueScan = false): Promise<void> {
    const browser = pane.browserState;
    if (!browser || pane.endpointRef.kind !== 'connection' || !browser.location.bucket) return;
    const query = browser.search.trim();
    if (!query) {
      resetRemoteSearch(pane, false);
      return;
    }
    if (!window.workbenchBrowse?.search) {
      notice.value = '当前环境未提供远端检索服务。';
      return;
    }
    const profile = connectionFor(pane.endpointRef);
    if (!profile || !profile.enabled) {
      notice.value = '当前连接未启用，无法执行远端检索。';
      return;
    }
    const prev = browser.remoteSearch || createEmptyRemoteSearch();
    const cursor = continueScan && prev.query === query ? prev.nextCursor : null;
    if (continueScan && !cursor) return;

    stopRemoteSearch(pane);
    const searchId = `srch-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const expectedLocation = browser.location;
    browser.searchMode = 'remote';
    browser.remoteSearch = {
      status: 'scanning',
      query,
      requestId: searchId,
      entries: cursor ? [...prev.entries] : [],
      scannedTotal: cursor ? prev.scannedTotal : 0,
      nextCursor: cursor,
      error: '',
    };

    try {
      const sessionId = await ensureBrowseSession(pane, profile);
      const page = await window.workbenchBrowse.search({
        sessionId,
        searchId,
        location: { bucket: expectedLocation.bucket, rawPath: expectedLocation.prefix },
        query,
        cursor,
        maxScanned: 5000,
      });
      if (
        session.panes[pane.paneId] !== pane ||
        browser.location !== expectedLocation ||
        browser.remoteSearch?.requestId !== searchId
      ) {
        return;
      }
      const mapped: WorkbenchEntry[] = page.entries.map(item => ({
        name: item.name,
        objectName: item.objectName,
        ...(item.type === 'directory' ? { type: 'directory' as const } : {}),
        size: item.size ?? 0,
        modified: item.lastModified ?? '',
      }));
      const dedup = new Map<string, WorkbenchEntry>();
      for (const item of browser.remoteSearch.entries) dedup.set(item.objectName, item);
      for (const item of mapped) dedup.set(item.objectName, item);
      browser.remoteSearch = {
        status: 'done',
        query,
        requestId: '',
        entries: [...dedup.values()].slice(0, 1000),
        scannedTotal: browser.remoteSearch.scannedTotal + page.scannedCount,
        nextCursor: page.nextCursor,
        error: '',
      };
    } catch (error) {
      if (browser.remoteSearch?.requestId !== searchId) return;
      const code = error instanceof Error ? error.message : 'BROWSE_READ_FAILED';
      browser.remoteSearch = {
        ...browser.remoteSearch,
        status: 'error',
        requestId: '',
        error: describeBrowseError(code),
      };
    }
  }

  function cancel(pane: WorkbenchPane): void {
    cancelDirectoryRequests(pane);
    stopRemoteSearch(pane);
    if (pane.browserState) cancelFilePage(pane.browserState.window);
  }

  async function probeFoldedChains(
    pane: WorkbenchPane,
    candidates: readonly WorkbenchEntry[],
    expectedGeneration: number,
    expectedLocation: DirectoryLocation,
    expectedWinGen: number,
  ): Promise<void> {
    if (pane.endpointRef.kind !== 'connection' || !expectedLocation.bucket) return;
    const browser = pane.browserState;
    if (!browser) return;
    const dirs = candidates
      .filter(entry => entry.type === 'directory' && !!entry.objectName && !browser.foldedChains[entry.objectName])
      .slice(0, CHAIN_FOLD_MAX_ITEMS);
    if (!dirs.length) return;
    const isCurrent = () =>
      session.panes[pane.paneId] === pane
      && pane.listGeneration === expectedGeneration
      && pane.browserState?.location === expectedLocation
      && pane.browserState?.window.generation === expectedWinGen;

    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < dirs.length && isCurrent()) {
        const entry = dirs[nextIndex];
        nextIndex += 1;
        let cursor = entry.objectName;
        const tailParts: string[] = [];
        const visited = new Set<string>([cursor]);
        for (let depth = 0; depth < CHAIN_FOLD_MAX_DEPTH; depth += 1) {
          if (!isCurrent()) return;
          try {
            const resp = await fetchEndpointPage(
              pane,
              { bucket: expectedLocation.bucket, prefix: cursor },
              null,
              DIRECTORY_PAGE_SIZE,
            );
            if (!isCurrent()) return;
            if (resp.nextCursor || resp.entries.length !== 1 || resp.entries[0].type !== 'directory') break;
            const child = resp.entries[0];
            if (!child.objectName || child.objectName === cursor || visited.has(child.objectName)) break;
            visited.add(child.objectName);
            tailParts.push(child.name);
            cursor = child.objectName;
          } catch {
            break;
          }
        }
        if (!isCurrent()) return;
        if (tailParts.length > 0 && browser.foldedChains) {
          browser.foldedChains = {
            ...browser.foldedChains,
            [entry.objectName]: {
              baseObjectName: entry.objectName,
              tailText: tailParts.join('/'),
              targetPrefix: cursor,
              depth: tailParts.length,
            } satisfies FoldedDirectoryHint,
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHAIN_FOLD_CONCURRENCY, dirs.length) }, () => worker()));
  }

  async function peekDirectoryChildren(
    pane: WorkbenchPane,
    location: DirectoryLocation,
  ): Promise<{ entries: readonly WorkbenchEntry[]; nextCursor: string | null }> {
    const page = await fetchEndpointPage(pane, location, null, DIRECTORY_PAGE_SIZE);
    return {
      entries: page.entries.filter(item => item.type === 'directory'),
      nextCursor: page.nextCursor,
    };
  }

  async function loadPage(pane: WorkbenchPane, direction: FilePageDirection = 'reset'): Promise<void> {
    const browser = pane.browserState;
    if (!browser) return;
    if (direction === 'reset') {
      cancelFilePage(browser.window);
      browser.foldedChains = {};
    }
    const request = beginFilePage(browser.window, direction);
    if (!request) return;
    const owner = session.beginListRequest(pane.paneId);
    const location = browser.location;
    try {
      const response = await fetchEndpointPage(pane, location, request.cursor, FILE_LIST_PAGE_SIZE);
      if (session.acceptsListRequest(owner) && browser.location === location) {
        applyFilePage(browser.window, request, response.entries, response.nextCursor);
        if (pane.endpointRef.kind === 'connection' && location.bucket) {
          void probeFoldedChains(pane, response.entries, pane.listGeneration, location, browser.window.generation);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'READ_FAILED';
      const codeMatch = message.match(/(?:BROWSE|LOCAL_ROOT|FORBIDDEN)[A-Z0-9_]*/);
      if (session.acceptsListRequest(owner)) {
        failFilePage(browser.window, request, codeMatch?.[0] || 'READ_FAILED');
      }
    }
  }

  async function loadDirectoryNode(pane: WorkbenchPane, nodeId: string, cursor: string | null): Promise<void> {
    const node = pane.treeNodes.get(nodeId);
    if (!node) return;
    const request = beginDirectoryRequest(pane, nodeId, cursor);
    try {
      const page = await fetchEndpointPage(pane, node.location, request.cursor, DIRECTORY_PAGE_SIZE);
      const entries: DirectoryEntry[] = page.entries
        .filter(item => item.type === 'directory')
        .map(item => ({
          label: item.name,
          location: pane.endpointRef.kind === 'localRoot'
            ? { bucket: pane.endpointRef.rootId, prefix: item.objectName }
            : node.location.bucket
              ? { bucket: node.location.bucket, prefix: item.objectName }
              : { bucket: item.name, prefix: '' },
        }));
      applyDirectoryPage(pane, request, { entries, nextCursor: page.nextCursor }, directoryNodeId(pane.browserState!.location));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'READ_FAILED';
      const codeMatch = message.match(/(?:BROWSE|LOCAL_ROOT|FORBIDDEN)[A-Z0-9_]*/);
      failDirectoryRequest(pane, request, codeMatch?.[0] || 'READ_FAILED');
    }
  }

  async function expand(pane: WorkbenchPane, nodeId: string, refresh = false): Promise<void> {
    const node = pane.treeNodes.get(nodeId);
    if (!node) return;
    pane.expandedNodeIds.add(nodeId);
    if (node.status !== 'idle' && !refresh && node.status !== 'error') return;
    const cursor = refresh ? null : node.status === 'error' ? node.retryCursor : node.cursor;
    await loadDirectoryNode(pane, nodeId, cursor);
  }

  function activate(tabId: string): void {
    if (session.activeSourceTabId !== tabId && source.value) cancel(source.value);
    session.activateSourceTab(tabId);
    if (source.value && source.value.browserState && !source.value.browserState.window.pages.length) {
      void loadPage(source.value);
    }
  }

  function openSourceConnection(connectionId: string): void {
    const profile = connections.value.find(item => item.id === connectionId);
    if (!profile || !profile.enabled) {
      notice.value = '该连接已停用或不存在。请在配置中心检查连接状态。';
      return;
    }
    if (source.value) cancel(source.value);
    const tab = session.openSourceTab({ kind: 'connection', connectionId }, profile.displayName);
    const pane = session.panes[tab.paneId];
    initialize(pane);
    void loadPage(pane);
  }

  function selectConnection(connectionId: string): void {
    const tab = session.findSourceTabForConnection(connectionId);
    if (tab) activate(tab.tabId);
    else openSourceConnection(connectionId);
  }

  function openSourceLocalRoot(rootId: string): void {
    const root = localRoots.value.find(item => item.id === rootId);
    if (!root || (!root.readable && !root.writable)) {
      notice.value = '该本地根目录不可用。请在本地目录白名单中重新校验。';
      return;
    }
    if (source.value) cancel(source.value);
    const tab = session.openSourceTab({ kind: 'localRoot', rootId }, root.label);
    const pane = session.panes[tab.paneId];
    initialize(pane);
    void loadPage(pane);
  }

  function selectLocalRoot(rootId: string): void {
    const tab = session.findSourceTabForLocalRoot(rootId);
    if (tab) activate(tab.tabId);
    else openSourceLocalRoot(rootId);
  }

  function closeTab(tabId: string): void {
    const tab = session.sourceTabs.find(candidate => candidate.tabId === tabId);
    if (tab) {
      cancel(session.panes[tab.paneId]);
      closeBrowseSession(tab.paneId);
    }
    session.closeSourceTab(tabId);
    if (source.value && source.value.browserState && !source.value.browserState.window.pages.length) {
      void loadPage(source.value);
    }
  }

  function closeTarget(): void {
    if (target.value) {
      cancel(target.value);
      closeBrowseSession(target.value.paneId);
    }
    session.closeTarget();
  }

  function openTarget(endpointRef?: EndpointRef): void {
    let chosen = endpointRef;
    if (!chosen) {
      const sourceRef = source.value?.endpointRef;
      const otherConn = enabledConnections.value.find(
        item => sourceRef?.kind !== 'connection' || item.id !== sourceRef.connectionId
      ) || enabledConnections.value[0];
      if (otherConn) {
        chosen = { kind: 'connection', connectionId: otherConn.id };
      } else if (localRoots.value[0]) {
        chosen = { kind: 'localRoot', rootId: localRoots.value[0].id };
      }
    }
    if (!chosen) {
      notice.value = '没有可用的目标连接或已登记本地目录。请先在配置中心添加。';
      return;
    }
    if (chosen.kind === 'connection') {
      const profile = connectionFor(chosen);
      if (!profile || !profile.enabled) {
        notice.value = '目标连接已停用或不存在。';
        return;
      }
    } else if (chosen.kind === 'localRoot') {
      const root = localRootFor(chosen);
      if (!root) {
        notice.value = '目标本地目录未在白名单中登记。';
        return;
      }
    }
    closeTarget();
    const created = session.setTarget(chosen);
    const pane = session.panes[created.paneId];
    initialize(pane);
    void loadPage(pane);
  }

  function navigate(pane: WorkbenchPane, location: DirectoryLocation, appendHistory = true): void {
    let targetLocation = location;
    if (pane.endpointRef.kind === 'connection') {
      const profile = connectionFor(pane.endpointRef);
      if (!profile) return;
      const isVirtualRoot = profile.scopePolicy.kind === 'allAuthorizedBuckets' && location.bucket === '' && location.prefix === '';
      if (!isVirtualRoot && !isS3LocationAllowed(profile, {
        connectionId: profile.id,
        container: location.bucket,
        rawPath: location.prefix,
        scopeRevision: profile.scopeRevision,
      })) {
        notice.value = '该位置超出当前连接访问范围，已保留原视图。';
        return;
      }
    } else if (pane.endpointRef.kind === 'localRoot') {
      const cleaned = normalizeLocalPrefix(location.prefix);
      if (cleaned.split('/').some(seg => seg === '..' || seg === '.')) {
        notice.value = '无效本地相对路径，已保留原视图。';
        return;
      }
      targetLocation = { bucket: pane.endpointRef.rootId, prefix: cleaned };
    }

    const browser = pane.browserState!;
    if (directoryNodeId(browser.location) === directoryNodeId(targetLocation)) return;
    cancelFilePage(browser.window);
    resetRemoteSearch(pane, true);
    browser.location = { ...targetLocation };
    browser.window = createFileListWindow<WorkbenchEntry>();
    browser.selected = [];
    browser.search = '';
    browser.scrollTop = 0;
    browser.foldedChains = {};
    if (appendHistory) {
      browser.history = browser.history.slice(0, browser.historyIndex + 1);
      browser.history.push(browser.location);
      browser.history = browser.history.slice(-100);
      browser.historyIndex = browser.history.length - 1;
    }
    session.operationRevision += 1;
    revealLocation(pane, targetLocation);
    void loadPage(pane);
  }

  function history(pane: WorkbenchPane, step: number): void {
    const browser = pane.browserState!;
    const index = browser.historyIndex + step;
    if (index < 0 || index >= browser.history.length) return;
    browser.historyIndex = index;
    navigate(pane, browser.history[index], false);
  }

  function select(pane: WorkbenchPane, entries: readonly WorkbenchEntry[], selectedKeys: readonly string[]): void {
    const merged = mergeVisibleSelection(pane.browserState!.selected, entries, selectedKeys);
    if (merged) pane.browserState!.selected = merged;
    else notice.value = '最多同时选择 1000 项，已保留原选择。';
  }

  function toggleEntry(pane: WorkbenchPane, entry: WorkbenchEntry): void {
    const key = fileEntryKey(entry);
    select(pane, [entry], pane.browserState!.selected.includes(key) ? [] : [key]);
  }

  function resetConnection(connectionId: string): void {
    for (const pane of Object.values(session.panes)) {
      if (pane.endpointRef.kind !== 'connection' || pane.endpointRef.connectionId !== connectionId) continue;
      cancel(pane);
      closeBrowseSession(pane.paneId);
      resetDirectoryTree(pane);
      const profile = connectionFor(pane.endpointRef);
      if (!profile || !profile.enabled) continue;
      initialize(pane);
      if (pane === source.value || pane === target.value) void loadPage(pane);
    }
    const stillValid = connections.value.find(item => item.id === connectionId && item.enabled);
    if (!stillValid) session.closeConnection(connectionId);
  }

  function removeConnectionPanes(connectionId: string): void {
    for (const pane of Object.values(session.panes)) {
      if (pane.endpointRef.kind === 'connection' && pane.endpointRef.connectionId === connectionId) {
        cancel(pane);
        closeBrowseSession(pane.paneId);
      }
    }
    session.closeConnection(connectionId);
  }

  function removeLocalRootPanes(rootId: string): void {
    for (const pane of Object.values(session.panes)) {
      if (pane.endpointRef.kind === 'localRoot' && pane.endpointRef.rootId === rootId) {
        cancel(pane);
      }
    }
    session.closeLocalRoot(rootId);
  }

  function dispose(): void {
    for (const pane of Object.values(session.panes)) {
      cancel(pane);
      closeBrowseSession(pane.paneId);
    }
  }

  return {
    session,
    connections,
    enabledConnections,
    localRootSnapshot,
    localRoots,
    knownBuckets,
    renderer,
    notice,
    source,
    target,
    connectionFor,
    localRootFor,
    endpointLabel,
    endpointBadge,
    describeBrowseError,
    setSearchMode,
    runRemoteSearch,
    stopRemoteSearch,
    resetRemoteSearch,
    rootLocationFor,
    refreshCatalog,
    openSourceConnection,
    selectConnection,
    openSourceLocalRoot,
    selectLocalRoot,
    activate,
    closeTab,
    openTarget,
    closeTarget,
    expand,
    navigate,
    history,
    select,
    toggleEntry,
    loadPage,
    peekDirectoryChildren,
    cancel,
    resetConnection,
    removeConnectionPanes,
    removeLocalRootPanes,
    dispose,
  };
});
