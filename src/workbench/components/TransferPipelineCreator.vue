<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  CornerLeftUp,
  Edit3,
  File,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Play,
  SlidersHorizontal,
  Upload,
  X,
} from '@lucide/vue';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';
import { formatBytesCompact, formatConflictPolicyHuman, formatVerificationHuman } from '../transfer-display';
import type { CopyDraftEndpoint, CopySelectionItemDraft, TransferConflictPolicy, TransferOperation } from '../types';
import BucketComboInput from './BucketComboInput.vue';

const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();

interface InlinePickerEntry {
  readonly name: string;
  readonly fullSubpath: string;
  readonly isDir: boolean;
  readonly size: number;
}

interface ExplorerState {
  loading: boolean;
  entries: InlinePickerEntry[];
  error: string;
  listDenied: boolean;
  seq: number;
}

const sourceExplorer = reactive<ExplorerState>({
  loading: false,
  entries: [],
  error: '',
  listDenied: false,
  seq: 0,
});

const destExplorer = reactive<ExplorerState>({
  loading: false,
  entries: [],
  error: '',
  listDenied: false,
  seq: 0,
});

const s3BrowseSessions = new Map<string, { revision: string; sessionId: string }>();

const editingSourcePath = ref(false);
const sourcePathDraft = ref('');
const manualSingleFileOpen = ref(false);

const editingDestPath = ref(false);
const destPathDraft = ref('');
const mkdirOpen = ref(false);
const mkdirName = ref('');
const mkdirBusy = ref(false);
const mkdirError = ref('');

const advancedOpen = ref(false);
const saveTemplateOpen = ref(false);
const templateName = ref('');
const presetName = ref('');

const FILTER_EXCLUDE_PRESETS = [
  { label: '排除 .DS_Store', patterns: ['.DS_Store'] },
  { label: '排除 *.tmp', patterns: ['*.tmp', '*.temp'] },
  { label: '排除 .git/**', patterns: ['.git/**'] },
  { label: '排除 node_modules/**', patterns: ['node_modules/**'] },
] as const;

const isLocalToLocal = computed(() =>
  app.draft.source.kind === 'local' && app.draft.destination.kind === 'local'
);

const previewExpired = computed(() =>
  Boolean(app.activePreview && Date.now() >= app.activePreview.expiresAt)
);

async function ensureS3Session(connectionId: string): Promise<string | null> {
  if (!window.workbenchBrowse?.open) return null;
  const conn = workspace.connections.find(c => c.id === connectionId);
  if (!conn || !conn.enabled) return null;
  const cached = s3BrowseSessions.get(connectionId);
  if (cached && cached.revision === conn.revision) return cached.sessionId;
  if (cached) {
    try { await window.workbenchBrowse.close(cached.sessionId); } catch {}
    s3BrowseSessions.delete(connectionId);
  }
  const sessionId = await window.workbenchBrowse.open(conn.id, conn.revision);
  s3BrowseSessions.set(connectionId, { revision: conn.revision, sessionId });
  return sessionId;
}

onUnmounted(() => {
  for (const item of s3BrowseSessions.values()) {
    try { void window.workbenchBrowse?.close(item.sessionId); } catch {}
  }
  s3BrowseSessions.clear();
});

function normalizeSlashSubpath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) return '';
  const segs = cleaned.split('/').filter(seg => seg.length > 0 && seg !== '.' && seg !== '..');
  return segs.length ? `${segs.join('/')}/` : '';
}

async function loadSideEntries(side: 'source' | 'destination'): Promise<void> {
  const ep = app.draft[side];
  const state = side === 'source' ? sourceExplorer : destExplorer;
  const token = ++state.seq;
  state.error = '';
  state.listDenied = false;

  if (ep.kind === 's3') {
    if (!ep.connectionId || !ep.bucket.trim() || !window.workbenchBrowse?.list) {
      state.entries = [];
      state.loading = false;
      return;
    }
    state.loading = true;
    try {
      const sessionId = await ensureS3Session(ep.connectionId);
      if (token !== state.seq) return;
      if (!sessionId) {
        state.entries = [];
        state.error = '所选存储连接当前不可用';
        return;
      }
      const prefix = normalizeSlashSubpath(ep.prefix);
      const page = await window.workbenchBrowse.list(
        sessionId,
        { bucket: ep.bucket.trim(), rawPath: prefix },
        null,
        200,
      );
      if (token !== state.seq) return;
      const mapped: InlinePickerEntry[] = page.entries.map(entry => ({
        name: entry.name.replace(/\/+$/, ''),
        fullSubpath: entry.type === 'directory'
          ? normalizeSlashSubpath(entry.objectName)
          : entry.objectName,
        isDir: entry.type === 'directory',
        size: entry.size ?? 0,
      }));
      mapped.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-CN') : a.isDir ? -1 : 1));
      state.entries = side === 'destination' ? mapped.filter(i => i.isDir) : mapped;
    } catch {
      if (token !== state.seq) return;
      state.entries = [];
      state.listDenied = true;
      state.error = '当前目录无列举权限，可点击上方路径栏直接输入子路径或指定单文件名';
    } finally {
      if (token === state.seq) state.loading = false;
    }
    return;
  }

  // Local side
  if (ep.localGrantId && !ep.localRootId) {
    state.entries = [];
    state.loading = false;
    return;
  }
  if (!ep.localRootId || !window.workbenchLocalRoots?.listEntries) {
    state.entries = [];
    state.loading = false;
    return;
  }
  state.loading = true;
  try {
    const rel = normalizeSlashSubpath(ep.localSubpath);
    const res = await window.workbenchLocalRoots.listEntries({
      rootId: ep.localRootId,
      relativePath: rel,
      cursor: null,
      pageSize: 200,
    });
    if (token !== state.seq) return;
    if (!res.success) {
      state.entries = [];
      state.error = '无法读取该本地子目录，请核对路径是否存在';
      return;
    }
    const mapped: InlinePickerEntry[] = res.value.entries.map(entry => ({
      name: entry.name.replace(/\/+$/, ''),
      fullSubpath: entry.type === 'directory'
        ? normalizeSlashSubpath(entry.relativePath)
        : entry.relativePath,
      isDir: entry.type === 'directory',
      size: entry.size ?? 0,
    }));
    mapped.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-CN') : a.isDir ? -1 : 1));
    state.entries = side === 'destination' ? mapped.filter(i => i.isDir) : mapped;
  } catch {
    if (token !== state.seq) return;
    state.entries = [];
    state.error = '读取本地目录列表失败';
  } finally {
    if (token === state.seq) state.loading = false;
  }
}

watch(
  () => [
    app.draft.source.kind,
    app.draft.source.connectionId,
    app.draft.source.bucket,
    app.draft.source.prefix,
    app.draft.source.localRootId,
    app.draft.source.localGrantId,
    app.draft.source.localSubpath,
  ],
  () => { void loadSideEntries('source'); },
  { immediate: true },
);

watch(
  () => [
    app.draft.destination.kind,
    app.draft.destination.connectionId,
    app.draft.destination.bucket,
    app.draft.destination.prefix,
    app.draft.destination.localRootId,
    app.draft.destination.localGrantId,
    app.draft.destination.localSubpath,
  ],
  () => { void loadSideEntries('destination'); },
  { immediate: true },
);

function endpointSelectValue(side: CopyDraftEndpoint): string {
  if (side.kind === 'local' && side.localGrantId) return `grant:${side.localGrantId}`;
  if (side.kind === 'local' && side.localRootId) return `local:${side.localRootId}`;
  if (side.kind === 's3' && side.connectionId) return `conn:${side.connectionId}`;
  return '';
}

function sessionGrantsForSide(side: 'source' | 'destination') {
  const expectedAccess = side === 'source' ? 'read' : 'write';
  return app.sessionLocalGrants.filter(grant => grant.access === expectedAccess);
}

async function selectEndpoint(side: 'source' | 'destination', value: string): Promise<void> {
  const target: CopyDraftEndpoint = app.draft[side];
  if (value === 'default-download' && side === 'destination') {
    if (!window.workbenchLocalRoots?.authorizeDefaultDownload) return;
    const auth = await window.workbenchLocalRoots.authorizeDefaultDownload();
    if (!auth.success) {
      app.showToast(app.describeS3OpsError(auth.error), 'error');
      return;
    }
    app.registerSessionGrant(auth.value);
    target.kind = 'local';
    target.connectionId = '';
    target.bucket = '';
    target.prefix = '';
    target.localRootId = '';
    target.localGrantId = auth.value.grantId;
    target.localSubpath = '';
    return;
  }
  if (value.startsWith('conn:')) {
    const connectionId = value.slice(5);
    const conn = workspace.connections.find(item => item.id === connectionId);
    target.kind = 's3';
    target.connectionId = connectionId;
    target.localRootId = '';
    target.localGrantId = '';
    target.localSubpath = '';
    target.bucket = conn?.scopePolicy.kind === 'allAuthorizedBuckets'
      ? (conn.defaultLocation?.container || '')
      : (conn?.scopePolicy.bucket || '');
    target.prefix = conn?.defaultLocation?.rawPath
      || (conn?.scopePolicy.kind === 'prefix' ? conn.scopePolicy.prefix : '');
  } else if (value.startsWith('local:')) {
    const rootId = value.slice(6);
    target.kind = 'local';
    target.connectionId = '';
    target.bucket = '';
    target.prefix = '';
    target.localRootId = rootId;
    target.localGrantId = '';
    target.localSubpath = '';
  } else if (value.startsWith('grant:')) {
    const grantId = value.slice(6);
    target.kind = 'local';
    target.connectionId = '';
    target.bucket = '';
    target.prefix = '';
    target.localRootId = '';
    target.localGrantId = grantId;
    target.localSubpath = '';
  } else {
    target.kind = 's3';
    target.connectionId = '';
    target.bucket = '';
    target.prefix = '';
    target.localRootId = '';
    target.localGrantId = '';
    target.localSubpath = '';
  }
  if (side === 'source') {
    app.draft.selection = { kind: 'directory' };
  }
}

async function pickLocalForSource(mode: 'files' | 'directory'): Promise<void> {
  if (!window.workbenchLocalRoots?.pickUpload) return;
  const res = await window.workbenchLocalRoots.pickUpload({ mode });
  if (!res.success) {
    app.showToast(app.describeS3OpsError(res.error), 'error');
    return;
  }
  if (!res.value) return;
  const grant = res.value;
  app.registerSessionGrant(grant);
  app.draft.source = {
    kind: 'local',
    connectionId: '',
    bucket: '',
    prefix: '',
    localRootId: '',
    localGrantId: grant.grantId,
    localSubpath: '',
  };
  if (app.draft.operation === 'sync') {
    app.draft.selection = { kind: 'directory' };
  } else if (grant.selection.kind === 'file') {
    app.draft.selection = { ...grant.selection };
  } else if (grant.selection.kind === 'items') {
    app.draft.selection = { kind: 'items', items: grant.selection.items.map(i => ({ ...i })) };
  } else {
    app.draft.selection = { kind: 'directory' };
  }
}

async function pickLocalForDestination(): Promise<void> {
  if (!window.workbenchLocalRoots?.pickDownloadDir) return;
  const res = await window.workbenchLocalRoots.pickDownloadDir();
  if (!res.success) {
    app.showToast(app.describeS3OpsError(res.error), 'error');
    return;
  }
  if (!res.value) return;
  app.registerSessionGrant(res.value);
  app.draft.destination = {
    kind: 'local',
    connectionId: '',
    bucket: '',
    prefix: '',
    localRootId: '',
    localGrantId: res.value.grantId,
    localSubpath: '',
  };
}

function currentSubpath(side: 'source' | 'destination'): string {
  const ep = app.draft[side];
  return ep.kind === 's3' ? ep.prefix : ep.localSubpath;
}

function setSideSubpath(side: 'source' | 'destination', nextRaw: string): void {
  const norm = normalizeSlashSubpath(nextRaw);
  const ep = app.draft[side];
  if (ep.kind === 's3') ep.prefix = norm;
  else ep.localSubpath = norm;
  if (side === 'source' && !manualSingleFileOpen.value) {
    app.draft.selection = { kind: 'directory' };
  }
}

function breadcrumbSegments(side: 'source' | 'destination'): { label: string; subpath: string }[] {
  const sub = normalizeSlashSubpath(currentSubpath(side));
  if (!sub) return [];
  const parts = sub.replace(/\/+$/, '').split('/').filter(Boolean);
  let acc = '';
  return parts.map(part => {
    acc += `${part}/`;
    return { label: part, subpath: acc };
  });
}

function goUpSide(side: 'source' | 'destination'): void {
  const segs = breadcrumbSegments(side);
  if (!segs.length) return;
  const parent = segs.length >= 2 ? segs[segs.length - 2].subpath : '';
  setSideSubpath(side, parent);
}

function beginEditPath(side: 'source' | 'destination'): void {
  if (side === 'source') {
    sourcePathDraft.value = currentSubpath('source');
    editingSourcePath.value = true;
  } else {
    destPathDraft.value = currentSubpath('destination');
    editingDestPath.value = true;
  }
}

function commitEditPath(side: 'source' | 'destination'): void {
  if (side === 'source') {
    setSideSubpath('source', sourcePathDraft.value);
    editingSourcePath.value = false;
  } else {
    setSideSubpath('destination', destPathDraft.value);
    editingDestPath.value = false;
  }
}

const selectedEntrySet = computed<Set<string>>(() => {
  const sel = app.draft.selection;
  if (sel.kind === 'file') {
    return sel.sourceName ? new Set([`file:${sel.sourceName}`]) : new Set();
  }
  if (sel.kind === 'items') {
    return new Set(sel.items.map(i => `${i.kind}:${i.name}`));
  }
  return new Set();
});

function isEntryChecked(entry: InlinePickerEntry): boolean {
  const key = `${entry.isDir ? 'directory' : 'file'}:${entry.name}`;
  return selectedEntrySet.value.has(key);
}

function toggleSourceEntrySelection(entry: InlinePickerEntry): void {
  if (app.draft.operation === 'sync') return;
  const kind: 'file' | 'directory' = entry.isDir ? 'directory' : 'file';
  const currentList: CopySelectionItemDraft[] = [];
  if (app.draft.selection.kind === 'file' && app.draft.selection.sourceName) {
    currentList.push({ name: app.draft.selection.sourceName, kind: 'file' });
  } else if (app.draft.selection.kind === 'items') {
    currentList.push(...app.draft.selection.items.map(i => ({ ...i })));
  }

  const idx = currentList.findIndex(i => i.name === entry.name && i.kind === kind);
  if (idx >= 0) currentList.splice(idx, 1);
  else if (currentList.length < 1000) currentList.push({ name: entry.name, kind });

  if (currentList.length === 0) {
    app.draft.selection = { kind: 'directory' };
  } else if (currentList.length === 1 && currentList[0].kind === 'file') {
    app.draft.selection = {
      kind: 'file',
      sourceName: currentList[0].name,
      destinationName: currentList[0].name,
    };
  } else {
    app.draft.selection = { kind: 'items', items: currentList };
  }
}

function toggleManualSingleFile(): void {
  manualSingleFileOpen.value = !manualSingleFileOpen.value;
  if (manualSingleFileOpen.value) {
    if (app.draft.selection.kind !== 'file') {
      app.draft.selection = { kind: 'file', sourceName: '', destinationName: '' };
    }
  } else if (app.draft.selection.kind === 'file' && !app.draft.selection.sourceName.trim()) {
    app.draft.selection = { kind: 'directory' };
  }
}

function setSingleFileSourceName(val: string): void {
  const prevDest = app.draft.selection.kind === 'file' ? app.draft.selection.destinationName : '';
  const prevSrc = app.draft.selection.kind === 'file' ? app.draft.selection.sourceName : '';
  const syncDest = !prevDest || prevDest === prevSrc ? val : prevDest;
  app.draft.selection = { kind: 'file', sourceName: val, destinationName: syncDest };
}

function setSingleFileDestName(val: string): void {
  if (app.draft.selection.kind !== 'file') return;
  app.draft.selection = {
    kind: 'file',
    sourceName: app.draft.selection.sourceName,
    destinationName: val,
  };
}

function setOperation(op: TransferOperation): void {
  app.draft.operation = op;
  if (op === 'sync' && app.draft.selection.kind !== 'directory') {
    app.draft.selection = { kind: 'directory' };
    manualSingleFileOpen.value = false;
  }
}

function setConflictPolicy(policy: TransferConflictPolicy): void {
  app.draft.options.conflictPolicy = policy;
}

const canInlineMkdir = computed(() => {
  const dst = app.draft.destination;
  if (dst.kind !== 's3' || !dst.connectionId || !dst.bucket.trim()) return false;
  const conn = workspace.connections.find(c => c.id === dst.connectionId);
  return Boolean(conn && conn.enabled && !conn.dataReadOnly);
});

async function submitInlineMkdir(): Promise<void> {
  const folder = mkdirName.value.trim();
  if (!folder || folder === '.' || folder === '..' || folder.includes('/') || folder.includes('\\')) {
    mkdirError.value = '请输入有效的文件夹名称（不含 / 或 \\）';
    return;
  }
  const dst = app.draft.destination;
  const conn = workspace.connections.find(c => c.id === dst.connectionId);
  if (!conn || !window.workbenchS3Ops?.createDirectory) return;
  mkdirBusy.value = true;
  mkdirError.value = '';
  try {
    const parentPrefix = normalizeSlashSubpath(dst.prefix);
    const res = await window.workbenchS3Ops.createDirectory({
      connectionId: conn.id,
      expectedRevision: conn.revision,
      bucket: dst.bucket.trim(),
      parentPrefix,
      folderName: folder,
    });
    if (!res.success) {
      mkdirError.value = app.describeS3OpsError(res.error);
      return;
    }
    dst.prefix = `${parentPrefix}${folder}/`;
    mkdirName.value = '';
    mkdirOpen.value = false;
    await loadSideEntries('destination');
    app.showToast(`已创建目标文件夹「${folder}」并自动进入。`, 'success');
  } finally {
    mkdirBusy.value = false;
  }
}

const sourceSelectionSummary = computed(() => {
  const sel = app.draft.selection;
  if (sel.kind === 'file') {
    return sel.sourceName.trim() ? `单文件：${sel.sourceName.trim()}` : '请输入要传输的文件名';
  }
  if (sel.kind === 'items') {
    const first = sel.items[0]?.name || '';
    return sel.items.length > 1 ? `已勾选 ${first} 等 ${sel.items.length} 项` : `已勾选：${first}`;
  }
  const sub = currentSubpath('source');
  return sub ? `当前目录全部内容（${sub}）` : '当前根目录全部内容';
});

const destinationLandingSummary = computed(() => {
  const base = app.endpointText(app.draft.destination);
  if (app.draft.selection.kind === 'file' && app.draft.selection.destinationName.trim()) {
    return `${base.replace(/\/+$/, '')} / ${app.draft.selection.destinationName.trim()}`;
  }
  return base;
});

const operationCaption = computed(() => {
  if (app.draft.operation === 'move') return '传输校验完成后自动清理源端文件';
  if (app.draft.operation === 'sync') return '保持目标目录与源目录完全一致（清理目标多余文件）';
  return '安全保留目标目录中已有的其他文件';
});

const excludePatternsText = computed({
  get: () => (app.draft.options.excludePatterns || []).join(', '),
  set: (raw: string) => {
    const parsed = raw.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
    app.draft.options.excludePatterns = parsed.length ? parsed : undefined;
  },
});

const includePatternsText = computed({
  get: () => (app.draft.options.includePatterns || []).join(', '),
  set: (raw: string) => {
    const parsed = raw.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
    app.draft.options.includePatterns = parsed.length ? parsed : undefined;
  },
});

function hasExcludePreset(patterns: readonly string[]): boolean {
  const cur = new Set(app.draft.options.excludePatterns || []);
  return patterns.every(p => cur.has(p));
}

function toggleExcludePreset(patterns: readonly string[]): void {
  const cur = new Set(app.draft.options.excludePatterns || []);
  if (patterns.every(p => cur.has(p))) {
    for (const p of patterns) cur.delete(p);
  } else {
    for (const p of patterns) cur.add(p);
  }
  const next = [...cur];
  app.draft.options.excludePatterns = next.length ? next : undefined;
}

function onBwlimitChange(raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed) {
    app.draft.options.bwlimitKbps = null;
    return;
  }
  const parsed = Number(trimmed);
  app.draft.options.bwlimitKbps = Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

async function saveAsTemplate(): Promise<void> {
  const ok = await app.saveDraftAsTask(templateName.value);
  if (ok) {
    templateName.value = '';
    saveTemplateOpen.value = false;
  }
}

async function savePreset(): Promise<void> {
  const ok = await app.saveDraftAsPreset(presetName.value);
  if (ok) presetName.value = '';
}

function draftBucketProbeRequest(connectionId: string) {
  if (!connectionId) return null;
  const conn = workspace.connections.find(c => c.id === connectionId);
  return conn ? { connectionId: conn.id, expectedRevision: conn.revision } : null;
}

function draftBucketProbeKey(side: 'source' | 'destination', connectionId: string): string {
  if (!connectionId) return '';
  const conn = workspace.connections.find(c => c.id === connectionId);
  return conn ? `pipeline:${side}:${conn.id}:${conn.revision}` : '';
}

function changeActionText(action?: string): string {
  if (action === 'delete') return '同步清理';
  if (action === 'update') return '覆盖更新';
  if (action === 'skip') return '跳过同名';
  return '新增写入';
}

const reviewAddCount = computed(() => {
  const p = app.activePreview;
  if (!p) return 0;
  return Math.max(0, p.itemCount - p.overwriteCount - p.skipCount);
});
</script>

<template>
  <div class="bv-pipeline-wrap" data-testid="transfer-pipeline-creator">
    <!-- STEP 1: 3-Column Visual Pipeline Builder -->
    <template v-if="app.copyStep === 'edit'">
      <div class="bv-pipeline-top">
        <div>
          <h2 class="bv-pipeline-heading">可视化传输管道</h2>
          <p class="bv-pipeline-sub">挑选源端内容与目标接收目录；无覆盖冲突的新增复制可一键直接启动</p>
        </div>
        <button
          type="button"
          class="bv-button"
          data-testid="import-from-browser-btn"
          @click="app.importFromActiveBrowserPanes()"
        >
          <ArrowDownToLine :size="13" />从当前文件浏览页一键带入
        </button>
      </div>

      <div class="bv-pipeline-board">
        <!-- LEFT CARD: Source (What to transfer) -->
        <section class="bv-ep-card" data-testid="pipeline-source-card" aria-label="源端传什么">
          <header class="bv-ep-head">
            <span class="bv-ep-tag">源端 · 传什么</span>
            <div class="bv-ep-quick-btns">
              <button
                type="button"
                class="bv-text-button"
                title="从本机挑选一个或多个文件作为源"
                @click="void pickLocalForSource('files')"
              >
                <Upload :size="11" style="vertical-align: middle; margin-right: 3px;" />选本地文件
              </button>
              <span class="bv-muted">·</span>
              <button
                type="button"
                class="bv-text-button"
                title="从本机挑选整个文件夹作为源"
                @click="void pickLocalForSource('directory')"
              >
                选文件夹
              </button>
            </div>
          </header>

          <div class="wb-form bv-ep-fields">
            <label>
              选择来源存储或本地目录
              <select
                :value="endpointSelectValue(app.draft.source)"
                aria-label="源存储入口"
                @change="void selectEndpoint('source', ($event.target as HTMLSelectElement).value)"
              >
                <option value="">请选择来源存储或目录</option>
                <optgroup v-if="workspace.enabledConnections.length" label="对象存储连接">
                  <option v-for="conn in workspace.enabledConnections" :key="conn.id" :value="'conn:' + conn.id">
                    {{ conn.displayName }}
                  </option>
                </optgroup>
                <optgroup v-if="workspace.localRoots.length" label="已授权本地目录">
                  <option v-for="root in workspace.localRoots" :key="root.id" :value="'local:' + root.id">
                    本地 · {{ root.label }} ({{ root.path }})
                  </option>
                </optgroup>
                <optgroup v-if="sessionGrantsForSide('source').length" label="已选本地文件 / 文件夹">
                  <option v-for="grant in sessionGrantsForSide('source')" :key="grant.grantId" :value="'grant:' + grant.grantId">
                    本机选择 · {{ grant.label }}
                  </option>
                </optgroup>
              </select>
            </label>

            <div v-if="app.draft.source.kind === 's3' && app.draft.source.connectionId" class="wb-field-group">
              <span>存储桶 (Bucket)</span>
              <BucketComboInput
                v-model="app.draft.source.bucket"
                input-label="源 Bucket"
                placeholder="选择或输入存储桶名称"
                :probe-request="draftBucketProbeRequest(app.draft.source.connectionId)"
                :probe-cache-key="draftBucketProbeKey('source', app.draft.source.connectionId)"
                :fallback-buckets="workspace.knownBuckets[app.draft.source.connectionId] || []"
              />
            </div>
          </div>

          <!-- Inline Folder & File Explorer -->
          <div class="bv-ep-browser" data-testid="source-inline-picker">
            <div class="bv-ep-crumb-bar">
              <template v-if="editingSourcePath">
                <input
                  v-model="sourcePathDraft"
                  class="bv-ep-path-input"
                  :aria-label="app.draft.source.kind === 's3' ? '源前缀' : '源本地子路径'"
                  placeholder="直接输入或粘贴子目录路径（例如 20261221/），回车跳转"
                  @keydown.enter.prevent="commitEditPath('source')"
                  @keydown.esc.prevent="editingSourcePath = false"
                />
                <button type="button" class="bv-button primary bv-xs-btn" @click="commitEditPath('source')">确定</button>
                <button type="button" class="bv-button bv-xs-btn" @click="editingSourcePath = false">取消</button>
              </template>
              <template v-else>
                <div
                  class="bv-ep-crumbs bv-truncate"
                  data-testid="source-breadcrumb-trigger"
                  title="点击可直接手动输入子目录路径"
                  @click="beginEditPath('source')"
                >
                  <button
                    type="button"
                    class="bv-crumb-link"
                    @click.stop="setSideSubpath('source', '')"
                  >
                    根目录
                  </button>
                  <template v-for="seg in breadcrumbSegments('source')" :key="seg.subpath">
                    <span class="bv-crumb-sep">/</span>
                    <button
                      type="button"
                      class="bv-crumb-link"
                      @click.stop="setSideSubpath('source', seg.subpath)"
                    >
                      {{ seg.label }}
                    </button>
                  </template>
                </div>
                <div class="bv-ep-crumb-tools">
                  <button
                    v-if="breadcrumbSegments('source').length"
                    type="button"
                    class="bv-text-button"
                    title="返回上级目录"
                    @click="goUpSide('source')"
                  >
                    <CornerLeftUp :size="11" />上级
                  </button>
                  <button
                    type="button"
                    class="bv-text-button"
                    data-testid="source-manual-path-btn"
                    title="手动输入或粘贴子目录路径（无根目录列举权限时可直接填写）"
                    @click="beginEditPath('source')"
                  >
                    <Edit3 :size="11" />输入路径
                  </button>
                  <button
                    v-if="app.draft.operation !== 'sync'"
                    type="button"
                    class="bv-text-button"
                    data-testid="source-manual-file-btn"
                    @click="toggleManualSingleFile"
                  >
                    {{ manualSingleFileOpen || app.draft.selection.kind === 'file' ? '收起单文件' : '指定单文件' }}
                  </button>
                </div>
              </template>
            </div>

            <div
              v-if="manualSingleFileOpen || (app.draft.selection.kind === 'file' && sourceExplorer.listDenied)"
              class="bv-ep-single-file-bar wb-form"
            >
              <label>
                指定单个文件名
                <input
                  :value="app.draft.selection.kind === 'file' ? app.draft.selection.sourceName : ''"
                  aria-label="源文件名"
                  placeholder="输入当前目录下的准确文件名，例如 report.mp4"
                  @input="setSingleFileSourceName(($event.target as HTMLInputElement).value)"
                />
              </label>
              <label>
                落地文件名（可选重命名）
                <input
                  :value="app.draft.selection.kind === 'file' ? app.draft.selection.destinationName : ''"
                  aria-label="目标文件名"
                  placeholder="默认保持原文件名"
                  @input="setSingleFileDestName(($event.target as HTMLInputElement).value)"
                />
              </label>
            </div>

            <div class="bv-ep-list">
              <div
                v-if="app.draft.source.kind === 'local' && app.draft.source.localGrantId && !app.draft.source.localRootId"
                class="bv-ep-list-hint"
              >
                <HardDrive :size="16" />
                <span>已通过系统选择器选定本机文件或目录，可直接发起传输。</span>
              </div>
              <div v-else-if="sourceExplorer.loading" class="bv-ep-list-hint">
                <Loader2 :size="15" class="spinning" />
                <span>正在读取目录列表…</span>
              </div>
              <div v-else-if="sourceExplorer.error" class="bv-ep-list-hint warn">
                <span>{{ sourceExplorer.error }}</span>
              </div>
              <div
                v-else-if="(app.draft.source.kind === 's3' && (!app.draft.source.connectionId || !app.draft.source.bucket)) || (app.draft.source.kind === 'local' && !app.draft.source.localRootId)"
                class="bv-ep-list-hint"
              >
                <span>请先在上方选择来源存储与存储桶</span>
              </div>
              <template v-else>
                <div
                  class="bv-ep-row whole-dir"
                  :class="{ picked: app.draft.selection.kind === 'directory' }"
                  @click="app.draft.selection = { kind: 'directory' }"
                >
                  <span class="bv-ep-row-left">
                    <FolderOpen :size="14" class="bv-ep-folder-ico" />
                    <span>传输当前整个目录（含子文件夹）</span>
                  </span>
                  <span v-if="app.draft.selection.kind === 'directory'" class="bv-ep-picked-tag">当前范围</span>
                </div>

                <p v-if="!sourceExplorer.entries.length" class="bv-ep-list-empty">当前目录为空</p>

                <div
                  v-for="entry in sourceExplorer.entries"
                  :key="(entry.isDir ? 'd:' : 'f:') + entry.name"
                  class="bv-ep-row"
                  data-testid="source-picker-row"
                  :class="{ picked: isEntryChecked(entry) }"
                >
                  <span class="bv-ep-row-left">
                    <input
                      v-if="app.draft.operation !== 'sync'"
                      type="checkbox"
                      :checked="isEntryChecked(entry)"
                      :aria-label="'勾选 ' + entry.name"
                      @click.stop
                      @change="toggleSourceEntrySelection(entry)"
                    />
                    <Folder v-if="entry.isDir" :size="14" class="bv-ep-folder-ico" />
                    <File v-else :size="14" class="bv-muted" />
                    <button
                      type="button"
                      class="bv-ep-entry-btn bv-truncate"
                      :title="entry.isDir ? `点击进入子目录 ${entry.name}` : `点击选择文件 ${entry.name}`"
                      @click="entry.isDir ? setSideSubpath('source', entry.fullSubpath) : toggleSourceEntrySelection(entry)"
                    >
                      {{ entry.name }}{{ entry.isDir ? '/' : '' }}
                    </button>
                  </span>
                  <span class="bv-numeric bv-ep-row-size">
                    {{ entry.isDir ? '进入 ›' : formatBytesCompact(entry.size) }}
                  </span>
                </div>
              </template>
            </div>
          </div>

          <footer class="bv-ep-foot">
            <span class="bv-truncate" :title="sourceSelectionSummary">
              已选范围：<strong>{{ sourceSelectionSummary }}</strong>
            </span>
            <button
              v-if="app.draft.selection.kind !== 'directory'"
              type="button"
              class="bv-text-button"
              @click="app.draft.selection = { kind: 'directory' }; manualSingleFileOpen = false"
            >
              改为整目录
            </button>
          </footer>
        </section>

        <!-- CENTER HUB: Visual Flow Direction & Mode -->
        <div class="bv-pipeline-hub" data-testid="pipeline-flow-hub">
          <div class="bv-pipeline-spine" :class="{ destructive: app.draft.operation !== 'copy' }" aria-hidden="true" />
          <div class="bv-mode-stack" role="radiogroup" aria-label="传输方式">
            <button
              type="button"
              role="radio"
              class="bv-mode-btn"
              data-testid="mode-copy"
              :class="{ active: app.draft.operation === 'copy' }"
              :aria-checked="app.draft.operation === 'copy'"
              @click="setOperation('copy')"
            >
              <span>复制文件</span>
              <span>→</span>
            </button>
            <button
              type="button"
              role="radio"
              class="bv-mode-btn destructive"
              data-testid="mode-move"
              :class="{ active: app.draft.operation === 'move' }"
              :aria-checked="app.draft.operation === 'move'"
              @click="setOperation('move')"
            >
              <span>移动并清理</span>
              <span>⇥</span>
            </button>
            <button
              type="button"
              role="radio"
              class="bv-mode-btn destructive"
              data-testid="mode-sync"
              :class="{ active: app.draft.operation === 'sync' }"
              :aria-checked="app.draft.operation === 'sync'"
              @click="setOperation('sync')"
            >
              <span>镜像同步</span>
              <span>⇄</span>
            </button>
          </div>
          <p class="bv-mode-caption" :class="{ warn: app.draft.operation !== 'copy' }">
            {{ operationCaption }}
          </p>
        </div>

        <!-- RIGHT CARD: Destination (Where to land) -->
        <section class="bv-ep-card" data-testid="pipeline-dest-card" aria-label="目标端传到哪">
          <header class="bv-ep-head">
            <span class="bv-ep-tag">目标端 · 传到哪</span>
            <div class="bv-ep-quick-btns">
              <button
                type="button"
                class="bv-text-button"
                title="从系统文件管理器选择接收目录"
                @click="void pickLocalForDestination()"
              >
                <FolderOpen :size="11" style="vertical-align: middle; margin-right: 3px;" />选本地保存目录
              </button>
            </div>
          </header>

          <div class="wb-form bv-ep-fields">
            <label>
              选择目标存储或本地接收目录
              <select
                :value="endpointSelectValue(app.draft.destination)"
                aria-label="目标存储入口"
                @change="void selectEndpoint('destination', ($event.target as HTMLSelectElement).value)"
              >
                <option value="">请选择目标存储或目录</option>
                <option v-if="app.defaultDownloadDir" value="default-download">
                  本机默认下载目录 ({{ app.defaultDownloadDir }})
                </option>
                <optgroup v-if="workspace.enabledConnections.length" label="对象存储连接">
                  <option
                    v-for="conn in workspace.enabledConnections"
                    :key="conn.id"
                    :value="'conn:' + conn.id"
                    :disabled="conn.dataReadOnly"
                  >
                    {{ conn.displayName }}{{ conn.dataReadOnly ? '（只读保护）' : '' }}
                  </option>
                </optgroup>
                <optgroup v-if="workspace.localRoots.length" label="已授权本地目录">
                  <option
                    v-for="root in workspace.localRoots"
                    :key="root.id"
                    :value="'local:' + root.id"
                    :disabled="!root.writable"
                  >
                    本地 · {{ root.label }} ({{ root.path }}){{ !root.writable ? '（不可写）' : '' }}
                  </option>
                </optgroup>
                <optgroup v-if="sessionGrantsForSide('destination').length" label="已选本地保存目录">
                  <option v-for="grant in sessionGrantsForSide('destination')" :key="grant.grantId" :value="'grant:' + grant.grantId">
                    本机目录 · {{ grant.label }} ({{ grant.basePath }})
                  </option>
                </optgroup>
              </select>
            </label>

            <div v-if="app.draft.destination.kind === 's3' && app.draft.destination.connectionId" class="wb-field-group">
              <span>目标存储桶 (Bucket)</span>
              <BucketComboInput
                v-model="app.draft.destination.bucket"
                input-label="目标 Bucket"
                placeholder="选择或输入目标存储桶"
                :probe-request="draftBucketProbeRequest(app.draft.destination.connectionId)"
                :probe-cache-key="draftBucketProbeKey('destination', app.draft.destination.connectionId)"
                :fallback-buckets="workspace.knownBuckets[app.draft.destination.connectionId] || []"
              />
            </div>
          </div>

          <!-- Inline Target Folder Picker -->
          <div class="bv-ep-browser" data-testid="dest-inline-picker">
            <div class="bv-ep-crumb-bar">
              <template v-if="editingDestPath">
                <input
                  v-model="destPathDraft"
                  class="bv-ep-path-input"
                  :aria-label="app.draft.destination.kind === 's3' ? '目标前缀' : '目标本地子路径'"
                  placeholder="输入目标子目录路径（例如 archive/2026/），回车确定"
                  @keydown.enter.prevent="commitEditPath('destination')"
                  @keydown.esc.prevent="editingDestPath = false"
                />
                <button type="button" class="bv-button primary bv-xs-btn" @click="commitEditPath('destination')">确定</button>
                <button type="button" class="bv-button bv-xs-btn" @click="editingDestPath = false">取消</button>
              </template>
              <template v-else>
                <div
                  class="bv-ep-crumbs bv-truncate"
                  data-testid="dest-breadcrumb-trigger"
                  title="点击可直接手动输入目标子目录路径"
                  @click="beginEditPath('destination')"
                >
                  <button
                    type="button"
                    class="bv-crumb-link"
                    @click.stop="setSideSubpath('destination', '')"
                  >
                    根目录
                  </button>
                  <template v-for="seg in breadcrumbSegments('destination')" :key="seg.subpath">
                    <span class="bv-crumb-sep">/</span>
                    <button
                      type="button"
                      class="bv-crumb-link"
                      @click.stop="setSideSubpath('destination', seg.subpath)"
                    >
                      {{ seg.label }}
                    </button>
                  </template>
                </div>
                <div class="bv-ep-crumb-tools">
                  <button
                    v-if="breadcrumbSegments('destination').length"
                    type="button"
                    class="bv-text-button"
                    title="返回上级目录"
                    @click="goUpSide('destination')"
                  >
                    <CornerLeftUp :size="11" />上级
                  </button>
                  <button
                    type="button"
                    class="bv-text-button"
                    data-testid="dest-manual-path-btn"
                    title="手动输入目标子目录路径（不存在的前缀将在写入时自动创建）"
                    @click="beginEditPath('destination')"
                  >
                    <Edit3 :size="11" />输入路径
                  </button>
                  <button
                    v-if="canInlineMkdir"
                    type="button"
                    class="bv-text-button"
                    data-testid="dest-inline-mkdir-toggle"
                    @click="mkdirOpen = !mkdirOpen; mkdirError = ''"
                  >
                    <FolderPlus :size="11" />新建文件夹
                  </button>
                </div>
              </template>
            </div>

            <div v-if="mkdirOpen && canInlineMkdir" class="bv-ep-mkdir-bar">
              <input
                v-model="mkdirName"
                aria-label="目标新建文件夹名称"
                placeholder="输入新文件夹名称"
                @keydown.enter.prevent="void submitInlineMkdir()"
              />
              <button
                type="button"
                class="bv-button primary bv-xs-btn"
                :disabled="mkdirBusy"
                @click="void submitInlineMkdir()"
              >
                {{ mkdirBusy ? '创建中…' : '创建并进入' }}
              </button>
              <button type="button" class="bv-button bv-xs-btn" @click="mkdirOpen = false">取消</button>
              <p v-if="mkdirError" class="bv-ep-mkdir-err">{{ mkdirError }}</p>
            </div>

            <div class="bv-ep-list">
              <div
                v-if="app.draft.destination.kind === 'local' && app.draft.destination.localGrantId && !app.draft.destination.localRootId"
                class="bv-ep-list-hint"
              >
                <HardDrive :size="16" />
                <span>已选定本机保存文件夹，也可点击「输入路径」追加新建子目录。</span>
              </div>
              <div v-else-if="destExplorer.loading" class="bv-ep-list-hint">
                <Loader2 :size="15" class="spinning" />
                <span>正在读取目标子目录…</span>
              </div>
              <div v-else-if="destExplorer.error" class="bv-ep-list-hint warn">
                <span>{{ destExplorer.error }}</span>
              </div>
              <div
                v-else-if="(app.draft.destination.kind === 's3' && (!app.draft.destination.connectionId || !app.draft.destination.bucket)) || (app.draft.destination.kind === 'local' && !app.draft.destination.localRootId)"
                class="bv-ep-list-hint"
              >
                <span>请先在上方选择目标存储与接收位置</span>
              </div>
              <template v-else>
                <div class="bv-ep-row whole-dir picked">
                  <span class="bv-ep-row-left">
                    <FolderOpen :size="14" class="bv-ep-folder-ico" />
                    <span>投放到当前所在目录（{{ currentSubpath('destination') || '根目录' }}）</span>
                  </span>
                  <span class="bv-ep-picked-tag">接收位置</span>
                </div>

                <p v-if="!destExplorer.entries.length" class="bv-ep-list-empty">当前目录下暂无子文件夹</p>

                <div
                  v-for="entry in destExplorer.entries"
                  :key="'dst-d:' + entry.name"
                  class="bv-ep-row"
                  data-testid="dest-picker-row"
                  @click="setSideSubpath('destination', entry.fullSubpath)"
                >
                  <span class="bv-ep-row-left">
                    <Folder :size="14" class="bv-ep-folder-ico" />
                    <span class="bv-truncate">{{ entry.name }}/</span>
                  </span>
                  <span class="bv-ep-row-size">进入子目录 ›</span>
                </div>
              </template>
            </div>
          </div>

          <footer class="bv-ep-foot">
            <span class="bv-truncate" :title="destinationLandingSummary">
              落地位置：<strong>{{ destinationLandingSummary }}</strong>
            </span>
          </footer>
        </section>
      </div>

      <!-- Single-Line Progressive Policy Bar -->
      <div class="bv-policy-strip" data-testid="pipeline-policy-bar">
        <div class="bv-policy-left">
          <span class="bv-policy-label">遇到同名文件</span>
          <div class="bv-policy-pills" role="radiogroup" aria-label="同名冲突策略">
            <button
              type="button"
              role="radio"
              class="bv-policy-pill"
              :class="{ active: app.draft.options.conflictPolicy === 'skipExisting' }"
              :aria-checked="app.draft.options.conflictPolicy === 'skipExisting'"
              @click="setConflictPolicy('skipExisting')"
            >
              跳过已存在
            </button>
            <button
              type="button"
              role="radio"
              class="bv-policy-pill"
              :class="{ active: app.draft.options.conflictPolicy === 'updateNewer' }"
              :aria-checked="app.draft.options.conflictPolicy === 'updateNewer'"
              @click="setConflictPolicy('updateNewer')"
            >
              仅更新较新文件
            </button>
            <button
              type="button"
              role="radio"
              class="bv-policy-pill"
              :class="{ active: app.draft.options.conflictPolicy === 'overwrite' }"
              :aria-checked="app.draft.options.conflictPolicy === 'overwrite'"
              @click="setConflictPolicy('overwrite')"
            >
              覆盖同名文件
            </button>
          </div>
        </div>

        <div class="bv-policy-right">
          <button
            type="button"
            class="bv-button"
            data-testid="toggle-advanced-policy"
            :aria-expanded="advancedOpen"
            @click="advancedOpen = !advancedOpen"
          >
            <SlidersHorizontal :size="13" />
            <span>
              高级参数（{{ app.draft.options.transfers }} 并发 ·
              {{ app.draft.options.bwlimitKbps ? `${app.draft.options.bwlimitKbps} KB/s` : '不限速' }}）
            </span>
            <component :is="advancedOpen ? ChevronUp : ChevronDown" :size="13" />
          </button>
          <button
            type="button"
            class="bv-button"
            data-testid="toggle-save-template"
            :aria-expanded="saveTemplateOpen"
            @click="saveTemplateOpen = !saveTemplateOpen"
          >
            <Bookmark :size="13" />存为常用模板
          </button>
        </div>
      </div>

      <!-- Inline Save-as-Template Popover Strip -->
      <div v-if="saveTemplateOpen" class="bv-template-save-strip wb-form" data-testid="save-template-panel">
        <input
          v-model="templateName"
          aria-label="任务定义名称"
          placeholder="输入常用模板名称，例如：每日媒资成片归档"
          @keydown.enter.prevent="void saveAsTemplate()"
        />
        <button type="button" class="bv-button primary" @click="void saveAsTemplate()">
          <Check :size="13" />保存模板
        </button>
        <button type="button" class="bv-button" @click="saveTemplateOpen = false">取消</button>
      </div>

      <!-- Collapsible Advanced Parameters Drawer (Collapsed by default) -->
      <div v-if="advancedOpen" class="bv-advanced-drawer wb-form" data-testid="advanced-policy-panel">
        <div class="wb-grid three">
          <label>
            并发传输数（1 - 16）
            <input
              v-model.number="app.draft.options.transfers"
              type="number"
              min="1"
              max="16"
              step="1"
              aria-label="并发传输数"
            />
          </label>
          <label>
            带宽上限（KB/s，留空不限速）
            <input
              :value="app.draft.options.bwlimitKbps ?? ''"
              type="number"
              min="64"
              max="1048576"
              step="1"
              placeholder="64 - 1048576 或留空"
              aria-label="带宽上限"
              @input="onBwlimitChange(($event.target as HTMLInputElement).value)"
            />
          </label>
          <label>
            文件核对方式
            <select v-model="app.draft.verification" aria-label="传输校验策略">
              <option value="default">按文件大小与修改时间核对</option>
              <option value="checksum">校验和比对</option>
              <option value="readback">传输后读回校验</option>
            </select>
          </label>
        </div>

        <div v-if="app.draft.selection.kind !== 'file'" class="bv-adv-filters">
          <div class="bv-adv-preset-row">
            <span class="bv-muted" style="font-size: 11px;">一键排除常见临时文件：</span>
            <button
              v-for="presetItem in FILTER_EXCLUDE_PRESETS"
              :key="presetItem.label"
              type="button"
              class="bv-button bv-xs-btn"
              :class="{ soft: hasExcludePreset(presetItem.patterns) }"
              :aria-pressed="hasExcludePreset(presetItem.patterns)"
              @click="toggleExcludePreset(presetItem.patterns)"
            >
              {{ presetItem.label }}
            </button>
          </div>
          <div class="wb-grid two">
            <label>
              排除文件通配符（逗号分隔，可选）
              <input
                v-model="excludePatternsText"
                aria-label="排除过滤规则"
                placeholder="例如 .DS_Store, *.tmp, .git/**"
              />
            </label>
            <label>
              仅包含文件通配符（逗号分隔，可选）
              <input
                v-model="includePatternsText"
                aria-label="包含过滤规则"
                placeholder="留空包含全部；例如 *.mp4, *.json"
              />
            </label>
          </div>
        </div>

        <div class="bv-adv-presets-save">
          <input
            v-model="presetName"
            aria-label="策略预设名称"
            placeholder="将当前并发与校验参数保存为策略预设"
            style="max-width: 240px;"
          />
          <button type="button" class="bv-button" @click="void savePreset()">
            <Bookmark :size="12" />保存策略预设
          </button>
          <span
            v-for="preset in app.presets"
            :key="preset.presetId"
            class="wb-status"
            style="display: inline-flex; align-items: center; gap: 4px;"
          >
            <button type="button" class="bv-text-button" @click="app.applyPolicyPreset(preset)">
              {{ preset.name }}（{{ preset.options.transfers }} 并发）
            </button>
            <button
              type="button"
              class="bv-icon-button"
              :aria-label="'删除策略预设 ' + preset.name"
              @click="void app.deletePolicyPreset(preset.presetId)"
            >
              <X :size="11" />
            </button>
          </span>
        </div>
      </div>

      <div v-if="isLocalToLocal" class="wb-warning" data-error-code="UNSUPPORTED_OPERATION" role="alert">
        暂不支持两个本地文件夹之间直接复制，请至少将源端或目标端其中一侧设为对象存储连接。
      </div>
      <div v-if="app.draftErrors.length" class="wb-warning" role="alert">
        <p v-for="err in app.draftErrors" :key="err">{{ err }}</p>
      </div>

      <footer class="bv-pipeline-footer">
        <span class="bv-muted">
          安全新增文件点击「立即开始传输」将直接启动并进入运行台账；存在同名覆盖或清理操作时将自动先展示差异清单。
        </span>
        <div class="bv-pipeline-cta-group">
          <button
            type="button"
            class="bv-button"
            data-testid="pipeline-preview-btn"
            :disabled="app.previewLoading || app.startLoading || isLocalToLocal"
            @click="void app.requestPreview()"
          >
            {{ app.previewLoading ? '正在扫描差异…' : '预演并检查差异' }}
          </button>
          <button
            type="button"
            class="bv-button primary"
            data-testid="pipeline-smart-start-btn"
            :disabled="app.previewLoading || app.startLoading || isLocalToLocal"
            @click="void app.smartStartPipeline()"
          >
            <Play :size="13" />
            {{ app.previewLoading || app.startLoading ? '正在准备传输…' : '立即开始传输' }}
          </button>
        </div>
      </footer>
    </template>

    <!-- STEP 2: Diff Confirmation Review Stage -->
    <div v-else class="bv-pipeline-review" data-testid="pipeline-diff-review">
      <header class="bv-pipeline-top">
        <div>
          <h2 class="bv-pipeline-heading">确认传输变更清单</h2>
          <p class="bv-pipeline-sub">请核对下方源与目标差异明细，确认无误后开始传输</p>
        </div>
        <button type="button" class="bv-button" @click="app.copyStep = 'edit'">
          <ArrowLeft :size="13" />返回调整管道
        </button>
      </header>

      <div v-if="!app.activePreview" class="wb-warning" role="alert">
        传输配置已修改或预演尚未生成，请返回重新生成差异清单。
      </div>

      <template v-else>
        <div v-if="previewExpired" class="wb-warning" role="alert">
          当前差异清单已超过有效期，请返回重新检查后再开始传输。
        </div>
        <div v-if="app.activePreview.parentRunId" class="wb-info" role="status">
          本次任务将继续上次未完成的传输，自动跳过目标位置已存在的文件并补传剩余文件。
        </div>
        <div
          v-if="app.activePreview.emptySourceBlocked"
          class="wb-warning"
          data-error-code="SYNC_EMPTY_SOURCE_BLOCKED"
          role="alert"
        >
          源目录当前为空，系统已自动拦截镜像同步，防止误清空目标目录文件。
        </div>
        <div v-else-if="app.activePreview.action === 'sync' && app.activePreview.deleteCount > 0" class="wb-warning" role="alert">
          本次镜像同步将在目标目录清理 {{ app.activePreview.deleteCount }} 个多余文件，覆盖 {{ app.activePreview.overwriteCount }} 个同名文件，请仔细核对下方清单。
        </div>
        <div v-else-if="app.activePreview.action === 'move'" class="wb-warning" role="alert">
          本次移动操作将在文件传输核对完成后清理源端原文件（预计覆盖目标端 {{ app.activePreview.overwriteCount }} 个同名文件）。
        </div>
        <div v-if="app.activePreview.completeness === 'incomplete' || app.activePreview.truncated" class="wb-info">
          文件总数较多（共扫描到 {{ app.activePreview.itemCount }} 项），下方预览展示前 {{ app.activePreview.items.length }} 项。
        </div>

        <div class="bv-tc-route-card">
          <div class="bv-tc-route-side">
            <span class="bv-tc-route-k">来源位置</span>
            <strong class="bv-tc-route-v">{{ app.endpointText(app.draft.source) }}</strong>
          </div>
          <div class="bv-tc-route-arrow">
            <span>{{ app.activePreview.action === 'move' ? '移动并清理' : app.activePreview.action === 'sync' ? '镜像同步' : '复制文件' }}</span>
            <ArrowRight :size="12" />
          </div>
          <div class="bv-tc-route-side">
            <span class="bv-tc-route-k">目标位置</span>
            <strong class="bv-tc-route-v">{{ app.endpointText(app.draft.destination) }}</strong>
          </div>
        </div>

        <div class="bv-tc-kpis">
          <article class="bv-tc-kpi">
            <span>预计新增</span>
            <strong class="ok bv-numeric">{{ reviewAddCount }} 项</strong>
          </article>
          <article class="bv-tc-kpi">
            <span>覆盖 / 跳过</span>
            <strong class="bv-numeric">{{ app.activePreview.overwriteCount }} / {{ app.activePreview.skipCount }}</strong>
          </article>
          <article class="bv-tc-kpi">
            <span>同步清理</span>
            <strong class="bv-numeric" :class="{ danger: app.activePreview.deleteCount > 0 }">
              {{ app.activePreview.deleteCount }} 项
            </strong>
          </article>
          <article class="bv-tc-kpi">
            <span>预计传输总量</span>
            <strong class="bv-numeric">{{ formatBytesCompact(app.activePreview.totalBytes) }}</strong>
          </article>
        </div>

        <div class="bv-muted" style="font-size: 12px;">
          执行策略：{{ formatConflictPolicyHuman(app.draft.options.conflictPolicy) }} ·
          {{ app.draft.options.transfers }} 路并发 ·
          {{ app.draft.options.bwlimitKbps ? `限速 ${app.draft.options.bwlimitKbps} KB/s` : '不限速' }} ·
          {{ formatVerificationHuman(app.draft.verification) }}
        </div>

        <div class="wb-table-wrap bv-review-table">
          <table class="wb-table">
            <thead>
              <tr>
                <th>计划动作</th>
                <th>文件相对路径</th>
                <th>目标落地路径</th>
                <th>大小</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in app.activePreview.items"
                :key="(item.changeAction || 'add') + ':' + item.path + '->' + item.destinationPath"
              >
                <td>
                  <span
                    class="wb-status"
                    :class="{
                      ok: !item.changeAction || item.changeAction === 'add',
                      warning: item.changeAction === 'update' || item.changeAction === 'delete',
                    }"
                  >
                    {{ changeActionText(item.changeAction) }}
                  </span>
                </td>
                <td>{{ item.path }}</td>
                <td>{{ item.destinationPath }}</td>
                <td class="bv-numeric">{{ formatBytesCompact(item.size) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!app.activePreview.items.length" class="bv-empty-state">当前目录下没有需要传输的文件。</p>
        </div>

        <label class="wb-check wb-consent">
          <input
            v-model="app.previewConfirmed"
            type="checkbox"
            :disabled="app.activePreview.emptySourceBlocked"
            aria-label="批准本次预演执行"
          />
          <span>
            {{ app.activePreview.action === 'sync'
              ? `我已核对以上源与目标目录，确认清理目标端 ${app.activePreview.deleteCount} 个多余文件并覆盖 ${app.activePreview.overwriteCount} 个同名文件。`
              : app.activePreview.action === 'move'
                ? '我已核对移动范围（传输完成后将清理源端文件）与目标端覆盖清单，确认开始传输。'
                : '我已核对以上传输文件清单与同名文件处理策略，确认开始传输。' }}
          </span>
        </label>

        <div v-if="app.draftErrors.length" class="wb-warning" role="alert">
          <p v-for="err in app.draftErrors" :key="err">{{ err }}</p>
        </div>
      </template>

      <footer class="bv-pipeline-footer">
        <span class="bv-muted">传输开始后将自动切回「运行与台账」实时展示进度与逐文件结果。</span>
        <div class="bv-pipeline-cta-group">
          <button type="button" class="bv-button" @click="app.copyStep = 'edit'">返回调整管道</button>
          <button
            type="button"
            class="bv-button primary"
            data-testid="pipeline-confirm-start-btn"
            :disabled="!app.activePreview || app.activePreview.emptySourceBlocked || previewExpired || !app.previewConfirmed || app.startLoading"
            @click="void app.submitPreview()"
          >
            <Play :size="13" />{{ app.startLoading ? '正在启动…' : '确认并开始传输' }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>
