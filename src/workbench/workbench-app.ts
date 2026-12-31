import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import type {
  ConnectionGroupColorId,
  ConnectionGroupEntry,
  ConnectionTestResult,
  CredentialSummary,
  SaveConnectionRequest,
} from '../../electron/common/storage-workbench/connection-ipc';
import type { CopyRunCursor, CopyRunDetail, CopyRunStatus, CopyRunSummary, PolicyPreset, TaskDefinition, TaskEndpoint } from '../../electron/common/storage-workbench/durable-copy';
import type { RunDiagnosticReport } from '../../electron/common/storage-workbench/run-ipc';
import type { SessionLocalGrantView } from '../../electron/common/storage-workbench/local-root-ipc';
import type {
  S3DeleteTargetItem,
  S3HeadObjectResponse,
} from '../../electron/common/storage-workbench/s3-ops-ipc';
import type { MountEntryView, MountEnvironmentSnapshot } from '../../electron/common/storage-workbench/mount-ipc';
import type { PathBookmarkView } from '../../electron/common/storage-workbench/bookmark-ipc';
import type { PreviewImageItem, PreviewWindowPayload } from '../../electron/preload/types';
import { fileEntryKey, fileListRows } from '../common/file-list-window';
import { buildPreviewThemeTokens, resolvePreviewDescriptor } from '../common/preview-file';
import type { S3StorageConnection } from '../common/storage-connection';
import { createS3StorageConnection } from '../common/storage-connection';
import { useSettingStore } from '../store/setting';
import { useConfigStore } from '../store/config';
import { resolveEndpointCapabilities } from './endpoint-capabilities';
import { joinLocalAbsolutePath, normalizeLocalPrefix, useWorkbenchWorkspace } from './workbench-workspace';
import type {
  ActivePreview,
  CompareFilterMode,
  CopyDraft,
  CopyDraftEndpoint,
  EntryDiffKind,
  LegacyImportCandidate,
  S3CreateFolderState,
  S3DeleteModalState,
  S3ObjectDetailModalState,
  S3RenameModalState,
  S3ShareModalState,
  TransferCenterTab,
  TransferConflictPolicy,
  WorkbenchEntry,
  WorkbenchPane,
  WorkbenchSection,
  WorkbenchToastState,
} from './types';

export const GROUP_COLOR_OPTIONS: readonly { id: ConnectionGroupColorId; label: string; hex: string }[] = [
  { id: 'slate', label: '石板灰', hex: '#64748b' },
  { id: 'blue', label: '海湾蓝', hex: '#2563eb' },
  { id: 'emerald', label: '翡翠绿', hex: '#059669' },
  { id: 'amber', label: '琥珀金', hex: '#d97706' },
  { id: 'rose', label: '玫瑰红', hex: '#e11d48' },
  { id: 'violet', label: '紫罗兰', hex: '#7c3aed' },
  { id: 'cyan', label: '青瓷蓝', hex: '#0891b2' },
  { id: 'orange', label: '赤陶橙', hex: '#ea580c' },
];

export function groupColorHex(colorId: ConnectionGroupColorId | undefined): string {
  return GROUP_COLOR_OPTIONS.find(item => item.id === colorId)?.hex || '#64748b';
}

function emptyEndpoint(): CopyDraftEndpoint {
  return { kind: 's3', connectionId: '', bucket: '', prefix: '', localRootId: '', localSubpath: '', localGrantId: '' };
}

export function defaultDraftOptions(): CopyDraft['options'] {
  return {
    transfers: 4,
    bwlimitKbps: null,
    conflictPolicy: 'overwrite',
  };
}

export function createDefaultCopyDraft(): CopyDraft {
  return {
    operation: 'copy',
    source: emptyEndpoint(),
    destination: emptyEndpoint(),
    selection: { kind: 'directory' },
    verification: 'default',
    options: defaultDraftOptions(),
  };
}

export const useWorkbenchApp = defineStore('workbench-app', () => {
  const workspace = useWorkbenchWorkspace();
  const settingStore = useSettingStore();
  const section = ref<WorkbenchSection>('files');
  const transferTab = ref<TransferCenterTab>('runs');
  const copyStep = ref<'edit' | 'review'>('edit');
  const draft = ref<CopyDraft>(createDefaultCopyDraft());
  const draftErrors = ref<string[]>([]);
  const activePreview = ref<ActivePreview | null>(null);
  const previewConfirmed = ref(false);
  const previewLoading = ref(false);
  const startLoading = ref(false);
  const quickPreflightOpen = ref(false);
  const quickPreflightConsent = ref(false);
  const quickTransferBusy = ref(false);
  const miniTransferDismissed = ref(false);
  const latestBarRunId = ref('');
  const defaultDownloadDir = computed(() => workspace.localRootSnapshot.defaultDownloadDir || null);

  const credentials = ref<CredentialSummary[]>([]);
  const runs = ref<CopyRunSummary[]>([]);
  const runsNextCursor = ref<CopyRunCursor | null>(null);
  const runsLoadingMore = ref(false);
  const RUNS_CACHE_LIMIT = 500;
  const tasks = ref<TaskDefinition[]>([]);
  const presets = ref<PolicyPreset[]>([]);
  const runDetails = ref<Record<string, CopyRunDetail>>({});
  const selectedRunId = ref('');
  const transfersOpen = ref(false);
  const settingsOpen = ref(false);
  const settingsConnectionId = ref('');
  const settingsManagerTab = ref<'连接' | '凭据' | '本地目录' | '迁移与修复' | ''>('');
  const mountTargetPreset = ref<{ connectionId: string; bucket: string } | null>(null);
  const mounts = ref<MountEntryView[]>([]);
  const mountEnvironment = ref<MountEnvironmentSnapshot | null>(null);
  const bookmarks = ref<PathBookmarkView[]>([]);
  const compareMode = ref(false);
  const compareFilter = ref<CompareFilterMode>('all');
  const activePaneDrag = ref<{ sourcePaneId: string; entries: WorkbenchEntry[] } | null>(null);
  const connectionGroups = ref<ConnectionGroupEntry[]>([]);
  const groupModal = ref<{
    open: boolean;
    mode: 'create' | 'rename';
    targetConnectionId: string | null;
    targetConnectionRevision: string | null;
    previousName: string | null;
    name: string;
    colorId: ConnectionGroupColorId;
    submitting: boolean;
    error: string;
  }>({
    open: false,
    mode: 'create',
    targetConnectionId: null,
    targetConnectionRevision: null,
    previousName: null,
    name: '',
    colorId: 'blue',
    submitting: false,
    error: '',
  });
  const pendingConfirmation = ref<{ title: string; detail: string; run: () => Promise<void> | void } | null>(null);
  const confirmOpen = ref(false);
  const legacyModalOpen = ref(false);
  const legacyCandidates = ref<LegacyImportCandidate[]>([]);
  const legacyImportError = ref('');
  const legacyImporting = ref(false);
  const sessionLocalGrants = ref<SessionLocalGrantView[]>([]);
  const createFolderModal = ref<S3CreateFolderState>({
    open: false,
    connectionId: '',
    expectedRevision: '',
    bucket: '',
    parentPrefix: '',
    folderName: '',
    submitting: false,
    error: '',
  });
  const deleteModal = ref<S3DeleteModalState>({
    open: false,
    connectionId: '',
    expectedRevision: '',
    bucket: '',
    parentPrefix: '',
    previewLoading: false,
    executeLoading: false,
    confirmed: false,
    error: '',
    preview: null,
    result: null,
  });
  const shareModal = ref<S3ShareModalState>({
    open: false,
    connectionId: '',
    expectedRevision: '',
    connectionName: '',
    bucket: '',
    key: '',
    keys: [],
    entryName: '',
    expiresInSeconds: 3600,
    disposition: 'inline',
    loading: false,
    url: '',
    expiresAt: 0,
    error: '',
  });
  const objectDetailModal = ref<S3ObjectDetailModalState>({
    open: false,
    connectionId: '',
    expectedRevision: '',
    connectionName: '',
    bucket: '',
    key: '',
    editable: false,
    loading: false,
    saving: false,
    error: '',
    saveError: '',
    editContentType: '',
    editCacheControl: '',
    editMetadataRows: [],
    detail: null,
  });
  const renameModal = ref<S3RenameModalState>({
    open: false,
    connectionId: '',
    expectedRevision: '',
    bucket: '',
    sourceKey: '',
    parentPrefix: '',
    originalName: '',
    newName: '',
    submitting: false,
    error: '',
  });
  const toast = ref<WorkbenchToastState>({ open: false, message: '', kind: 'success' });
  let toastTimer: number | null = null;

  function dismissToast(): void {
    if (toastTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    toast.value = { ...toast.value, open: false };
  }

  function showToast(message: string, kind: WorkbenchToastState['kind'] = 'success', durationMs = 2500): void {
    if (toastTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    toast.value = { open: true, message, kind };
    if (typeof window !== 'undefined' && durationMs > 0) {
      toastTimer = window.setTimeout(() => {
        toastTimer = null;
        toast.value = { ...toast.value, open: false };
      }, durationMs);
    }
  }

  let unsubscribeRuns: (() => void) | null = null;
  let unsubscribeMounts: (() => void) | null = null;
  let unsubscribePreviewDownload: (() => void) | null = null;
  let unsubscribePreviewSaveText: (() => void) | null = null;
  let previewSequence = 0;
  const previewTargets = new Map<
    string,
    {
      endpointRef: WorkbenchPane['endpointRef'];
      bucket: string;
      prefix: string;
      entry: WorkbenchEntry;
      connectionId?: string;
      expectedRevision?: string;
      expectedETag?: string;
      contentType?: string;
    }
  >();

  const activeRunCount = computed(() =>
    runs.value.filter(run => ['queued', 'submitting', 'running', 'cancelling', 'reconciling'].includes(run.status)).length
  );

  const activeMountCount = computed(() =>
    mounts.value.filter(item => item.status === 'mounted' || item.status === 'mounting').length
  );

  const selectedRun = computed(() =>
    runs.value.find(run => run.runId === selectedRunId.value)
  );

  const selectedRunDetail = computed(() =>
    selectedRunId.value ? runDetails.value[selectedRunId.value] : undefined
  );

  function draftKey(value: CopyDraft): string {
    return JSON.stringify(value);
  }

  function invalidatePreview(): void {
    activePreview.value = null;
    previewConfirmed.value = false;
  }

  watch(() => draftKey(draft.value), () => {
    draftErrors.value = [];
    if (activePreview.value && activePreview.value.draftKey !== draftKey(draft.value)) {
      invalidatePreview();
    }
  }, { flush: 'sync' });

  watch(() => [workspace.session.activeSourceTabId, workspace.session.operationRevision], () => {
    invalidatePreview();
  });

  watch(() => workspace.target, target => {
    if (!target) {
      compareMode.value = false;
      compareFilter.value = 'all';
    }
  });

  const visibleBookmarks = computed(() =>
    bookmarks.value.filter(item => {
      if (item.targetKind === 'connection') {
        return workspace.connections.some(conn => conn.id === item.targetId);
      }
      return workspace.localRoots.some(root => root.id === item.targetId);
    })
  );

  async function refreshBookmarks(): Promise<void> {
    if (!window.workbenchBookmarks?.list) return;
    try {
      const res = await window.workbenchBookmarks.list();
      if (res.success) bookmarks.value = [...res.value];
    } catch {}
  }

  function isPaneBookmarked(pane: WorkbenchPane | undefined): boolean {
    if (!pane?.browserState) return false;
    const loc = pane.browserState.location;
    if (pane.endpointRef.kind === 'connection') {
      if (!loc.bucket) return false;
      const connId = pane.endpointRef.connectionId;
      return bookmarks.value.some(
        b => b.targetKind === 'connection' && b.targetId === connId && b.bucket === loc.bucket && b.prefix === loc.prefix
      );
    }
    if (pane.endpointRef.kind === 'localRoot') {
      const rootId = pane.endpointRef.rootId;
      return bookmarks.value.some(
        b => b.targetKind === 'localRoot' && b.targetId === rootId && b.prefix === loc.prefix
      );
    }
    return false;
  }

  async function togglePaneBookmark(pane: WorkbenchPane): Promise<void> {
    if (!window.workbenchBookmarks?.toggle || !pane.browserState) return;
    const loc = pane.browserState.location;
    if (pane.endpointRef.kind === 'connection') {
      if (!loc.bucket) {
        workspace.notice = '请先进入具体的 Bucket 后再收藏路径书签。';
        return;
      }
      const res = await window.workbenchBookmarks.toggle({
        targetKind: 'connection',
        targetId: pane.endpointRef.connectionId,
        bucket: loc.bucket,
        prefix: loc.prefix,
      });
      if (!res.success) {
        workspace.notice = `收藏路径失败：${describeS3OpsError(res.error)}`;
        return;
      }
      bookmarks.value = [...res.value.items];
      showToast(res.value.added ? '已添加到常用路径书签。' : '已从常用路径书签移除。', 'success');
    } else if (pane.endpointRef.kind === 'localRoot') {
      const root = workspace.localRootFor(pane.endpointRef);
      const label = `${root?.label || '本地'}${loc.prefix ? ' / ' + loc.prefix.replace(/\/$/, '') : ''}`;
      const res = await window.workbenchBookmarks.toggle({
        targetKind: 'localRoot',
        targetId: pane.endpointRef.rootId,
        bucket: '',
        prefix: loc.prefix,
        label,
      });
      if (!res.success) {
        workspace.notice = `收藏路径失败：${describeS3OpsError(res.error)}`;
        return;
      }
      bookmarks.value = [...res.value.items];
      showToast(res.value.added ? '已添加到常用路径书签。' : '已从常用路径书签移除。', 'success');
    }
  }

  async function removeBookmark(id: string): Promise<void> {
    if (!window.workbenchBookmarks?.remove) return;
    const res = await window.workbenchBookmarks.remove({ id });
    if (res.success) {
      bookmarks.value = [...res.value];
      showToast('已移除路径书签。', 'success');
    }
  }

  function openBookmark(bookmark: PathBookmarkView): void {
    section.value = 'files';
    if (bookmark.targetKind === 'connection') {
      workspace.selectConnection(bookmark.targetId);
      if (workspace.source?.endpointRef.kind === 'connection' && workspace.source.endpointRef.connectionId === bookmark.targetId) {
        workspace.navigate(workspace.source, { bucket: bookmark.bucket, prefix: bookmark.prefix });
      }
    } else {
      workspace.selectLocalRoot(bookmark.targetId);
      if (workspace.source?.endpointRef.kind === 'localRoot' && workspace.source.endpointRef.rootId === bookmark.targetId) {
        workspace.navigate(workspace.source, { bucket: bookmark.targetId, prefix: bookmark.prefix });
      }
    }
  }

  function bookmarkTargetLabel(bookmark: PathBookmarkView): string {
    if (bookmark.targetKind === 'connection') {
      return workspace.connections.find(c => c.id === bookmark.targetId)?.displayName || '对象存储';
    }
    return workspace.localRoots.find(r => r.id === bookmark.targetId)?.label || '本地目录';
  }

  const dualPaneDiffSummary = computed(() => {
    const sourceMap = new Map<string, { kind: EntryDiffKind; label: string }>();
    const targetMap = new Map<string, { kind: EntryDiffKind; label: string }>();
    const srcPane = workspace.source;
    const dstPane = workspace.target;
    if (!compareMode.value || !srcPane?.browserState || !dstPane?.browserState) {
      return { sourceMap, targetMap, totalCount: 0, onlySourceCount: 0, differentCount: 0 };
    }
    const srcVirtual = srcPane.endpointRef.kind === 'connection' && !srcPane.browserState.location.bucket;
    const dstVirtual = dstPane.endpointRef.kind === 'connection' && !dstPane.browserState.location.bucket;
    if (srcVirtual || dstVirtual) {
      return { sourceMap, targetMap, totalCount: 0, onlySourceCount: 0, differentCount: 0 };
    }
    const srcRows = fileListRows(srcPane.browserState.window);
    const dstRows = fileListRows(dstPane.browserState.window);
    const dstBySig = new Map<string, WorkbenchEntry>();
    for (const item of dstRows) {
      dstBySig.set(`${item.type === 'directory' ? 'd' : 'f'}:${item.name}`, item);
    }
    const srcSigs = new Set<string>();
    let onlySourceCount = 0;
    let differentCount = 0;

    for (const item of srcRows) {
      const sig = `${item.type === 'directory' ? 'd' : 'f'}:${item.name}`;
      srcSigs.add(sig);
      const key = fileEntryKey(item);
      const peer = dstBySig.get(sig);
      if (!peer) {
        onlySourceCount += 1;
        sourceMap.set(key, { kind: 'onlySource', label: '仅源端' });
      } else if (item.type === 'directory') {
        sourceMap.set(key, { kind: 'same', label: '已存在' });
      } else if (item.size !== peer.size) {
        differentCount += 1;
        sourceMap.set(key, { kind: 'different', label: '大小不同' });
      } else {
        const srcMs = item.modified ? Date.parse(item.modified) : NaN;
        const dstMs = peer.modified ? Date.parse(peer.modified) : NaN;
        if (!Number.isNaN(srcMs) && !Number.isNaN(dstMs) && srcMs - dstMs > 2000) {
          differentCount += 1;
          sourceMap.set(key, { kind: 'different', label: '源端较新' });
        } else {
          sourceMap.set(key, { kind: 'same', label: '一致' });
        }
      }
    }

    for (const item of dstRows) {
      const sig = `${item.type === 'directory' ? 'd' : 'f'}:${item.name}`;
      const key = fileEntryKey(item);
      if (!srcSigs.has(sig)) {
        targetMap.set(key, { kind: 'onlyTarget', label: '仅目标端' });
      }
    }

    return {
      sourceMap,
      targetMap,
      totalCount: srcRows.length,
      onlySourceCount,
      differentCount,
    };
  });

  function selectDiffEntriesInSource(): void {
    const srcPane = workspace.source;
    if (!srcPane?.browserState) return;
    const rows = fileListRows(srcPane.browserState.window);
    const diffKeys = rows
      .map(fileEntryKey)
      .filter(k => {
        const kind = dualPaneDiffSummary.value.sourceMap.get(k)?.kind;
        return kind === 'onlySource' || kind === 'different';
      });
    srcPane.browserState.selected = diffKeys.slice(0, 1000);
  }

  async function syncDiffEntriesToTarget(): Promise<void> {
    const srcPane = workspace.source;
    const dstPane = workspace.target;
    if (!srcPane?.browserState || !dstPane?.browserState) return;
    let chosen = selectedEntriesFromPane(srcPane);
    if (!chosen.length) {
      const rows = fileListRows(srcPane.browserState.window);
      chosen = rows.filter(item => {
        const kind = dualPaneDiffSummary.value.sourceMap.get(fileEntryKey(item))?.kind;
        return kind === 'onlySource' || kind === 'different';
      });
    }
    if (!chosen.length) {
      showToast('当前源与目标目录没有待同步的差异项。', 'info');
      return;
    }
    await startTransferBetweenPanes(srcPane, dstPane, chosen);
  }

  async function startTransferBetweenPanes(
    srcPane: WorkbenchPane,
    dstPane: WorkbenchPane,
    entries: readonly WorkbenchEntry[],
    dstOverride?: { bucket?: string; prefix?: string },
  ): Promise<void> {
    if (!entries.length) return;
    if (entries.length > 1000) {
      workspace.notice = '单次最多选择 1000 项执行跨面板传输。';
      return;
    }
    if (srcPane.endpointRef.kind === 'localRoot' && dstPane.endpointRef.kind === 'localRoot') {
      workspace.notice = '暂不支持两个本地目录之间直接复制，请至少将一侧切换为对象存储连接。';
      return;
    }
    if (dstPane.endpointRef.kind === 'connection') {
      const dstProfile = workspace.connectionFor(dstPane.endpointRef);
      if (!dstProfile || !dstProfile.enabled) {
        workspace.notice = '目标连接未启用，无法传输。';
        return;
      }
      if (dstProfile.dataReadOnly) {
        workspace.notice = '目标连接处于只读保护模式，禁止写入。';
        return;
      }
    } else if (dstPane.endpointRef.kind === 'localRoot') {
      const dstRoot = workspace.localRootFor(dstPane.endpointRef);
      if (!dstRoot?.writable) {
        workspace.notice = '目标本地目录不可写，无法投放文件。';
        return;
      }
    }

    const source = endpointFromPane(srcPane);
    const destination = endpointFromPane(dstPane);
    if (destination.kind === 's3') {
      if (dstOverride?.bucket !== undefined) destination.bucket = dstOverride.bucket;
      if (dstOverride?.prefix !== undefined) destination.prefix = dstOverride.prefix;
      if (!destination.bucket) {
        workspace.notice = '请先在目标面板进入具体 Bucket，或直接拖拽到目标 Bucket 行上。';
        return;
      }
    } else if (dstOverride?.prefix !== undefined) {
      destination.localSubpath = dstOverride.prefix;
    }

    if (source.kind === 's3' && !source.bucket) {
      workspace.notice = '请先在源面板进入具体 Bucket 后再传输文件。';
      return;
    }

    let selection: CopyDraft['selection'];
    if (entries.length === 1 && entries[0].type !== 'directory') {
      const only = entries[0];
      if (only.objectName.includes('/')) {
        const slash = only.objectName.lastIndexOf('/');
        const parentDir = only.objectName.slice(0, slash + 1);
        const baseName = only.objectName.slice(slash + 1);
        if (source.kind === 's3') source.prefix = parentDir;
        else source.localSubpath = parentDir;
        selection = { kind: 'file', sourceName: baseName, destinationName: baseName };
      } else {
        selection = { kind: 'file', sourceName: only.name, destinationName: only.name };
      }
    } else if (entries.length === 1 && entries[0].type === 'directory' && entries[0].name.includes('/')) {
      if (source.kind === 's3') source.prefix = entries[0].objectName;
      else source.localSubpath = entries[0].objectName;
      selection = { kind: 'directory' };
    } else {
      selection = {
        kind: 'items',
        items: entries.map(item => ({
          name: item.name,
          kind: item.type === 'directory' ? 'directory' : 'file',
        })),
      };
    }

    await executeQuickTransferDraft({
      operation: 'copy',
      source,
      destination,
      selection,
      verification: 'default',
      options: defaultDraftOptions(),
    });
  }

  async function triggerCrossPaneDrop(
    sourcePaneId: string,
    dstPane: WorkbenchPane,
    dstOverride?: { bucket?: string; prefix?: string },
  ): Promise<void> {
    const drag = activePaneDrag.value;
    activePaneDrag.value = null;
    if (!drag || drag.sourcePaneId !== sourcePaneId || sourcePaneId === dstPane.paneId) return;
    const srcPane = workspace.session.panes[sourcePaneId];
    if (!srcPane) return;
    await startTransferBetweenPanes(srcPane, dstPane, drag.entries, dstOverride);
  }

  async function refreshMounts(): Promise<void> {
    if (!window.workbenchMounts?.list) return;
    try {
      const res = await window.workbenchMounts.list();
      if (res.success) {
        mounts.value = [...res.value.entries];
        mountEnvironment.value = res.value.environment;
      }
    } catch {}
  }

  function openMountSettings(target?: { connectionId: string; bucket?: string }): void {
    mountTargetPreset.value = target?.connectionId
      ? { connectionId: target.connectionId, bucket: target.bucket || '' }
      : null;
    settingsOpen.value = false;
    section.value = 'mounts';
    void refreshMounts();
  }

  function activeMountForConnection(connectionId: string): MountEntryView | undefined {
    return mounts.value.find(item => item.config.connectionId === connectionId && item.status === 'mounted');
  }

  async function openMountInExplorer(mountId: string): Promise<void> {
    if (!window.workbenchMounts?.openInExplorer) return;
    const res = await window.workbenchMounts.openInExplorer({ id: mountId });
    if (!res.success) {
      workspace.notice = '无法在系统资源管理器中打开该挂载目录，请检查挂载状态。';
    }
  }

  async function unmountFromSidebar(entry: MountEntryView, confirmDiscardDirty = false): Promise<void> {
    if (!window.workbenchMounts?.unmount) return;
    const res = await window.workbenchMounts.unmount({ id: entry.config.id, confirmDiscardDirty });
    if (!res.success) {
      if (res.error === 'MOUNT_HAS_DIRTY_UPLOADS' && !confirmDiscardDirty) {
        confirmAction(
          '强制卸载含待上传缓存的挂载盘？',
          '当前仍有本地写入文件尚未同步至云端。强制卸载可能丢失未同步的更改，确定继续吗？',
          () => { void unmountFromSidebar(entry, true); },
        );
        return;
      }
      workspace.notice = res.detail ? `卸载挂载盘失败：${res.detail}` : '卸载挂载盘失败，请稍后重试。';
      return;
    }
    await refreshMounts();
    showToast(`已安全卸载 ${entry.config.mountPoint}。`, 'success');
  }

  async function refreshGroups(): Promise<void> {
    if (!window.workbenchConnections?.listGroups) return;
    try {
      connectionGroups.value = [...(await window.workbenchConnections.listGroups())];
    } catch {}
  }

  function openGroupModal(opts: {
    mode: 'create' | 'rename';
    targetConnectionId?: string | null;
    targetConnectionRevision?: string | null;
    previousName?: string | null;
    name?: string;
    colorId?: ConnectionGroupColorId;
  }): void {
    groupModal.value = {
      open: true,
      mode: opts.mode,
      targetConnectionId: opts.targetConnectionId ?? null,
      targetConnectionRevision: opts.targetConnectionRevision ?? null,
      previousName: opts.previousName ?? null,
      name: opts.name ?? '',
      colorId: opts.colorId ?? 'blue',
      submitting: false,
      error: '',
    };
  }

  async function setConnectionGroup(request: {
    connectionId: string;
    expectedRevision: string;
    group: string;
    colorId?: ConnectionGroupColorId;
  }): Promise<boolean> {
    if (!window.workbenchConnections?.setGroup) return false;
    try {
      const res = await window.workbenchConnections.setGroup(request);
      connectionGroups.value = [...res.groups];
      await workspace.refreshCatalog();
      return true;
    } catch (err) {
      workspace.notice = `变更分组失败：${describeS3OpsError(err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED')}`;
      return false;
    }
  }

  async function upsertConnectionGroup(request: {
    name: string;
    previousName?: string;
    colorId?: ConnectionGroupColorId;
    order?: number;
  }): Promise<boolean> {
    if (!window.workbenchConnections?.upsertGroup) return false;
    try {
      const res = await window.workbenchConnections.upsertGroup(request);
      connectionGroups.value = [...res.groups];
      if (res.updatedConnections.length) await workspace.refreshCatalog();
      return true;
    } catch (err) {
      workspace.notice = `更新分组失败：${describeS3OpsError(err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED')}`;
      return false;
    }
  }

  async function deleteConnectionGroup(name: string): Promise<boolean> {
    if (!window.workbenchConnections?.deleteGroup) return false;
    try {
      const res = await window.workbenchConnections.deleteGroup({ name });
      connectionGroups.value = [...res.groups];
      if (res.updatedConnections.length) await workspace.refreshCatalog();
      return true;
    } catch (err) {
      workspace.notice = `删除分组失败：${describeS3OpsError(err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED')}`;
      return false;
    }
  }

  async function submitGroupModal(): Promise<void> {
    const modal = groupModal.value;
    const cleanName = modal.name.trim();
    if (!cleanName) {
      modal.error = '请输入分组名称。';
      return;
    }
    if (!window.workbenchConnections?.upsertGroup) return;
    modal.submitting = true;
    modal.error = '';
    try {
      const res = await window.workbenchConnections.upsertGroup({
        name: cleanName,
        ...(modal.mode === 'rename' && modal.previousName ? { previousName: modal.previousName } : {}),
        colorId: modal.colorId,
      });
      connectionGroups.value = [...res.groups];
      if (modal.targetConnectionId && modal.targetConnectionRevision) {
        const assigned = await window.workbenchConnections.setGroup({
          connectionId: modal.targetConnectionId,
          expectedRevision: modal.targetConnectionRevision,
          group: cleanName,
          colorId: modal.colorId,
        });
        connectionGroups.value = [...assigned.groups];
      }
      await workspace.refreshCatalog();
      modal.open = false;
    } catch (err) {
      modal.error = describeS3OpsError(err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED');
    } finally {
      modal.submitting = false;
    }
  }

  async function refreshAll(): Promise<void> {
    await workspace.refreshCatalog();
    await Promise.all([refreshCredentials(), refreshGroups(), refreshRuns(), refreshTasks(), refreshMounts(), refreshBookmarks()]);
  }

  async function refreshTasks(): Promise<void> {
    if (!window.workbenchTasks) return;
    try {
      const [taskRes, presetRes] = await Promise.all([
        window.workbenchTasks.listTasks(),
        window.workbenchTasks.listPresets(),
      ]);
      if (taskRes.success) tasks.value = [...taskRes.value];
      if (presetRes.success) presets.value = [...presetRes.value];
    } catch {}
  }

  async function refreshCredentials(): Promise<void> {
    if (!window.workbenchCredentials) return;
    credentials.value = [...(await window.workbenchCredentials.list())];
  }

  async function refreshRunDetail(runId: string): Promise<void> {
    if (!window.workbenchRuns || !runId) return;
    const res = await window.workbenchRuns.get({ runId });
    if (res.success && res.value) {
      runDetails.value = { ...runDetails.value, [runId]: res.value };
    }
  }

  async function refreshRuns(): Promise<void> {
    if (!window.workbenchRuns) return;
    try {
      const res = await window.workbenchRuns.list({ limit: 50 });
      if (!res.success) return;
      runs.value = [...res.value.items];
      runsNextCursor.value = res.value.nextCursor;
      if (!selectedRunId.value && runs.value[0]) {
        selectedRunId.value = runs.value[0].runId;
      }
      const activeIds = runs.value
        .filter(item => ['queued', 'submitting', 'running', 'cancelling', 'reconciling', 'unknown'].includes(item.status))
        .map(item => item.runId);
      const toFetch = selectedRunId.value ? [...new Set([selectedRunId.value, ...activeIds])] : activeIds;
      await Promise.all(toFetch.slice(0, 12).map(id => refreshRunDetail(id)));
    } catch {}
  }

  async function loadMoreRuns(): Promise<void> {
    if (!window.workbenchRuns || !runsNextCursor.value || runsLoadingMore.value) return;
    runsLoadingMore.value = true;
    try {
      const res = await window.workbenchRuns.list({ limit: 50, cursor: runsNextCursor.value });
      if (!res.success) return;
      const merged = new Map<string, CopyRunSummary>();
      for (const item of runs.value) merged.set(item.runId, item);
      for (const item of res.value.items) merged.set(item.runId, item);
      runs.value = [...merged.values()].slice(0, RUNS_CACHE_LIMIT);
      runsNextCursor.value = runs.value.length >= RUNS_CACHE_LIMIT ? null : res.value.nextCursor;
    } catch {}
    finally {
      runsLoadingMore.value = false;
    }
  }

  async function exportRunDiagnostic(runId: string): Promise<RunDiagnosticReport | null> {
    if (!window.workbenchRuns?.exportDiagnostic || !runId) return null;
    const res = await window.workbenchRuns.exportDiagnostic({ runId });
    return res.success ? res.value : null;
  }

  function refreshMatchingLocalPanes(targetPath: string): void {
    const normTarget = targetPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    for (const pane of Object.values(workspace.session.panes)) {
      if (pane.endpointRef.kind !== 'localRoot' || !pane.browserState) continue;
      const root = workspace.localRootFor(pane.endpointRef);
      if (!root) continue;
      const paneAbs = joinLocalAbsolutePath(root.path, pane.browserState.location.prefix)
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase();
      if (normTarget === paneAbs || normTarget.startsWith(paneAbs + '/') || paneAbs.startsWith(normTarget + '/')) {
        void workspace.loadPage(pane, 'reset');
      }
    }
  }

  function refreshPanesForCompletedRun(detail: CopyRunDetail): void {
    const refreshSide = (ep: CopyRunDetail['spec']['source']) => {
      if (ep.type === 's3') {
        const prefix = ep.prefix ? (ep.prefix.endsWith('/') ? ep.prefix : ep.prefix + '/') : '';
        refreshMatchingS3Panes(ep.connectionId, ep.bucket, prefix);
        for (const pane of Object.values(workspace.session.panes)) {
          if (pane.endpointRef.kind !== 'connection' || pane.endpointRef.connectionId !== ep.connectionId) continue;
          if (!pane.browserState || pane.browserState.location.bucket !== ep.bucket) continue;
          const panePrefix = pane.browserState.location.prefix;
          if (panePrefix !== prefix && (prefix.startsWith(panePrefix) || panePrefix.startsWith(prefix))) {
            void workspace.loadPage(pane, 'reset');
          }
        }
      } else {
        refreshMatchingLocalPanes(ep.path);
      }
    };
    refreshSide(detail.spec.destination);
    if (detail.spec.operation === 'move') refreshSide(detail.spec.source);
  }

  const knownRunStatuses = new Map<string, CopyRunStatus>();

  function startRunSubscription(): void {
    if (!unsubscribeRuns && window.workbenchRuns) {
      unsubscribeRuns = window.workbenchRuns.onChanged(runId => {
        void (async () => {
          const prevStatus = knownRunStatuses.get(runId);
          await refreshRuns();
          await refreshRunDetail(runId);
          const detail = runDetails.value[runId];
          const nextStatus = detail?.status || runs.value.find(r => r.runId === runId)?.status;
          if (nextStatus) knownRunStatuses.set(runId, nextStatus);
          if (
            detail &&
            (nextStatus === 'succeeded' || nextStatus === 'partial') &&
            prevStatus !== 'succeeded' &&
            prevStatus !== 'partial'
          ) {
            refreshPanesForCompletedRun(detail);
          }
        })();
      });
    }
    if (!unsubscribeMounts && window.workbenchMounts?.onChanged) {
      unsubscribeMounts = window.workbenchMounts.onChanged(() => {
        void refreshMounts();
      });
    }
    if (!unsubscribePreviewDownload && window.previewWindow?.onRequestDownload) {
      unsubscribePreviewDownload = window.previewWindow.onRequestDownload(({ previewId }) => {
        const target = previewTargets.get(previewId);
        if (!target) return;
        const pane = Object.values(workspace.session.panes).find(
          candidate => JSON.stringify(candidate.endpointRef) === JSON.stringify(target.endpointRef)
        );
        const srcEndpoint: CopyDraftEndpoint = target.endpointRef.kind === 'localRoot'
          ? {
              kind: 'local',
              connectionId: '',
              bucket: '',
              prefix: '',
              localRootId: target.endpointRef.rootId,
              localSubpath: target.prefix,
            }
          : {
              kind: 's3',
              connectionId: target.endpointRef.kind === 'connection' ? target.endpointRef.connectionId : '',
              bucket: target.bucket,
              prefix: target.prefix,
              localRootId: '',
              localSubpath: '',
            };
        const dstEndpoint = defaultDestinationEndpoint(srcEndpoint, pane);
        draft.value = {
          operation: 'copy',
          source: srcEndpoint,
          destination: dstEndpoint,
          selection: { kind: 'file', sourceName: target.entry.name, destinationName: target.entry.name },
          verification: 'default',
          options: defaultDraftOptions(),
        };
        invalidatePreview();
        draftErrors.value = [];
        section.value = 'copy';
        transferTab.value = 'create';
        copyStep.value = 'edit';
        workspace.notice = `已根据预览文件“${target.entry.name}”预填单文件复制任务，请确认目标位置后开始传输。`;
      });
    }
    if (!unsubscribePreviewSaveText && window.previewWindow?.onSaveText) {
      unsubscribePreviewSaveText = window.previewWindow.onSaveText(({ previewId, content }) => {
        void (async () => {
          const target = previewTargets.get(previewId);
          if (
            !target ||
            target.endpointRef.kind !== 'connection' ||
            !target.connectionId ||
            !target.expectedRevision ||
            !target.expectedETag ||
            !window.workbenchS3Ops?.putTextObject
          ) {
            window.previewWindow?.reportSaveTextResult?.({
              previewId,
              success: false,
              error: 'CONNECTION_DATA_READ_ONLY',
            });
            return;
          }
          try {
            const res = await window.workbenchS3Ops.putTextObject({
              connectionId: target.connectionId,
              expectedRevision: target.expectedRevision,
              bucket: target.bucket,
              key: target.entry.objectName,
              content,
              expectedETag: target.expectedETag,
              ...(target.contentType ? { contentType: target.contentType } : {}),
            });
            if (!res.success) {
              window.previewWindow?.reportSaveTextResult?.({
                previewId,
                success: false,
                error: res.error,
              });
              return;
            }
            target.expectedETag = res.value.eTag;
            refreshMatchingS3Panes(target.connectionId, target.bucket, res.value.parentPrefix);
            window.previewWindow?.reportSaveTextResult?.({
              previewId,
              success: true,
              eTag: res.value.eTag,
            });
            showToast(`已保存“${target.entry.name}”到云端。`, 'success');
          } catch {
            window.previewWindow?.reportSaveTextResult?.({
              previewId,
              success: false,
              error: 'TEXT_SAVE_FAILED',
            });
          }
        })();
      });
    }
  }

  function stopRunSubscription(): void {
    unsubscribeRuns?.();
    unsubscribeRuns = null;
    unsubscribeMounts?.();
    unsubscribeMounts = null;
    unsubscribePreviewDownload?.();
    unsubscribePreviewDownload = null;
    unsubscribePreviewSaveText?.();
    unsubscribePreviewSaveText = null;
  }

  watch(() => settingStore.themeMode, mode => {
    const theme = mode === 'dark' ? 'dark' : 'light';
    window.previewWindow?.updateTheme({
      theme,
      themeTokens: buildPreviewThemeTokens(theme),
    });
  });

  function defaultDestinationEndpoint(srcEndpoint: CopyDraftEndpoint, sourcePane?: WorkbenchPane): CopyDraftEndpoint {
    const otherPane = sourcePane
      ? (workspace.target && sourcePane.paneId === workspace.target.paneId ? workspace.source : workspace.target)
      : workspace.target;
    if (otherPane) return endpointFromPane(otherPane);
    if (srcEndpoint.kind === 's3' && workspace.localRoots[0]) {
      return {
        kind: 'local',
        connectionId: '',
        bucket: '',
        prefix: '',
        localRootId: workspace.localRoots[0].id,
        localSubpath: '',
      };
    }
    if (srcEndpoint.kind === 'local' && workspace.enabledConnections[0]) {
      const first = workspace.enabledConnections[0];
      return {
        kind: 's3',
        connectionId: first.id,
        bucket: first.scopePolicy.kind === 'allAuthorizedBuckets'
          ? (first.defaultLocation?.container || '')
          : first.scopePolicy.bucket,
        prefix: first.defaultLocation?.rawPath || (first.scopePolicy.kind === 'prefix' ? first.scopePolicy.prefix : ''),
        localRootId: '',
        localSubpath: '',
      };
    }
    return emptyEndpoint();
  }

  function endpointFromPane(pane: WorkbenchPane): CopyDraftEndpoint {
    const browser = pane.browserState!;
    if (pane.endpointRef.kind === 'localRoot') {
      return {
        kind: 'local',
        connectionId: '',
        bucket: '',
        prefix: '',
        localRootId: pane.endpointRef.rootId,
        localSubpath: browser.location.prefix,
        localGrantId: '',
      };
    }
    return {
      kind: 's3',
      connectionId: pane.endpointRef.kind === 'connection' ? pane.endpointRef.connectionId : '',
      bucket: browser.location.bucket,
      prefix: browser.location.prefix,
      localRootId: '',
      localSubpath: '',
      localGrantId: '',
    };
  }

  function selectedEntriesFromPane(pane: WorkbenchPane): WorkbenchEntry[] {
    const browser = pane.browserState;
    if (!browser) return [];
    const selectedSet = new Set(browser.selected);
    const all = browser.window.pages.flatMap(page => page.entries);
    const map = new Map<string, WorkbenchEntry>();
    for (const entry of all) {
      const key = JSON.stringify([entry.type === 'directory' ? 'directory' : 'file', entry.objectName]);
      if (selectedSet.has(key)) map.set(key, entry);
    }
    return [...map.values()];
  }

  function copyFromPane(pane: WorkbenchPane, explicitDirectoryPrefix?: string, explicitFile?: WorkbenchEntry): void {
    const srcEndpoint = endpointFromPane(pane);
    if (explicitDirectoryPrefix !== undefined) {
      if (srcEndpoint.kind === 's3') srcEndpoint.prefix = explicitDirectoryPrefix;
      else srcEndpoint.localSubpath = explicitDirectoryPrefix;
    }

    let selection: CopyDraft['selection'] = { kind: 'directory' };
    if (explicitFile) {
      if (explicitFile.type === 'directory') {
        if (srcEndpoint.kind === 's3') srcEndpoint.prefix = explicitFile.objectName;
        else srcEndpoint.localSubpath = explicitFile.objectName;
      } else {
        selection = { kind: 'file', sourceName: explicitFile.name, destinationName: explicitFile.name };
      }
    } else if (explicitDirectoryPrefix === undefined) {
      const selected = selectedEntriesFromPane(pane);
      if (selected.length > 1000) {
        workspace.notice = '单次最多选择 1000 项创建复制任务。';
        return;
      }
      if (selected.length > 1) {
        selection = {
          kind: 'items',
          items: selected.map(item => ({
            name: item.name,
            kind: item.type === 'directory' ? 'directory' : 'file',
          })),
        };
      } else if (selected.length === 1) {
        const only = selected[0];
        if (only.type === 'directory') {
          if (srcEndpoint.kind === 's3') srcEndpoint.prefix = only.objectName;
          else srcEndpoint.localSubpath = only.objectName;
        } else {
          selection = { kind: 'file', sourceName: only.name, destinationName: only.name };
        }
      }
    }

    if (srcEndpoint.kind === 's3' && !srcEndpoint.bucket) {
      workspace.notice = '请先进入具体 Bucket 再创建复制任务。';
      return;
    }

    const dstEndpoint = defaultDestinationEndpoint(srcEndpoint, pane);

    draft.value = {
      operation: 'copy',
      source: srcEndpoint,
      destination: dstEndpoint,
      selection,
      verification: 'default',
      options: defaultDraftOptions(),
    };
    invalidatePreview();
    draftErrors.value = [];
    section.value = 'copy';
    transferTab.value = 'create';
    copyStep.value = 'edit';
  }

  function buildCopyRequestPayload(current: CopyDraft): { payload?: Record<string, unknown>; errors: string[] } {
    const errors: string[] = [];
    if (current.source.kind === 'local' && current.destination.kind === 'local') {
      errors.push('不支持本机目录之间的直接复制。至少一端必须为 S3 连接。');
    }

    const resolveSide = (side: CopyDraftEndpoint, label: string): Record<string, unknown> | null => {
      if (side.kind === 's3') {
        const conn = workspace.connections.find(item => item.id === side.connectionId);
        if (!conn || !conn.enabled) {
          errors.push(`请选择已启用的${label} S3 连接。`);
          return null;
        }
        if (!side.bucket.trim()) {
          errors.push(`请填写${label} Bucket。`);
          return null;
        }
        const prefix = side.prefix.trim()
          ? (side.prefix.endsWith('/') ? side.prefix : side.prefix + '/')
          : '';
        return {
          type: 's3',
          connectionId: conn.id,
          connectionRevision: conn.revision,
          bucket: side.bucket.trim(),
          prefix,
        };
      }
      const grant = side.localGrantId
        ? sessionLocalGrants.value.find(item => item.grantId === side.localGrantId)
        : undefined;
      const root = grant ? undefined : workspace.localRoots.find(item => item.id === side.localRootId);
      const basePath = grant ? grant.basePath : root?.path;
      if (!basePath) {
        errors.push(`请选择已在白名单登记或本次会话授权的${label}本地目录。`);
        return null;
      }
      if (grant && label === '源' && grant.access !== 'read') {
        errors.push('所选会话临时授权仅用于下载目标，不能作为上传源。');
        return null;
      }
      if (grant && label === '目标' && grant.access !== 'write') {
        errors.push('所选会话临时授权仅用于上传源，不能作为下载写入目标。');
        return null;
      }
      const cleanSub = normalizeLocalPrefix(side.localSubpath);
      if (cleanSub.split('/').some(seg => seg === '..' || seg === '.')) {
        errors.push(`${label}本地相对路径无效。`);
        return null;
      }
      return {
        type: 'local',
        nodeId: 'local-desktop',
        path: joinLocalAbsolutePath(basePath, cleanSub),
      };
    };

    const source = resolveSide(current.source, '源');
    const destination = resolveSide(current.destination, '目标');
    if (current.selection.kind === 'file') {
      if (!current.selection.sourceName.trim()) errors.push('请填写源文件名。');
      if (!current.selection.destinationName.trim()) errors.push('请填写目标文件名。');
    } else if (current.selection.kind === 'items') {
      if (!current.selection.items.length) errors.push('多选复制至少需要保留 1 项。');
      else if (current.selection.items.length > 1000) errors.push('多选复制最多支持 1000 项。');
      if (current.selection.items.some(item => !item.name.trim())) errors.push('选中项包含空名称，无法执行复制。');
    }

    if (current.operation === 'sync' && current.selection.kind !== 'directory') {
      errors.push('镜像同步（sync）仅支持整个目录范围。');
    }
    if (!Number.isSafeInteger(current.options.transfers) || current.options.transfers < 1 || current.options.transfers > 16) {
      errors.push('并发传输数必须为 1 至 16 的整数。');
    }
    if (
      current.options.bwlimitKbps !== null &&
      (!Number.isSafeInteger(current.options.bwlimitKbps) || current.options.bwlimitKbps < 64 || current.options.bwlimitKbps > 1048576)
    ) {
      errors.push('带宽上限必须为 64 至 1048576 KB/s，或留空表示不限速。');
    }

    const cleanPatterns = (list?: readonly string[]): string[] | undefined => {
      if (!list?.length) return undefined;
      const out = [...new Set(list.map(s => s.trim()).filter(Boolean))];
      return out.length ? out : undefined;
    };
    const includePatterns = cleanPatterns(current.options.includePatterns);
    const excludePatterns = cleanPatterns(current.options.excludePatterns);
    if (includePatterns && includePatterns.length > 32) {
      errors.push('包含过滤规则最多支持 32 条。');
    }
    if (excludePatterns && excludePatterns.length > 32) {
      errors.push('排除过滤规则最多支持 32 条。');
    }

    if (errors.length || !source || !destination) return { errors };
    const mappedSelection = current.selection.kind === 'directory'
      ? { kind: 'directory' }
      : current.selection.kind === 'file'
        ? {
            kind: 'file',
            sourceName: current.selection.sourceName.trim(),
            destinationName: current.selection.destinationName.trim(),
          }
        : {
            kind: 'items',
            items: current.selection.items.map(item => ({ name: item.name.trim(), kind: item.kind })),
          };
    return {
      errors: [],
      payload: {
        operation: current.operation,
        nodeId: 'local-desktop',
        source,
        destination,
        selection: mappedSelection,
        verification: current.verification,
        routePolicy: 'autoOnSelectedNode',
        options: {
          transfers: current.options.transfers,
          bwlimitKbps: current.options.bwlimitKbps,
          conflictPolicy: current.options.conflictPolicy,
          ...(includePatterns ? { includePatterns } : {}),
          ...(excludePatterns ? { excludePatterns } : {}),
        },
      },
    };
  }

  async function requestPreview(): Promise<void> {
    if (!window.workbenchRuns) {
      draftErrors.value = ['当前运行环境未提供 Electron 运行服务接口。'];
      return;
    }
    const built = buildCopyRequestPayload(draft.value);
    if (built.errors.length || !built.payload) {
      draftErrors.value = built.errors;
      return;
    }
    previewLoading.value = true;
    draftErrors.value = [];
    const expectedKey = draftKey(draft.value);
    try {
      const result = await window.workbenchRuns.preview(built.payload);
      if (draftKey(draft.value) !== expectedKey) return;
      if (!result.success) {
        draftErrors.value = [`生成传输预演失败：${describeS3OpsError(result.error)}`];
        return;
      }
      activePreview.value = {
        draftKey: expectedKey,
        previewId: result.value.previewId,
        action: result.value.action,
        itemCount: result.value.itemCount,
        totalBytes: result.value.totalBytes,
        deleteCount: result.value.deleteCount,
        overwriteCount: result.value.overwriteCount,
        skipCount: result.value.skipCount,
        emptySourceBlocked: result.value.emptySourceBlocked,
        completeness: result.value.completeness,
        expiresAt: result.value.expiresAt,
        specDigest: result.value.specDigest,
        items: result.value.items,
        truncated: result.value.truncated,
      };
      previewConfirmed.value = false;
      copyStep.value = 'review';
    } finally {
      previewLoading.value = false;
    }
  }

  async function prepareResumeFromRun(runId: string, conflictPolicy: 'skipExisting' | 'updateNewer' | 'overwrite' = 'skipExisting'): Promise<void> {
    if (!window.workbenchRuns?.previewResume || !runId) return;
    let detail = runDetails.value[runId];
    if (!detail) {
      await refreshRunDetail(runId);
      detail = runDetails.value[runId];
    }
    if (!detail) {
      workspace.notice = '未能读取原运行详情，无法生成续传预演。';
      return;
    }
    loadDraftFromRun(detail);
    draft.value = {
      ...draft.value,
      options: {
        ...draft.value.options,
        conflictPolicy,
      },
    };
    previewLoading.value = true;
    draftErrors.value = [];
    const expectedKey = draftKey(draft.value);
    try {
      const result = await window.workbenchRuns.previewResume({ runId, conflictPolicy });
      if (!result.success) {
        section.value = 'copy';
        transferTab.value = 'create';
        copyStep.value = 'edit';
        transfersOpen.value = false;
        draftErrors.value = [`生成续传预演失败：${describeS3OpsError(result.error)}`];
        return;
      }
      activePreview.value = {
        draftKey: expectedKey,
        previewId: result.value.previewId,
        action: result.value.action,
        itemCount: result.value.itemCount,
        totalBytes: result.value.totalBytes,
        deleteCount: result.value.deleteCount,
        overwriteCount: result.value.overwriteCount,
        skipCount: result.value.skipCount,
        emptySourceBlocked: result.value.emptySourceBlocked,
        completeness: result.value.completeness,
        expiresAt: result.value.expiresAt,
        specDigest: result.value.specDigest,
        items: result.value.items,
        truncated: result.value.truncated,
        parentRunId: result.value.parentRunId ?? runId,
      };
      previewConfirmed.value = false;
      section.value = 'copy';
      transferTab.value = 'create';
      copyStep.value = 'review';
      transfersOpen.value = false;
    } finally {
      previewLoading.value = false;
    }
  }

  async function submitPreview(): Promise<void> {
    if (!window.workbenchRuns || !activePreview.value || !previewConfirmed.value) return;
    if (activePreview.value.emptySourceBlocked) {
      draftErrors.value = ['源目录为空，已自动拦截镜像同步，防止误清空目标端数据。'];
      return;
    }
    if (Date.now() >= activePreview.value.expiresAt) {
      draftErrors.value = ['当前预演已过期，请重新执行预演。'];
      invalidatePreview();
      return;
    }
    const previewId = activePreview.value.previewId;
    startLoading.value = true;
    draftErrors.value = [];
    try {
      const res = await window.workbenchRuns.start({ previewId, requestId: crypto.randomUUID() });
      invalidatePreview();
      if (!res.success) {
        draftErrors.value = [`启动传输失败：${describeS3OpsError(res.error)}`];
        return;
      }
      if (!knownRunStatuses.has(res.value.runId)) {
        knownRunStatuses.set(res.value.runId, res.value.status);
      }
      runDetails.value = { ...runDetails.value, [res.value.runId]: res.value };
      await refreshRuns();
      if (res.value.status === 'succeeded' || res.value.status === 'partial') {
        refreshPanesForCompletedRun(res.value);
      }
      selectedRunId.value = res.value.runId;
      latestBarRunId.value = res.value.runId;
      miniTransferDismissed.value = false;
      copyStep.value = 'edit';
      section.value = 'copy';
      transferTab.value = 'runs';
      transfersOpen.value = false;
    } finally {
      startLoading.value = false;
    }
  }

  function closeQuickPreflight(): void {
    quickPreflightOpen.value = false;
    quickPreflightConsent.value = false;
  }

  function openFullEditorFromQuickPreflight(): void {
    quickPreflightOpen.value = false;
    section.value = 'copy';
    transferTab.value = 'create';
    copyStep.value = activePreview.value ? 'review' : 'edit';
  }

  function openTransferCenter(opts?: { tab?: TransferCenterTab; runId?: string }): void {
    transfersOpen.value = false;
    section.value = 'copy';
    transferTab.value = opts?.tab ?? 'runs';
    if (opts?.tab === 'create') {
      copyStep.value = 'edit';
    }
    if (opts?.runId) {
      selectedRunId.value = opts.runId;
      void refreshRunDetail(opts.runId);
    }
    void refreshRuns();
  }

  async function smartStartPipeline(): Promise<void> {
    if (!window.workbenchRuns) {
      draftErrors.value = ['当前运行环境未提供传输执行服务。'];
      return;
    }
    const built = buildCopyRequestPayload(draft.value);
    if (built.errors.length || !built.payload) {
      draftErrors.value = built.errors;
      return;
    }
    previewLoading.value = true;
    draftErrors.value = [];
    const expectedKey = draftKey(draft.value);
    try {
      const result = await window.workbenchRuns.preview(built.payload);
      if (draftKey(draft.value) !== expectedKey) return;
      if (!result.success) {
        draftErrors.value = [`生成传输计划失败：${describeS3OpsError(result.error)}`];
        return;
      }
      const nextPreview: ActivePreview = {
        draftKey: expectedKey,
        previewId: result.value.previewId,
        action: result.value.action,
        itemCount: result.value.itemCount,
        totalBytes: result.value.totalBytes,
        deleteCount: result.value.deleteCount,
        overwriteCount: result.value.overwriteCount,
        skipCount: result.value.skipCount,
        emptySourceBlocked: result.value.emptySourceBlocked,
        completeness: result.value.completeness,
        expiresAt: result.value.expiresAt,
        specDigest: result.value.specDigest,
        items: result.value.items,
        truncated: result.value.truncated,
      };
      activePreview.value = nextPreview;
      const isSafeAdditive =
        draft.value.operation === 'copy' &&
        nextPreview.overwriteCount === 0 &&
        nextPreview.deleteCount === 0 &&
        nextPreview.completeness === 'complete' &&
        !nextPreview.emptySourceBlocked &&
        nextPreview.itemCount > 0;

      if (isSafeAdditive) {
        const ok = await startQuickPreviewRun(nextPreview.previewId, nextPreview.itemCount);
        if (ok) {
          copyStep.value = 'edit';
          section.value = 'copy';
          transferTab.value = 'runs';
        }
      } else {
        previewConfirmed.value = nextPreview.action === 'copy' && nextPreview.deleteCount === 0;
        copyStep.value = 'review';
      }
    } finally {
      previewLoading.value = false;
    }
  }

  function importFromActiveBrowserPanes(): boolean {
    const srcPane = workspace.source;
    if (!srcPane?.browserState) {
      showToast('当前尚未打开文件浏览页目录，请先选择源位置。', 'info');
      return false;
    }
    const srcEndpoint = endpointFromPane(srcPane);
    const selected = selectedEntriesFromPane(srcPane);
    let selection: CopyDraft['selection'] = { kind: 'directory' };
    if (selected.length === 1) {
      const only = selected[0];
      if (only.type === 'directory') {
        if (srcEndpoint.kind === 's3') srcEndpoint.prefix = only.objectName;
        else srcEndpoint.localSubpath = only.objectName;
      } else {
        selection = { kind: 'file', sourceName: only.name, destinationName: only.name };
      }
    } else if (selected.length > 1 && selected.length <= 1000) {
      selection = {
        kind: 'items',
        items: selected.map(item => ({
          name: item.name,
          kind: item.type === 'directory' ? 'directory' : 'file',
        })),
      };
    }
    const dstEndpoint = workspace.target?.browserState
      ? endpointFromPane(workspace.target)
      : defaultDestinationEndpoint(srcEndpoint, srcPane);
    draft.value = {
      ...draft.value,
      source: srcEndpoint,
      destination: dstEndpoint,
      selection: draft.value.operation === 'sync' ? { kind: 'directory' } : selection,
    };
    invalidatePreview();
    draftErrors.value = [];
    copyStep.value = 'edit';
    showToast('已从当前浏览页带入源与目标位置。', 'success');
    return true;
  }

  async function deleteRunRecord(runId: string): Promise<boolean> {
    if (!window.workbenchRuns?.deleteRun || !runId) return false;
    const res = await window.workbenchRuns.deleteRun({ runId });
    if (!res.success) {
      showToast(
        res.error === 'RUN_NOT_TERMINAL'
          ? '运行中或中断待确认的任务不可删除，请先停止或处理。'
          : '删除传输记录失败，请稍后重试。',
        'error',
      );
      return false;
    }
    runs.value = runs.value.filter(item => item.runId !== runId);
    const nextDetails = { ...runDetails.value };
    delete nextDetails[runId];
    runDetails.value = nextDetails;
    if (selectedRunId.value === runId) {
      selectedRunId.value = runs.value[0]?.runId || '';
      if (selectedRunId.value) void refreshRunDetail(selectedRunId.value);
    }
    if (latestBarRunId.value === runId) {
      latestBarRunId.value = '';
    }
    showToast('已移除该条传输记录。', 'success');
    return true;
  }

  async function clearFinishedRunRecords(): Promise<void> {
    if (!window.workbenchRuns?.clearFinishedRuns) return;
    const res = await window.workbenchRuns.clearFinishedRuns();
    if (!res.success) {
      showToast('清理已完成记录失败，请稍后重试。', 'error');
      return;
    }
    await refreshRuns();
    if (!runs.value.some(item => item.runId === selectedRunId.value)) {
      selectedRunId.value = runs.value[0]?.runId || '';
    }
    showToast(
      res.value.deletedCount > 0 ? `已清理 ${res.value.deletedCount} 条已结束的传输记录。` : '当前没有可清理的已结束记录。',
      'success',
    );
  }

  async function openRunDestination(runId: string): Promise<void> {
    if (!window.workbenchRuns?.openDestination || !runId) return;
    const res = await window.workbenchRuns.openDestination({ runId });
    if (!res.success) {
      showToast('目标目录当前不存在或无法打开。', 'error');
      return;
    }
    if (res.value.kind === 'local') {
      showToast('已在系统文件管理器中打开目标文件夹。', 'success');
      return;
    }
    const { connectionId, bucket, prefix } = res.value;
    section.value = 'files';
    workspace.selectConnection(connectionId);
    if (workspace.source?.endpointRef.kind === 'connection' && workspace.source.endpointRef.connectionId === connectionId) {
      workspace.navigate(workspace.source, { bucket, prefix });
    }
  }

  async function startQuickPreviewRun(previewId: string, itemCount: number): Promise<boolean> {
    if (!window.workbenchRuns) return false;
    startLoading.value = true;
    latestBarRunId.value = '';
    miniTransferDismissed.value = false;
    draftErrors.value = [];
    try {
      const res = await window.workbenchRuns.start({ previewId, requestId: crypto.randomUUID() });
      invalidatePreview();
      if (!res.success) {
        draftErrors.value = [`启动传输失败：${describeS3OpsError(res.error)}`];
        workspace.notice = draftErrors.value[0];
        return false;
      }
      if (!knownRunStatuses.has(res.value.runId)) {
        knownRunStatuses.set(res.value.runId, res.value.status);
      }
      runDetails.value = { ...runDetails.value, [res.value.runId]: res.value };
      await refreshRuns();
      if (res.value.status === 'succeeded' || res.value.status === 'partial') {
        refreshPanesForCompletedRun(res.value);
      }
      selectedRunId.value = res.value.runId;
      latestBarRunId.value = res.value.runId;
      miniTransferDismissed.value = false;
      quickPreflightOpen.value = false;
      showToast(`已启动后台传输（共 ${itemCount} 项）。`, 'success');
      return true;
    } finally {
      startLoading.value = false;
    }
  }

  async function executeQuickTransferDraft(
    nextDraft: CopyDraft,
    opts?: { forceDrawer?: boolean }
  ): Promise<void> {
    if (!window.workbenchRuns) {
      workspace.notice = '当前环境未提供传输执行服务。';
      return;
    }
    draft.value = nextDraft;
    invalidatePreview();
    draftErrors.value = [];
    const built = buildCopyRequestPayload(draft.value);
    if (built.errors.length || !built.payload) {
      draftErrors.value = built.errors;
      workspace.notice = built.errors[0] || '传输参数无效。';
      return;
    }
    quickTransferBusy.value = true;
    latestBarRunId.value = '';
    miniTransferDismissed.value = false;
    previewLoading.value = true;
    const expectedKey = draftKey(draft.value);
    try {
      const result = await window.workbenchRuns.preview(built.payload);
      if (draftKey(draft.value) !== expectedKey) return;
      if (!result.success) {
        const msg = `生成传输计划失败：${describeS3OpsError(result.error)}`;
        draftErrors.value = [msg];
        workspace.notice = msg;
        return;
      }
      const nextPreview: ActivePreview = {
        draftKey: expectedKey,
        previewId: result.value.previewId,
        action: result.value.action,
        itemCount: result.value.itemCount,
        totalBytes: result.value.totalBytes,
        deleteCount: result.value.deleteCount,
        overwriteCount: result.value.overwriteCount,
        skipCount: result.value.skipCount,
        emptySourceBlocked: result.value.emptySourceBlocked,
        completeness: result.value.completeness,
        expiresAt: result.value.expiresAt,
        specDigest: result.value.specDigest,
        items: result.value.items,
        truncated: result.value.truncated,
      };
      activePreview.value = nextPreview;
      previewConfirmed.value = false;

      const isSafeAdditive =
        !opts?.forceDrawer &&
        nextDraft.operation === 'copy' &&
        nextPreview.overwriteCount === 0 &&
        nextPreview.deleteCount === 0 &&
        nextPreview.completeness === 'complete' &&
        !nextPreview.emptySourceBlocked &&
        nextPreview.itemCount > 0;

      if (isSafeAdditive) {
        await startQuickPreviewRun(nextPreview.previewId, nextPreview.itemCount);
      } else {
        quickPreflightConsent.value = nextPreview.action === 'copy' && nextPreview.deleteCount === 0;
        quickPreflightOpen.value = true;
      }
    } finally {
      previewLoading.value = false;
      quickTransferBusy.value = false;
    }
  }

  async function updateQuickPreflightConflictPolicy(policy: TransferConflictPolicy): Promise<void> {
    draft.value.options.conflictPolicy = policy;
    if (!window.workbenchRuns) return;
    const built = buildCopyRequestPayload(draft.value);
    if (built.errors.length || !built.payload) {
      draftErrors.value = built.errors;
      return;
    }
    previewLoading.value = true;
    draftErrors.value = [];
    const expectedKey = draftKey(draft.value);
    try {
      const result = await window.workbenchRuns.preview(built.payload);
      if (draftKey(draft.value) !== expectedKey) return;
      if (!result.success) {
        draftErrors.value = [`更新传输预演失败：${describeS3OpsError(result.error)}`];
        return;
      }
      activePreview.value = {
        draftKey: expectedKey,
        previewId: result.value.previewId,
        action: result.value.action,
        itemCount: result.value.itemCount,
        totalBytes: result.value.totalBytes,
        deleteCount: result.value.deleteCount,
        overwriteCount: result.value.overwriteCount,
        skipCount: result.value.skipCount,
        emptySourceBlocked: result.value.emptySourceBlocked,
        completeness: result.value.completeness,
        expiresAt: result.value.expiresAt,
        specDigest: result.value.specDigest,
        items: result.value.items,
        truncated: result.value.truncated,
      };
    } finally {
      previewLoading.value = false;
    }
  }

  async function confirmQuickPreflightStart(): Promise<void> {
    if (!activePreview.value) return;
    if (activePreview.value.emptySourceBlocked) {
      draftErrors.value = ['源目录当前为空，已自动拦截镜像同步，防止误删目标目录文件。'];
      return;
    }
    if (Date.now() >= activePreview.value.expiresAt) {
      draftErrors.value = ['当前预演已过期，请切换策略或重新发起传输。'];
      invalidatePreview();
      return;
    }
    await startQuickPreviewRun(activePreview.value.previewId, activePreview.value.itemCount);
  }

  async function pickAndSaveDefaultDownloadDir(): Promise<string | null> {
    if (!window.workbenchLocalRoots?.pickDefaultDownloadDir) {
      workspace.notice = '当前环境未提供默认下载目录设置服务。';
      return null;
    }
    const res = await window.workbenchLocalRoots.pickDefaultDownloadDir();
    if (!res.success) {
      workspace.notice = `设置默认下载目录失败：${describeS3OpsError(res.error)}`;
      return null;
    }
    if (!res.value) return null;
    workspace.localRootSnapshot = res.value;
    const saved = res.value.defaultDownloadDir || null;
    if (saved) showToast(`默认下载目录已设为：${saved}`, 'success');
    return saved;
  }

  async function setDefaultDownloadDirPath(targetPath: string | null): Promise<boolean> {
    if (!window.workbenchLocalRoots?.setDefaultDownloadDir) return false;
    const res = await window.workbenchLocalRoots.setDefaultDownloadDir({ path: targetPath });
    if (!res.success) {
      workspace.notice = `更新默认下载目录失败：${describeS3OpsError(res.error)}`;
      return false;
    }
    workspace.localRootSnapshot = res.value;
    showToast(targetPath ? `默认下载目录已更新：${res.value.defaultDownloadDir}` : '已清除默认下载目录。', 'success');
    return true;
  }

  async function cancelRun(runId: string): Promise<void> {
    if (!window.workbenchRuns) return;
    const res = await window.workbenchRuns.cancel({ runId });
    if (res.success) {
      runDetails.value = { ...runDetails.value, [runId]: res.value };
      await refreshRuns();
    } else {
      workspace.notice = `取消传输失败：${describeS3OpsError(res.error)}`;
    }
  }

  function loadDraftFromRun(detail: CopyRunDetail): void {
    const mapSide = (side: CopyRunDetail['spec']['source']): CopyDraftEndpoint => {
      if (side.type === 's3') {
        return {
          kind: 's3',
          connectionId: side.connectionId,
          bucket: side.bucket,
          prefix: side.prefix,
          localRootId: '',
          localSubpath: '',
        };
      }
      const matchedRoot = workspace.localRoots.find(root => {
        const normRoot = root.path.replace(/\\/g, '/').replace(/\/+$/, '');
        const normSide = side.path.replace(/\\/g, '/').replace(/\/+$/, '');
        return normSide === normRoot || normSide.startsWith(normRoot + '/');
      });
      const matchedGrant = matchedRoot
        ? undefined
        : sessionLocalGrants.value.find(grant => {
            const normGrant = grant.basePath.replace(/\\/g, '/').replace(/\/+$/, '');
            const normSide = side.path.replace(/\\/g, '/').replace(/\/+$/, '');
            return normSide === normGrant || normSide.startsWith(normGrant + '/');
          });
      const basePath = matchedRoot?.path || matchedGrant?.basePath || '';
      const subpath = basePath
        ? side.path.slice(basePath.length).replace(/\\/g, '/').replace(/^\/+/, '')
        : '';
      return {
        kind: 'local',
        connectionId: '',
        bucket: '',
        prefix: '',
        localRootId: matchedRoot?.id || '',
        localGrantId: matchedGrant?.grantId || '',
        localSubpath: subpath ? (subpath.endsWith('/') ? subpath : subpath + '/') : '',
      };
    };
    draft.value = {
      operation: detail.spec.operation,
      source: mapSide(detail.spec.source),
      destination: mapSide(detail.spec.destination),
      selection: detail.spec.selection.kind === 'directory'
        ? { kind: 'directory' }
        : detail.spec.selection.kind === 'file'
          ? { kind: 'file', sourceName: detail.spec.selection.sourceName, destinationName: detail.spec.selection.destinationName }
          : { kind: 'items', items: detail.spec.selection.items.map(item => ({ name: item.name, kind: item.kind })) },
      verification: detail.spec.verification,
      options: detail.spec.options
        ? {
            transfers: detail.spec.options.transfers,
            bwlimitKbps: detail.spec.options.bwlimitKbps,
            conflictPolicy: detail.spec.options.conflictPolicy,
            ...(detail.spec.options.includePatterns ? { includePatterns: [...detail.spec.options.includePatterns] } : {}),
            ...(detail.spec.options.excludePatterns ? { excludePatterns: [...detail.spec.options.excludePatterns] } : {}),
          }
        : defaultDraftOptions(),
    };
    transfersOpen.value = false;
    section.value = 'copy';
    transferTab.value = 'create';
    copyStep.value = 'edit';
  }

  function endpointText(side: CopyDraftEndpoint): string {
    if (side.kind === 's3') {
      const name = workspace.connections.find(item => item.id === side.connectionId)?.displayName || '未选择连接';
      return `${name} / ${side.bucket || '未选 Bucket'} / ${side.prefix || '根目录'}`;
    }
    if (side.localGrantId) {
      const grant = sessionLocalGrants.value.find(item => item.grantId === side.localGrantId);
      return grant ? `临时授权: ${joinLocalAbsolutePath(grant.basePath, side.localSubpath)}` : '未选择本地目录';
    }
    const root = workspace.localRoots.find(item => item.id === side.localRootId);
    return root ? `本地: ${joinLocalAbsolutePath(root.path, side.localSubpath)}` : '未选择本地目录';
  }

  async function saveConnection(request: SaveConnectionRequest): Promise<S3StorageConnection> {
    const saved = await window.workbenchConnections.save(request);
    await Promise.all([workspace.refreshCatalog(), refreshCredentials()]);
    workspace.resetConnection(saved.id);
    invalidatePreview();
    return saved;
  }

  async function removeConnection(connectionId: string, expectedRevision: string, authorizationToken?: string): Promise<void> {
    await window.workbenchConnections.remove({
      connectionId,
      expectedRevision,
      ...(authorizationToken ? { authorizationToken } : {}),
    });
    workspace.removeConnectionPanes(connectionId);
    await Promise.all([workspace.refreshCatalog(), refreshCredentials(), refreshBookmarks()]);
    invalidatePreview();
  }

  function collectLegacyNameCandidates(): import('../../electron/common/storage-workbench/connection-ipc').LegacyNameCandidate[] {
    const configStore = useConfigStore();
    let list = [...configStore.connections] as unknown as Array<Record<string, unknown>>;
    if (!list.length) {
      try {
        const raw = localStorage.getItem('config');
        if (raw) {
          const parsed = JSON.parse(raw) as { connections?: unknown[] };
          if (Array.isArray(parsed.connections)) {
            list = parsed.connections.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
          }
        }
      } catch {
        list = [];
      }
    }
    return list.map((item, idx) => {
      const nameCandidates = [item.displayName, item.name, item.id, item.bucket, item.endpoint];
      const candidateDisplayName = nameCandidates
        .map(val => (typeof val === 'string' ? val.trim() : ''))
        .find(val => val.length > 0) || `旧连接-${idx + 1}`;
      return {
        legacyKey: String(item.id || `${idx}-${candidateDisplayName}`),
        candidateDisplayName,
        endpoint: typeof item.endpoint === 'string' ? item.endpoint : '',
        ...(typeof item.useSSL === 'boolean' ? { useSSL: item.useSSL } : {}),
        ...(typeof item.pathStyle === 'boolean' ? { pathStyle: item.pathStyle } : {}),
        ...(typeof item.bucket === 'string' ? { bucket: item.bucket } : {}),
        ...(typeof item.pathPrefix === 'string' ? { pathPrefix: item.pathPrefix } : {}),
        accessKeyId: typeof item.accessKeyId === 'string' ? item.accessKeyId : '',
        ...(typeof item.readonly === 'boolean' ? { readonly: item.readonly } : {}),
      };
    });
  }

  async function previewLegacyNameRepair() {
    const candidates = collectLegacyNameCandidates();
    return window.workbenchConnections.previewNameRepair({ candidates });
  }

  async function applyLegacyNameRepair(updates: readonly { connectionId: string; expectedRevision: string; newDisplayName: string }[]) {
    const result = await window.workbenchConnections.applyNameRepair({ updates });
    await Promise.all([workspace.refreshCatalog(), refreshCredentials()]);
    for (const conn of result.updatedConnections) workspace.resetConnection(conn.id);
    invalidatePreview();
    return result;
  }

  async function lockConnection(connectionId: string, expectedRevision: string): Promise<S3StorageConnection> {
    const locked = await window.workbenchConnections.lock({ connectionId, expectedRevision });
    await Promise.all([workspace.refreshCatalog(), refreshCredentials()]);
    workspace.resetConnection(locked.id);
    invalidatePreview();
    return locked;
  }

  async function testSavedConnection(connectionId: string, expectedRevision?: string): Promise<ConnectionTestResult> {
    return window.workbenchConnections.testConnection({ connectionId, expectedRevision });
  }

  async function clearLegacyLockReview(connectionId: string, expectedRevision: string): Promise<S3StorageConnection> {
    const updated = await window.workbenchConnections.clearReviewFlag({
      connectionId,
      expectedRevision,
      flag: 'legacyLockReview',
    });
    await Promise.all([workspace.refreshCatalog(), refreshCredentials()]);
    workspace.resetConnection(updated.id);
    invalidatePreview();
    return updated;
  }

  async function restoreConnectionHistory(request: {
    connectionId: string;
    expectedRevision: string;
    historyId: string;
    authorizationToken: string;
    dataPermissionAuthorizationToken?: string;
    confirmDataWritePromotion?: boolean;
    replacementCredentialSelection?: { id: string; revision: string };
  }): Promise<S3StorageConnection> {
    const restored = await window.workbenchConnections.restoreHistory(request);
    await Promise.all([workspace.refreshCatalog(), refreshCredentials()]);
    workspace.resetConnection(restored.id);
    invalidatePreview();
    return restored;
  }

  async function restoreConnectionTombstone(request: {
    connectionId: string;
    finalRevision: string;
    authorizationToken: string;
    replacementCredentialSelection?: { id: string; revision: string };
  }): Promise<S3StorageConnection> {
    const restored = await window.workbenchConnections.restoreTombstone(request);
    await Promise.all([workspace.refreshCatalog(), refreshCredentials()]);
    workspace.resetConnection(restored.id);
    invalidatePreview();
    return restored;
  }

  function scanLegacyCandidates(): void {
    legacyImportError.value = '';
    const configStore = useConfigStore();
    let list = [...configStore.connections];
    if (!list.length) {
      try {
        const raw = localStorage.getItem('config');
        if (raw) {
          const parsed = JSON.parse(raw) as { connections?: any[] };
          if (Array.isArray(parsed.connections)) {
            const native = (window as any).native as { decryptSecret?: (v: string) => string } | undefined;
            list = parsed.connections.map(item => ({
              ...item,
              accessKeySecret: native?.decryptSecret?.(item.accessKeySecret || '') || item.accessKeySecret || '',
            }));
          }
        }
      } catch {
        legacyImportError.value = '读取旧版配置失败。';
      }
    }

    legacyCandidates.value = list.map((item, idx) => {
      const endpoint = String(item.endpoint || '').trim();
      const accessKeyId = String(item.accessKeyId || '').trim();
      const accessKeySecret = String(item.accessKeySecret || '');
      const bucket = String(item.bucket || '').trim();
      const prefix = String(item.pathPrefix || '').trim();
      let error: string | null = null;
      let resolvedEndpoint = endpoint;
      let resolvedUseSSL = item.useSSL !== false;
      if (!endpoint) error = '缺少 Endpoint';
      else if (!accessKeyId || !accessKeySecret) error = '缺少凭据';
      else {
        resolvedEndpoint = endpoint.includes('://') ? endpoint : `${resolvedUseSSL ? 'https' : 'http'}://${endpoint}`;
        try {
          const parsed = new URL(resolvedEndpoint);
          if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
            error = 'Endpoint 格式无效或包含内联密码';
          } else {
            resolvedUseSSL = parsed.protocol === 'https:';
          }
        } catch {
          error = 'Endpoint 格式无效';
        }
      }
      const rawItem = item as unknown as Record<string, unknown>;
      const nameCandidates = [rawItem.displayName, rawItem.name, item.id, item.bucket, item.endpoint];
      const displayName = nameCandidates
        .map(val => (typeof val === 'string' ? val.trim() : ''))
        .find(val => val.length > 0) || `旧连接-${idx + 1}`;
      return {
        key: String(item.id || `${idx}-${displayName}`),
        selected: !error && !item.temporary,
        displayName,
        group: String(item.group || '默认分组'),
        endpoint: resolvedEndpoint,
        region: String(item.region || 'us-east-1'),
        useSSL: resolvedUseSSL,
        pathStyle: item.pathStyle !== false,
        bucket,
        pathPrefix: prefix,
        accessKeyId,
        accessKeySecret,
        enabled: item.enabled !== false,
        readonly: !!item.readonly,
        temporary: !!item.temporary,
        error,
      };
    });
    legacyModalOpen.value = true;
  }

  async function importSelectedLegacy(): Promise<{ imported: number; failed: string[] }> {
    const selected = legacyCandidates.value.filter(item => item.selected && !item.error);
    if (!selected.length) return { imported: 0, failed: [] };
    legacyImporting.value = true;
    legacyImportError.value = '';
    const failed: string[] = [];
    let imported = 0;
    try {
      for (const item of selected) {
        const scopePolicy = item.bucket
          ? item.pathPrefix
            ? { kind: 'prefix' as const, bucket: item.bucket, prefix: item.pathPrefix.endsWith('/') ? item.pathPrefix : item.pathPrefix + '/' }
            : { kind: 'bucket' as const, bucket: item.bucket }
          : { kind: 'allAuthorizedBuckets' as const };
        const defaultLocation = item.bucket
          ? {
              container: item.bucket,
              rawPath: item.pathPrefix
                ? (item.pathPrefix.endsWith('/') ? item.pathPrefix : item.pathPrefix + '/')
                : '',
            }
          : null;
        try {
          createS3StorageConnection({
            schemaVersion: 1,
            provider: 's3',
            id: 'preview-check',
            displayName: item.displayName,
            group: item.group,
            enabled: item.enabled,
            configLocked: true,
            dataReadOnly: Boolean(item.readonly),
            lockStateSource: item.readonly ? 'legacyReadonly' : 'default',
            revision: 'r1',
            source: { kind: 'managed' },
            publicConfig: {
              endpoint: item.endpoint,
              region: item.region,
              useSSL: item.useSSL,
              pathStyle: item.pathStyle,
            },
            credentialRef: { id: 'c1', revision: 'cr1', lifetime: item.temporary ? 'session' : 'persistent' },
            scopePolicy,
            scopeRevision: 'sr1',
            defaultLocation: defaultLocation ? { ...defaultLocation, connectionId: 'preview-check', scopeRevision: 'sr1' } : null,
          });
          await window.workbenchConnections.save({
            connectionId: null,
            expectedRevision: null,
            displayName: item.displayName,
            group: item.group,
            enabled: item.enabled,
            configLocked: true,
            dataReadOnly: Boolean(item.readonly),
            lockStateSource: item.readonly ? 'legacyReadonly' : 'default',
            publicConfig: {
              endpoint: item.endpoint,
              region: item.region,
              useSSL: item.useSSL,
              pathStyle: item.pathStyle,
            },
            scopePolicy,
            defaultLocation,
            lifetime: item.temporary ? 'session' : 'persistent',
            credentials: {
              accessKeyId: item.accessKeyId,
              accessKeySecret: item.accessKeySecret,
            },
          });
          imported += 1;
        } catch (err) {
          const code = err instanceof Error ? err.message : 'IMPORT_FAILED';
          failed.push(`${item.displayName}: ${code}`);
        }
      }
      await refreshAll();
      if (!failed.length) legacyModalOpen.value = false;
      else legacyImportError.value = `部分导入失败：${failed.join('；')}`;
      return { imported, failed };
    } finally {
      legacyImporting.value = false;
    }
  }

  function describeS3OpsError(code: string): string {
    const map: Record<string, string> = {
      CONFIG_LOCKED: '连接配置已锁定，须先通过名称验证解锁后才可修改配置或轮换凭据。',
      CONNECTION_CONFIG_LOCKED: '连接配置已锁定，须先通过名称验证解锁后才可修改配置或轮换凭据。',
      CONNECTION_DATA_READ_ONLY: '当前连接处于只读保护模式，禁止修改、覆盖或删除文件。',
      DATA_READ_ONLY: '当前连接处于只读保护模式，禁止修改、覆盖或删除文件。',
      STALE_REVISION: '连接配置已变更，请刷新后重试。',
      CONNECTION_CHANGED: '连接配置已变更，请重新发起操作。',
      SCOPE_DENIED: '当前路径超出该连接的授权访问范围，或连接处于只读保护模式。',
      CONNECTION_DISABLED: '当前连接已停用，请先启用连接。',
      CONNECTION_NOT_FOUND: '未找到对应连接配置。',
      UNSUPPORTED_OPERATION: '暂不支持两个本地目录之间直接复制，请至少选择一端为对象存储。',
      SYNC_EMPTY_SOURCE_BLOCKED: '源目录为空，已自动拦截镜像同步以防止误删目标端数据。',
      DEFAULT_DOWNLOAD_DIR_UNSET: '尚未设置默认下载目录，请先选择保存文件夹。',
      LOCAL_ROOT_NOT_FOUND: '所选本地目录不存在或已被移动。',
      LOCAL_ROOT_NOT_DIRECTORY: '所选目标不是有效的文件夹。',
      LOCAL_ROOT_ACCESS_DENIED: '所选本地文件夹缺少读写权限。',
      LOCAL_ROOT_OUTSIDE_SCOPE: '所选文件路径超出了已授权目录范围。',
      INVALID_LOCAL_ROOT: '本地目录路径无效（不支持网络共享路径或直接授权整个磁盘根目录）。',
      PREVIEW_NOT_FOUND: '传输预演已失效，请重新发起传输。',
      PREVIEW_ALREADY_CONSUMED: '该传输计划已提交过，请勿重复启动。',
      INVALID_NAME: '文件夹名称无效：不可为空、不可包含 / 或 \\、不可为 . 或 ..，且 UTF-8 长度需符合对象键限制。',
      EMPTY_TARGETS: '未指定待删除目标。',
      TOO_MANY_TARGETS: '单次最多选择 1000 个直接子项执行删除。',
      PREVIEW_UNAVAILABLE: '删除预演不存在或已被消费，请重新发起删除预演。',
      PREVIEW_EXPIRED: '删除预演已超过 15 分钟有效期，请重新生成预演清单。',
      REQUEST_DUPLICATE: '该删除请求正在处理或已完成，请勿重复提交。',
      OBJECT_NOT_FOUND: '目标对象已不存在，请刷新目录后重试。',
      OBJECT_ALREADY_EXISTS: '当前目录已存在同名对象，请更换名称后重试。',
      HEAD_OBJECT_FAILED: '读取对象元数据失败，请检查权限或连接状态。',
      RENAME_FAILED: '对象重命名失败（复制或清理原对象未完成），请刷新目录确认状态。',
      ETAG_CONFLICT: '远端对象已被其他客户端修改（ETag 版本冲突），已拒绝覆盖以保护最新数据。',
      PAYLOAD_TOO_LARGE: '在线编辑保存仅支持不超过 2 MB 的文本文件。',
      METADATA_UPDATE_FAILED: '更新对象属性头失败，请检查写入权限与连接状态。',
      TEXT_SAVE_FAILED: '保存文本回写失败，请检查连接权限后重试。',
      SIGN_URL_FAILED: '生成预签名链接失败，请检查连接凭据与权限。',
      INVALID_PATH: '对象键或名称包含非法字符（如 /、\\、..）或超出 UTF-8 长度限制。',
      INVALID_REQUEST: '请求参数无效或超出允许范围。',
      LOCAL_ROOT_UNAVAILABLE: '所选本地目录当前不可访问或已被移除。',
      PATH_OUTSIDE_ROOT: '目标文件位于已登记本地目录范围之外。',
      PREVIEW_FILE_NOT_FOUND: '目标文件不存在或已变更为目录。',
      ENDPOINT_UNREACHABLE: '无法连接到 S3 服务端点或本地存储。',
    };
    return map[code] || '操作未能完成，请检查连接状态与访问权限后重试。';
  }

  function refreshMatchingS3Panes(connectionId: string, bucket: string, prefix: string, clearSelection = false): void {
    for (const pane of Object.values(workspace.session.panes)) {
      if (pane.endpointRef.kind !== 'connection' || pane.endpointRef.connectionId !== connectionId) continue;
      if (!pane.browserState || pane.browserState.location.bucket !== bucket) continue;
      const panePrefix = pane.browserState.location.prefix;
      if (panePrefix === prefix) {
        if (clearSelection) pane.browserState.selected = [];
        void workspace.loadPage(pane, 'reset');
      } else if (prefix.startsWith(panePrefix)) {
        pane.browserState.foldedChains = {};
      }
    }
  }

  function removeCopySelectionItem(index: number): void {
    if (draft.value.selection.kind !== 'items') return;
    const next = draft.value.selection.items.filter((_, idx) => idx !== index);
    if (next.length === 1) {
      const only = next[0];
      if (only.kind === 'file') {
        draft.value.selection = { kind: 'file', sourceName: only.name, destinationName: only.name };
        return;
      }
      if (draft.value.source.kind === 's3') draft.value.source.prefix = `${draft.value.source.prefix}${only.name}/`;
      else draft.value.source.localSubpath = `${draft.value.source.localSubpath}${only.name}/`;
      draft.value.selection = { kind: 'directory' };
      return;
    }
    draft.value.selection = next.length ? { kind: 'items', items: next } : { kind: 'directory' };
  }

  function openCreateFolderModal(pane: WorkbenchPane): void {
    if (pane.endpointRef.kind !== 'connection' || !pane.browserState) {
      workspace.notice = '仅可在 S3 连接的具体 Bucket 目录中新建文件夹。';
      return;
    }
    const bucket = pane.browserState.location.bucket;
    if (!bucket) {
      workspace.notice = '请先进入具体 Bucket 再新建文件夹。';
      return;
    }
    const profile = workspace.connectionFor(pane.endpointRef);
    if (!profile) return;
    if (!profile.enabled) {
      workspace.notice = '当前连接已停用，无法新建文件夹。';
      return;
    }
    if (profile.dataReadOnly) {
      workspace.notice = '当前连接处于只读保护模式，禁止新建文件夹。';
      return;
    }
    createFolderModal.value = {
      open: true,
      connectionId: profile.id,
      expectedRevision: profile.revision,
      bucket,
      parentPrefix: pane.browserState.location.prefix,
      folderName: '',
      submitting: false,
      error: '',
    };
  }

  async function submitCreateFolder(): Promise<void> {
    const modal = createFolderModal.value;
    if (!modal.open || modal.submitting) return;
    const folderName = modal.folderName.trim();
    if (!folderName || folderName === '.' || folderName === '..' || folderName.includes('/') || folderName.includes('\\')) {
      modal.error = describeS3OpsError('INVALID_NAME');
      return;
    }
    if (!window.workbenchS3Ops) {
      modal.error = '当前运行环境未提供 S3 对象操作服务。';
      return;
    }
    modal.submitting = true;
    modal.error = '';
    try {
      const res = await window.workbenchS3Ops.createDirectory({
        connectionId: modal.connectionId,
        expectedRevision: modal.expectedRevision,
        bucket: modal.bucket,
        parentPrefix: modal.parentPrefix,
        folderName,
      });
      if (!res.success) {
        modal.error = describeS3OpsError(res.error);
        return;
      }
      const { connectionId, bucket, parentPrefix } = modal;
      modal.open = false;
      refreshMatchingS3Panes(connectionId, bucket, parentPrefix);
      showToast(`已创建文件夹“${folderName}”。`, 'success');
    } catch (err) {
      modal.error = err instanceof Error ? describeS3OpsError(err.message) : '创建文件夹失败。';
    } finally {
      modal.submitting = false;
    }
  }

  async function openS3DeleteModal(pane: WorkbenchPane, explicitTargets?: S3DeleteTargetItem[]): Promise<void> {
    if (pane.endpointRef.kind !== 'connection' || !pane.browserState) {
      workspace.notice = '当前工作区仅支持对 S3 连接对象执行删除操作。';
      return;
    }
    const bucket = pane.browserState.location.bucket;
    if (!bucket) {
      workspace.notice = '请先进入具体 Bucket 再执行删除操作。';
      return;
    }
    const profile = workspace.connectionFor(pane.endpointRef);
    if (!profile) return;
    if (!profile.enabled) {
      workspace.notice = '当前连接已停用，禁止执行删除操作。';
      return;
    }
    if (profile.dataReadOnly) {
      workspace.notice = '当前连接处于只读保护模式，禁止删除对象或目录。';
      return;
    }
    const targets: S3DeleteTargetItem[] = explicitTargets?.length
      ? explicitTargets.map(item => ({ name: item.name, kind: item.kind }))
      : selectedEntriesFromPane(pane).map(item => ({
          name: item.name,
          kind: item.type === 'directory' ? 'directory' : 'file',
        }));
    if (!targets.length) {
      workspace.notice = '请先勾选或右键选择要删除的文件或文件夹。';
      return;
    }
    if (targets.length > 1000) {
      workspace.notice = '单次最多选择 1000 个直接子项执行删除。';
      return;
    }
    if (!window.workbenchS3Ops) {
      workspace.notice = '当前运行环境未提供 S3 对象操作服务。';
      return;
    }

    deleteModal.value = {
      open: true,
      connectionId: profile.id,
      expectedRevision: profile.revision,
      bucket,
      parentPrefix: pane.browserState.location.prefix,
      previewLoading: true,
      executeLoading: false,
      confirmed: false,
      error: '',
      preview: null,
      result: null,
    };

    try {
      const res = await window.workbenchS3Ops.previewDelete({
        connectionId: profile.id,
        expectedRevision: profile.revision,
        bucket,
        parentPrefix: pane.browserState.location.prefix,
        targets,
      });
      if (!deleteModal.value.open) return;
      if (!res.success) {
        deleteModal.value.error = describeS3OpsError(res.error);
        return;
      }
      deleteModal.value.preview = res.value;
    } catch (err) {
      if (deleteModal.value.open) {
        deleteModal.value.error = err instanceof Error ? describeS3OpsError(err.message) : '删除预演失败。';
      }
    } finally {
      if (deleteModal.value.open) deleteModal.value.previewLoading = false;
    }
  }

  async function generateS3ShareUrl(): Promise<void> {
    const modal = shareModal.value;
    if (!modal.open) return;
    if (!window.workbenchS3Ops?.signReadUrl) {
      modal.error = '当前运行环境未提供预签名链接服务。';
      return;
    }
    const targetKeys = modal.keys.length ? modal.keys : (modal.key ? [modal.key] : []);
    if (!targetKeys.length) return;
    modal.loading = true;
    modal.error = '';
    try {
      const results = await Promise.all(
        targetKeys.map(itemKey =>
          window.workbenchS3Ops.signReadUrl({
            connectionId: modal.connectionId,
            expectedRevision: modal.expectedRevision,
            bucket: modal.bucket,
            key: itemKey,
            expiresInSeconds: modal.expiresInSeconds,
            disposition: modal.disposition,
            responseContentType: 'omit',
          })
        )
      );
      if (!shareModal.value.open) return;
      const firstFailed = results.find(r => !r.success);
      if (firstFailed && !firstFailed.success) {
        modal.error = describeS3OpsError(firstFailed.error);
        modal.url = '';
        modal.expiresAt = 0;
        return;
      }
      const urls: string[] = [];
      let expiresAt = 0;
      for (const r of results) {
        if (r.success) {
          urls.push(r.value.url);
          if (!expiresAt || r.value.expiresAt < expiresAt) expiresAt = r.value.expiresAt;
        }
      }
      modal.url = urls.join('\n');
      modal.expiresAt = expiresAt;
    } catch (err) {
      if (shareModal.value.open) {
        modal.error = err instanceof Error ? describeS3OpsError(err.message) : '生成预签名链接失败。';
        modal.url = '';
        modal.expiresAt = 0;
      }
    } finally {
      if (shareModal.value.open) modal.loading = false;
    }
  }

  async function openS3ShareModal(pane: WorkbenchPane, target: WorkbenchEntry | readonly WorkbenchEntry[]): Promise<void> {
    const bucket = pane.browserState?.location.bucket || '';
    const profile = workspace.connectionFor(pane.endpointRef);
    const cap = resolveEndpointCapabilities({ endpointRef: pane.endpointRef, connection: profile, bucket });
    const list = (Array.isArray(target) ? target : [target]).filter(item => item.type !== 'directory');
    if (!cap.supportsPresignedShare || !cap.inBucket || !profile || !list.length) {
      workspace.notice = '请选择 S3 存储桶内的文件后再生成预签名分享链接。';
      return;
    }
    if (list.length > 100) {
      workspace.notice = '批量生成预签名分享链接单次最多支持 100 个文件。';
      return;
    }
    if (!cap.canReadObjects) {
      workspace.notice = '当前连接已停用，无法生成分享链接。';
      return;
    }
    shareModal.value = {
      open: true,
      connectionId: profile.id,
      expectedRevision: profile.revision,
      connectionName: profile.displayName,
      bucket,
      key: list[0].objectName,
      keys: list.map(item => item.objectName),
      entryName: list.length > 1 ? `已选 ${list.length} 个文件` : list[0].name,
      expiresInSeconds: 3600,
      disposition: 'inline',
      loading: false,
      url: '',
      expiresAt: 0,
      error: '',
    };
    await generateS3ShareUrl();
  }

  async function openS3ObjectDetailModal(pane: WorkbenchPane, entry: WorkbenchEntry): Promise<void> {
    const bucket = pane.browserState?.location.bucket || '';
    const profile = workspace.connectionFor(pane.endpointRef);
    const cap = resolveEndpointCapabilities({ endpointRef: pane.endpointRef, connection: profile, bucket });
    if (!cap.supportsObjectHeadMetadata || !cap.inBucket || !profile || entry.type === 'directory') {
      workspace.notice = '仅支持查看 S3 连接内单个对象的属性详情。';
      return;
    }
    if (!cap.canReadObjects) {
      workspace.notice = '当前连接已停用，无法读取对象元数据。';
      return;
    }
    if (!window.workbenchS3Ops?.headObject) {
      workspace.notice = '当前运行环境未提供对象元数据查询服务。';
      return;
    }
    const editable = Boolean(profile.enabled && !profile.dataReadOnly);
    objectDetailModal.value = {
      open: true,
      connectionId: profile.id,
      expectedRevision: profile.revision,
      connectionName: profile.displayName,
      bucket,
      key: entry.objectName,
      editable,
      loading: true,
      saving: false,
      error: '',
      saveError: '',
      editContentType: '',
      editCacheControl: '',
      editMetadataRows: [],
      detail: null,
    };
    try {
      const res = await window.workbenchS3Ops.headObject({
        connectionId: profile.id,
        expectedRevision: profile.revision,
        bucket,
        key: entry.objectName,
      });
      if (!objectDetailModal.value.open) return;
      if (!res.success) {
        objectDetailModal.value.error = describeS3OpsError(res.error);
        return;
      }
      objectDetailModal.value.detail = res.value;
      objectDetailModal.value.editContentType = res.value.contentType || '';
      objectDetailModal.value.editCacheControl = res.value.cacheControl || '';
      objectDetailModal.value.editMetadataRows = Object.entries(res.value.metadata || {}).map(([k, v]) => ({
        key: k,
        value: v,
      }));
    } catch (err) {
      if (objectDetailModal.value.open) {
        objectDetailModal.value.error = err instanceof Error ? describeS3OpsError(err.message) : '读取对象元数据失败。';
      }
    } finally {
      if (objectDetailModal.value.open) objectDetailModal.value.loading = false;
    }
  }

  function addObjectMetadataRow(): void {
    if (objectDetailModal.value.editMetadataRows.length >= 32) return;
    objectDetailModal.value.editMetadataRows.push({ key: '', value: '' });
  }

  function removeObjectMetadataRow(index: number): void {
    objectDetailModal.value.editMetadataRows.splice(index, 1);
  }

  async function submitS3ObjectMetadata(): Promise<void> {
    const modal = objectDetailModal.value;
    if (!modal.open || !modal.detail || !modal.editable || modal.saving) return;
    if (!window.workbenchS3Ops?.updateObjectMetadata) {
      modal.saveError = '当前环境未提供对象属性更新服务。';
      return;
    }
    const metadata: Record<string, string> = {};
    for (const row of modal.editMetadataRows) {
      const rawKey = row.key.trim().toLowerCase().replace(/^x-amz-meta-/, '');
      if (!rawKey && !row.value.trim()) continue;
      if (!/^[a-z0-9_-]{1,64}$/.test(rawKey)) {
        modal.saveError = '自定义属性键仅支持小写字母、数字、下划线或连字符（无需重复填写 x-amz-meta-）。';
        return;
      }
      metadata[rawKey] = row.value.trim();
    }
    modal.saving = true;
    modal.saveError = '';
    try {
      const res = await window.workbenchS3Ops.updateObjectMetadata({
        connectionId: modal.connectionId,
        expectedRevision: modal.expectedRevision,
        bucket: modal.bucket,
        key: modal.key,
        ...(modal.detail.eTag ? { expectedETag: modal.detail.eTag } : {}),
        contentType: modal.editContentType.trim(),
        cacheControl: modal.editCacheControl.trim(),
        metadata,
      });
      if (!res.success) {
        modal.saveError = describeS3OpsError(res.error);
        return;
      }
      modal.detail = res.value;
      modal.editContentType = res.value.contentType || '';
      modal.editCacheControl = res.value.cacheControl || '';
      modal.editMetadataRows = Object.entries(res.value.metadata || {}).map(([k, v]) => ({ key: k, value: v }));
      if (res.value.parentPrefix !== undefined) {
        refreshMatchingS3Panes(modal.connectionId, modal.bucket, res.value.parentPrefix);
      }
      showToast('已更新对象属性头与元数据。', 'success');
    } catch (err) {
      modal.saveError = err instanceof Error ? describeS3OpsError(err.message) : '更新对象属性失败。';
    } finally {
      modal.saving = false;
    }
  }

  function openS3RenameModal(pane: WorkbenchPane, entry: WorkbenchEntry): void {
    const bucket = pane.browserState?.location.bucket || '';
    const profile = workspace.connectionFor(pane.endpointRef);
    const cap = resolveEndpointCapabilities({ endpointRef: pane.endpointRef, connection: profile, bucket });
    if (!cap.supportsObjectRename || !cap.inBucket || !profile || entry.type === 'directory') {
      workspace.notice = '仅支持重命名 S3 连接内的单个文件对象。';
      return;
    }
    if (!profile.enabled) {
      workspace.notice = '当前连接已停用，无法执行重命名。';
      return;
    }
    if (profile.dataReadOnly) {
      workspace.notice = '当前连接处于只读保护模式，禁止重命名对象。';
      return;
    }
    const slash = entry.objectName.lastIndexOf('/');
    const parentPrefix = slash >= 0 ? entry.objectName.slice(0, slash + 1) : '';
    renameModal.value = {
      open: true,
      connectionId: profile.id,
      expectedRevision: profile.revision,
      bucket,
      sourceKey: entry.objectName,
      parentPrefix,
      originalName: entry.name,
      newName: entry.name,
      submitting: false,
      error: '',
    };
  }

  async function submitS3Rename(): Promise<void> {
    const modal = renameModal.value;
    if (!modal.open || modal.submitting) return;
    const nextName = modal.newName.trim();
    if (!nextName || nextName === '.' || nextName === '..' || nextName.includes('/') || nextName.includes('\\')) {
      modal.error = describeS3OpsError('INVALID_PATH');
      return;
    }
    if (nextName === modal.originalName) {
      modal.error = '新文件名与当前名称相同。';
      return;
    }
    if (!window.workbenchS3Ops?.renameObject) {
      modal.error = '当前运行环境未提供 S3 对象重命名服务。';
      return;
    }
    modal.submitting = true;
    modal.error = '';
    try {
      const res = await window.workbenchS3Ops.renameObject({
        connectionId: modal.connectionId,
        expectedRevision: modal.expectedRevision,
        bucket: modal.bucket,
        sourceKey: modal.sourceKey,
        newName: nextName,
      });
      if (!res.success) {
        modal.error = describeS3OpsError(res.error);
        return;
      }
      const { connectionId, bucket, parentPrefix } = modal;
      modal.open = false;
      refreshMatchingS3Panes(connectionId, bucket, parentPrefix, true);
      showToast(`已重命名为“${nextName}”。`, 'success');
    } catch (err) {
      modal.error = err instanceof Error ? describeS3OpsError(err.message) : '重命名对象失败。';
    } finally {
      modal.submitting = false;
    }
  }

  async function confirmS3Delete(): Promise<void> {
    const modal = deleteModal.value;
    if (!modal.open || !modal.preview || !modal.confirmed || modal.executeLoading) return;
    if (Date.now() >= modal.preview.expiresAt) {
      modal.error = describeS3OpsError('PREVIEW_EXPIRED');
      return;
    }
    if (!window.workbenchS3Ops) {
      modal.error = '当前运行环境未提供 S3 对象操作服务。';
      return;
    }
    modal.executeLoading = true;
    modal.error = '';
    try {
      const res = await window.workbenchS3Ops.executeDelete({
        deletePreviewId: modal.preview.deletePreviewId,
        requestId: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `del-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
      });
      if (!res.success) {
        modal.error = describeS3OpsError(res.error);
        return;
      }
      modal.result = res.value;
      if (res.value.deletedCount > 0) {
        refreshMatchingS3Panes(modal.connectionId, modal.bucket, modal.parentPrefix, true);
      }
      if (res.value.status === 'succeeded') {
        modal.open = false;
        showToast(`已永久删除 ${res.value.deletedCount} 个对象。`, 'success');
      }
    } catch (err) {
      modal.error = err instanceof Error ? describeS3OpsError(err.message) : '执行删除失败。';
    } finally {
      modal.executeLoading = false;
    }
  }

  async function openEntryPreview(pane: WorkbenchPane, entry: WorkbenchEntry): Promise<void> {
    if (!pane.browserState || entry.type === 'directory') return;
    if (!window.previewWindow) {
      workspace.notice = '当前环境未挂载独立预览窗口桥接能力。';
      return;
    }
    const descriptor = resolvePreviewDescriptor(entry.name || entry.objectName);
    if (!descriptor.supported || !descriptor.fileType) {
      workspace.notice = `暂不支持预览此文件类型（${descriptor.fileExtension || entry.name}）。`;
      return;
    }

    const theme = settingStore.themeMode === 'dark' ? 'dark' : 'light';
    let url = '';
    let resolvedSize = entry.size;
    let images: PreviewImageItem[] | undefined;
    let imageStartIndex: number | undefined;

    let canSaveText = false;
    let previewMeta: {
      connectionId?: string;
      expectedRevision?: string;
      expectedETag?: string;
      contentType?: string;
    } = {};

    if (pane.endpointRef.kind === 'connection') {
      const profile = workspace.connectionFor(pane.endpointRef);
      const bucket = pane.browserState.location.bucket;
      if (!profile || !bucket) {
        workspace.notice = '请先选择有效的连接和 Bucket 后再预览对象。';
        return;
      }
      if (!window.workbenchS3Ops) {
        workspace.notice = '当前环境未提供 S3 只读签名服务。';
        return;
      }
      const res = await window.workbenchS3Ops.signReadUrl({
        connectionId: profile.id,
        expectedRevision: profile.revision,
        bucket,
        key: entry.objectName,
      });
      if (!res.success) {
        workspace.notice = `生成只读预览链接失败：${describeS3OpsError(res.error)}`;
        return;
      }
      url = res.value.url;
      if (
        descriptor.fileType === 'text' &&
        profile.enabled &&
        !profile.dataReadOnly &&
        entry.size <= 2 * 1024 * 1024 &&
        typeof window.workbenchS3Ops.headObject === 'function' &&
        typeof window.workbenchS3Ops.putTextObject === 'function'
      ) {
        try {
          const head = await window.workbenchS3Ops.headObject({
            connectionId: profile.id,
            expectedRevision: profile.revision,
            bucket,
            key: entry.objectName,
          });
          if (head.success && head.value.size <= 2 * 1024 * 1024 && head.value.eTag) {
            resolvedSize = head.value.size;
            canSaveText = true;
            previewMeta = {
              connectionId: profile.id,
              expectedRevision: profile.revision,
              expectedETag: head.value.eTag,
              contentType: head.value.contentType || undefined,
            };
          }
        } catch {}
      }
      if (descriptor.fileType === 'image') {
        const siblings = pane.browserState.window.pages
          .flatMap(page => page.entries)
          .filter(item => item.type !== 'directory' && resolvePreviewDescriptor(item.name || item.objectName).fileType === 'image')
          .slice(0, 24);
        const signed = await Promise.all(
          siblings.map(async (item): Promise<PreviewImageItem | null> => {
            if (item.objectName === entry.objectName) return { name: item.name, url, size: item.size };
            const sub = await window.workbenchS3Ops.signReadUrl({
              connectionId: profile.id,
              expectedRevision: profile.revision,
              bucket,
              key: item.objectName,
            });
            return sub.success ? { name: item.name, url: sub.value.url, size: item.size } : null;
          })
        );
        const list = signed.filter((item): item is PreviewImageItem => !!item);
        if (list.length) {
          images = list;
          const idx = list.findIndex(item => item.name === entry.name);
          imageStartIndex = idx >= 0 ? idx : 0;
        }
      }
    } else if (pane.endpointRef.kind === 'localRoot') {
      if (!window.workbenchLocalRoots?.resolvePreviewFile) {
        workspace.notice = '当前环境未提供本地受控预览服务。';
        return;
      }
      const res = await window.workbenchLocalRoots.resolvePreviewFile({
        rootId: pane.endpointRef.rootId,
        relativePath: entry.objectName,
      });
      if (!res.success) {
        workspace.notice = `打开本地文件预览失败：${describeS3OpsError(res.error)}`;
        return;
      }
      url = res.value.fileUrl;
      resolvedSize = res.value.size;
      if (descriptor.fileType === 'image') {
        images = [{ name: res.value.name, url, size: res.value.size }];
        imageStartIndex = 0;
      }
    } else {
      return;
    }

    const previewId = `wb-preview-${Date.now()}-${++previewSequence}`;
    previewTargets.set(previewId, {
      endpointRef: { ...pane.endpointRef },
      bucket: pane.browserState.location.bucket,
      prefix: pane.browserState.location.prefix,
      entry,
      ...previewMeta,
    });
    if (previewTargets.size > 20) {
      const oldestKey = previewTargets.keys().next().value;
      if (oldestKey) previewTargets.delete(oldestKey);
    }

    const payload: PreviewWindowPayload = {
      id: previewId,
      title: entry.name,
      size: resolvedSize,
      fileType: descriptor.fileType,
      fileExtension: descriptor.fileExtension,
      url,
      theme,
      themeTokens: buildPreviewThemeTokens(theme),
      images,
      imageStartIndex,
      chunked: false,
      fileSize: resolvedSize,
      canSaveText,
    };

    const opened = await window.previewWindow.open(payload);
    if (!opened.success) {
      workspace.notice = `无法打开预览窗口：${opened.error || 'UNKNOWN_ERROR'}`;
    }
  }

  function registerSessionGrant(grant: SessionLocalGrantView): void {
    const next = [grant, ...sessionLocalGrants.value.filter(item => item.grantId !== grant.grantId)];
    sessionLocalGrants.value = next.slice(0, 32);
  }

  async function triggerQuickUpload(
    pane: WorkbenchPane,
    sourceInput: 'files' | 'directory' | readonly string[],
    targetOverride?: { bucket: string; prefix: string }
  ): Promise<void> {
    if (pane.endpointRef.kind !== 'connection') {
      workspace.notice = '请向 S3 存储桶面板发起上传。';
      return;
    }
    const targetBucket = targetOverride?.bucket ?? pane.browserState?.location.bucket ?? '';
    const targetPrefix = targetOverride?.prefix ?? pane.browserState?.location.prefix ?? '';
    if (!targetBucket) {
      workspace.notice = '请先进入具体的 S3 Bucket，或拖放至目标 Bucket 行后再发起上传。';
      return;
    }
    const profile = workspace.connectionFor(pane.endpointRef);
    if (!profile || !profile.enabled) {
      workspace.notice = '当前连接已停用，禁止上传。';
      return;
    }
    if (profile.dataReadOnly) {
      workspace.notice = '当前连接处于只读保护模式，禁止上传。';
      return;
    }
    if (!window.workbenchLocalRoots) {
      workspace.notice = '当前环境未提供受控本地选择服务。';
      return;
    }
    const res = typeof sourceInput === 'string'
      ? await window.workbenchLocalRoots.pickUpload({ mode: sourceInput })
      : await window.workbenchLocalRoots.authorizePaths({ paths: sourceInput, access: 'read' });
    if (!res.success) {
      workspace.notice = res.error === 'LOCAL_ROOT_OUTSIDE_SCOPE'
        ? '拖拽上传仅支持同一父目录下的文件或文件夹组合。'
        : `快捷上传授权失败：${describeS3OpsError(res.error)}`;
      return;
    }
    const grant = res.value;
    if (!grant) return;
    registerSessionGrant(grant);

    const selection: CopyDraft['selection'] = grant.selection.kind === 'directory'
      ? { kind: 'directory' }
      : grant.selection.kind === 'file'
        ? { ...grant.selection }
        : { kind: 'items', items: grant.selection.items.map(item => ({ ...item })) };

    const destination = endpointFromPane(pane);
    destination.bucket = targetBucket;
    destination.prefix = targetPrefix;

    await executeQuickTransferDraft({
      operation: 'copy',
      source: {
        kind: 'local',
        connectionId: '',
        bucket: '',
        prefix: '',
        localRootId: '',
        localGrantId: grant.grantId,
        localSubpath: '',
      },
      destination,
      selection,
      verification: 'default',
      options: defaultDraftOptions(),
    });
  }

  async function triggerQuickDownload(
    pane: WorkbenchPane,
    explicitEntry?: WorkbenchEntry,
    mode: 'default' | 'pick' = 'default'
  ): Promise<void> {
    if (pane.endpointRef.kind !== 'connection' || !pane.browserState?.location.bucket) {
      workspace.notice = '请先进入具体的 S3 Bucket 再发起下载。';
      return;
    }
    const profile = workspace.connectionFor(pane.endpointRef);
    if (!profile || !profile.enabled) {
      workspace.notice = '当前连接已停用，禁止下载。';
      return;
    }
    if (!window.workbenchLocalRoots?.pickDownloadDir) {
      workspace.notice = '当前环境未提供受控下载目录选择服务。';
      return;
    }

    const srcEndpoint = endpointFromPane(pane);
    let selection: CopyDraft['selection'] = { kind: 'directory' };
    if (explicitEntry) {
      if (explicitEntry.type === 'directory') {
        srcEndpoint.prefix = explicitEntry.objectName;
      } else {
        const slash = explicitEntry.objectName.lastIndexOf('/');
        srcEndpoint.prefix = slash >= 0 ? explicitEntry.objectName.slice(0, slash + 1) : '';
        const baseName = slash >= 0 ? explicitEntry.objectName.slice(slash + 1) : explicitEntry.name;
        selection = { kind: 'file', sourceName: baseName, destinationName: baseName };
      }
    } else {
      const selected = selectedEntriesFromPane(pane);
      if (selected.length > 1000) {
        workspace.notice = '单次最多选择 1000 项发起下载。';
        return;
      }
      if (selected.length > 1) {
        selection = {
          kind: 'items',
          items: selected.map(item => ({ name: item.name, kind: item.type === 'directory' ? 'directory' : 'file' })),
        };
      } else if (selected.length === 1) {
        const only = selected[0];
        if (only.type === 'directory') srcEndpoint.prefix = only.objectName;
        else selection = { kind: 'file', sourceName: only.name, destinationName: only.name };
      }
    }

    let grant: SessionLocalGrantView | null = null;
    if (mode === 'default' && window.workbenchLocalRoots.authorizeDefaultDownload) {
      const auth = await window.workbenchLocalRoots.authorizeDefaultDownload();
      if (auth.success) {
        grant = auth.value;
      } else if (auth.error === 'DEFAULT_DOWNLOAD_DIR_UNSET' || auth.error === 'LOCAL_ROOT_NOT_FOUND') {
        const chosen = await pickAndSaveDefaultDownloadDir();
        if (!chosen) return;
        const retry = await window.workbenchLocalRoots.authorizeDefaultDownload();
        if (!retry.success) {
          workspace.notice = `授权默认下载目录失败：${describeS3OpsError(retry.error)}`;
          return;
        }
        grant = retry.value;
      } else {
        workspace.notice = `授权默认下载目录失败：${describeS3OpsError(auth.error)}`;
        return;
      }
    } else {
      const picked = await window.workbenchLocalRoots.pickDownloadDir();
      if (!picked.success) {
        workspace.notice = `选择下载目录失败：${describeS3OpsError(picked.error)}`;
        return;
      }
      grant = picked.value;
    }
    if (!grant) return;
    registerSessionGrant(grant);

    await executeQuickTransferDraft({
      operation: 'copy',
      source: srcEndpoint,
      destination: {
        kind: 'local',
        connectionId: '',
        bucket: '',
        prefix: '',
        localRootId: '',
        localGrantId: grant.grantId,
        localSubpath: '',
      },
      selection,
      verification: 'default',
      options: defaultDraftOptions(),
    });
  }

  function endpointToTaskEndpoint(side: CopyDraftEndpoint, label: string): { endpoint?: TaskEndpoint; error?: string } {
    if (side.kind === 's3') {
      if (!side.connectionId || !side.bucket.trim()) {
        return { error: `请完整选择${label} S3 连接与 Bucket 后再保存任务。` };
      }
      return {
        endpoint: {
          type: 's3',
          connectionId: side.connectionId,
          bucket: side.bucket.trim(),
          prefix: side.prefix.trim(),
        },
      };
    }
    if (side.localGrantId && !side.localRootId) {
      return { error: `${label}端使用了临时会话授权，不可持久化保存为任务；请改为已登记的本地白名单目录。` };
    }
    const root = workspace.localRoots.find(item => item.id === side.localRootId);
    if (!root) return { error: `请选择${label}已登记的本地目录后再保存任务。` };
    const cleanSub = normalizeLocalPrefix(side.localSubpath);
    if (cleanSub === null) return { error: `${label}本地相对子路径格式无效。` };
    return {
      endpoint: {
        type: 'local',
        nodeId: 'local-desktop',
        path: joinLocalAbsolutePath(root.path, cleanSub),
      },
    };
  }

  function taskEndpointToDraft(endpoint: TaskEndpoint): CopyDraftEndpoint {
    if (endpoint.type === 's3') {
      return {
        kind: 's3',
        connectionId: endpoint.connectionId,
        bucket: endpoint.bucket,
        prefix: endpoint.prefix,
        localRootId: '',
        localSubpath: '',
        localGrantId: '',
      };
    }
    const matchedRoot = workspace.localRoots.find(root => {
      const normRoot = root.path.replace(/\\/g, '/').replace(/\/+$/, '');
      const normSide = endpoint.path.replace(/\\/g, '/').replace(/\/+$/, '');
      return normSide === normRoot || normSide.startsWith(normRoot + '/');
    });
    const basePath = matchedRoot?.path || '';
    const subpath = basePath ? endpoint.path.slice(basePath.length).replace(/\\/g, '/').replace(/^\/+/, '') : '';
    return {
      kind: 'local',
      connectionId: '',
      bucket: '',
      prefix: '',
      localRootId: matchedRoot?.id || '',
      localGrantId: '',
      localSubpath: subpath ? (subpath.endsWith('/') ? subpath : subpath + '/') : '',
    };
  }

  async function saveDraftAsTask(name: string, taskId?: string): Promise<boolean> {
    if (!window.workbenchTasks) return false;
    const cleanName = name.trim();
    if (!cleanName) {
      draftErrors.value = ['请输入任务名称。'];
      return false;
    }
    const built = buildCopyRequestPayload(draft.value);
    if (built.errors.length || !built.payload) {
      draftErrors.value = built.errors;
      return false;
    }
    const builtOptions = built.payload.options as TaskDefinition['options'];
    const src = endpointToTaskEndpoint(draft.value.source, '源');
    if (src.error || !src.endpoint) {
      draftErrors.value = [src.error || '源端无法持久化。'];
      return false;
    }
    const dst = endpointToTaskEndpoint(draft.value.destination, '目标');
    if (dst.error || !dst.endpoint) {
      draftErrors.value = [dst.error || '目标端无法持久化。'];
      return false;
    }
    const res = await window.workbenchTasks.saveTask({
      ...(taskId ? { taskId } : {}),
      name: cleanName,
      operation: draft.value.operation,
      nodeId: 'local-desktop',
      source: src.endpoint,
      destination: dst.endpoint,
      selection: built.payload.selection as TaskDefinition['selection'],
      verification: draft.value.verification,
      options: builtOptions,
    });
    if (!res.success) {
      draftErrors.value = [`保存任务定义失败：${describeS3OpsError(res.error)}`];
      return false;
    }
    await refreshTasks();
    showToast(`已保存任务“${res.value.name}”（修订 v${res.value.revision}），未自动启动执行。`, 'success', 3200);
    return true;
  }

  function loadTaskIntoDraft(task: TaskDefinition): void {
    draft.value = {
      operation: task.operation,
      source: taskEndpointToDraft(task.source),
      destination: taskEndpointToDraft(task.destination),
      selection: task.selection.kind === 'directory'
        ? { kind: 'directory' }
        : task.selection.kind === 'file'
          ? { ...task.selection }
          : { kind: 'items', items: task.selection.items.map(item => ({ ...item })) },
      verification: task.verification,
      options: {
        transfers: task.options.transfers,
        bwlimitKbps: task.options.bwlimitKbps,
        conflictPolicy: task.options.conflictPolicy,
        ...(task.options.includePatterns ? { includePatterns: [...task.options.includePatterns] } : {}),
        ...(task.options.excludePatterns ? { excludePatterns: [...task.options.excludePatterns] } : {}),
      },
    };
    invalidatePreview();
    draftErrors.value = [];
    section.value = 'copy';
    transferTab.value = 'create';
    copyStep.value = 'edit';
  }

  async function prepareSavedTaskPreview(task: TaskDefinition): Promise<void> {
    if (!window.workbenchTasks) return;
    loadTaskIntoDraft(task);
    previewLoading.value = true;
    draftErrors.value = [];
    const expectedKey = draftKey(draft.value);
    try {
      const res = await window.workbenchTasks.prepareRun({ taskId: task.taskId });
      if (!res.success) {
        draftErrors.value = [`准备任务“${task.name}”预演失败：${describeS3OpsError(res.error)}`];
        return;
      }
      activePreview.value = {
        draftKey: expectedKey,
        previewId: res.value.previewId,
        action: res.value.action,
        itemCount: res.value.itemCount,
        totalBytes: res.value.totalBytes,
        deleteCount: res.value.deleteCount,
        overwriteCount: res.value.overwriteCount,
        skipCount: res.value.skipCount,
        emptySourceBlocked: res.value.emptySourceBlocked,
        completeness: res.value.completeness,
        expiresAt: res.value.expiresAt,
        specDigest: res.value.specDigest,
        items: res.value.items,
        truncated: res.value.truncated,
      };
      const isSafeAdditive =
        task.operation === 'copy' &&
        res.value.overwriteCount === 0 &&
        res.value.deleteCount === 0 &&
        res.value.completeness === 'complete' &&
        !res.value.emptySourceBlocked &&
        res.value.itemCount > 0;
      if (isSafeAdditive) {
        const ok = await startQuickPreviewRun(res.value.previewId, res.value.itemCount);
        if (ok) {
          copyStep.value = 'edit';
          section.value = 'copy';
          transferTab.value = 'runs';
          return;
        }
      }
      previewConfirmed.value = res.value.action === 'copy' && res.value.deleteCount === 0;
      transferTab.value = 'create';
      copyStep.value = 'review';
    } finally {
      previewLoading.value = false;
    }
  }

  async function deleteSavedTask(taskId: string): Promise<void> {
    if (!window.workbenchTasks) return;
    await window.workbenchTasks.deleteTask({ taskId });
    await refreshTasks();
  }

  async function saveDraftAsPreset(name: string): Promise<boolean> {
    if (!window.workbenchTasks) return false;
    const cleanName = name.trim();
    if (!cleanName) {
      draftErrors.value = ['请输入策略预设名称。'];
      return false;
    }
    const cleanInc = draft.value.options.includePatterns?.map(s => s.trim()).filter(Boolean);
    const cleanExc = draft.value.options.excludePatterns?.map(s => s.trim()).filter(Boolean);
    const res = await window.workbenchTasks.savePreset({
      name: cleanName,
      verification: draft.value.verification,
      options: {
        transfers: draft.value.options.transfers,
        bwlimitKbps: draft.value.options.bwlimitKbps,
        conflictPolicy: draft.value.options.conflictPolicy,
        ...(cleanInc?.length ? { includePatterns: cleanInc } : {}),
        ...(cleanExc?.length ? { excludePatterns: cleanExc } : {}),
      },
    });
    if (!res.success) {
      draftErrors.value = [`保存策略预设失败：${describeS3OpsError(res.error)}`];
      return false;
    }
    await refreshTasks();
    return true;
  }

  function applyPolicyPreset(preset: PolicyPreset): void {
    draft.value.verification = preset.verification;
    draft.value.options = {
      transfers: preset.options.transfers,
      bwlimitKbps: preset.options.bwlimitKbps,
      conflictPolicy: preset.options.conflictPolicy,
      ...(preset.options.includePatterns ? { includePatterns: [...preset.options.includePatterns] } : {}),
      ...(preset.options.excludePatterns ? { excludePatterns: [...preset.options.excludePatterns] } : {}),
    };
  }

  async function deletePolicyPreset(presetId: string): Promise<void> {
    if (!window.workbenchTasks) return;
    await window.workbenchTasks.deletePreset({ presetId });
    await refreshTasks();
  }

  function confirmAction(title: string, detail: string, run: () => Promise<void> | void): void {
    pendingConfirmation.value = { title, detail, run };
    confirmOpen.value = true;
  }

  return {
    section,
    transferTab,
    openTransferCenter,
    smartStartPipeline,
    importFromActiveBrowserPanes,
    deleteRunRecord,
    clearFinishedRunRecords,
    openRunDestination,
    copyStep,
    draft,
    draftErrors,
    activePreview,
    previewConfirmed,
    previewLoading,
    startLoading,
    quickPreflightOpen,
    quickPreflightConsent,
    quickTransferBusy,
    miniTransferDismissed,
    latestBarRunId,
    defaultDownloadDir,
    closeQuickPreflight,
    openFullEditorFromQuickPreflight,
    executeQuickTransferDraft,
    updateQuickPreflightConflictPolicy,
    confirmQuickPreflightStart,
    pickAndSaveDefaultDownloadDir,
    setDefaultDownloadDirPath,
    describeS3OpsError,
    credentials,
    runs,
    runsNextCursor,
    runsLoadingMore,
    tasks,
    presets,
    runDetails,
    selectedRunId,
    selectedRun,
    selectedRunDetail,
    activeRunCount,
    activeMountCount,
    mounts,
    mountEnvironment,
    bookmarks,
    visibleBookmarks,
    refreshBookmarks,
    isPaneBookmarked,
    togglePaneBookmark,
    removeBookmark,
    openBookmark,
    bookmarkTargetLabel,
    compareMode,
    compareFilter,
    dualPaneDiffSummary,
    selectDiffEntriesInSource,
    syncDiffEntriesToTarget,
    activePaneDrag,
    startTransferBetweenPanes,
    triggerCrossPaneDrop,
    connectionGroups,
    groupModal,
    refreshGroups,
    openGroupModal,
    submitGroupModal,
    setConnectionGroup,
    upsertConnectionGroup,
    deleteConnectionGroup,
    refreshMounts,
    openMountSettings,
    activeMountForConnection,
    openMountInExplorer,
    unmountFromSidebar,
    transfersOpen,
    settingsOpen,
    settingsConnectionId,
    settingsManagerTab,
    mountTargetPreset,
    pendingConfirmation,
    confirmOpen,
    legacyModalOpen,
    legacyCandidates,
    legacyImportError,
    legacyImporting,
    sessionLocalGrants,
    registerSessionGrant,
    createFolderModal,
    deleteModal,
    shareModal,
    objectDetailModal,
    renameModal,
    toast,
    showToast,
    dismissToast,
    refreshAll,
    refreshCredentials,
    refreshRuns,
    loadMoreRuns,
    exportRunDiagnostic,
    refreshTasks,
    refreshRunDetail,
    saveDraftAsTask,
    loadTaskIntoDraft,
    prepareSavedTaskPreview,
    deleteSavedTask,
    saveDraftAsPreset,
    applyPolicyPreset,
    deletePolicyPreset,
    startRunSubscription,
    stopRunSubscription,
    copyFromPane,
    triggerQuickUpload,
    triggerQuickDownload,
    removeCopySelectionItem,
    requestPreview,
    submitPreview,
    cancelRun,
    loadDraftFromRun,
    prepareResumeFromRun,
    endpointText,
    saveConnection,
    removeConnection,
    lockConnection,
    testSavedConnection,
    clearLegacyLockReview,
    restoreConnectionHistory,
    restoreConnectionTombstone,
    previewLegacyNameRepair,
    applyLegacyNameRepair,
    scanLegacyCandidates,
    importSelectedLegacy,
    openCreateFolderModal,
    submitCreateFolder,
    openS3DeleteModal,
    confirmS3Delete,
    openS3ShareModal,
    generateS3ShareUrl,
    openS3ObjectDetailModal,
    addObjectMetadataRow,
    removeObjectMetadataRow,
    submitS3ObjectMetadata,
    openS3RenameModal,
    submitS3Rename,
    openEntryPreview,
    confirmAction,
    invalidatePreview,
  };
});
