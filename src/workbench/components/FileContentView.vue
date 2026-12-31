<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import {
  Box,
  CheckCheck,
  ChevronRight,
  Copy,
  Database,
  Download,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderPlus,
  HardDrive,
  Info,
  ListPlus,
  Pencil,
  RefreshCw,
  Share2,
  Trash2,
  Upload,
  X,
} from '@lucide/vue';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/vue-virtual';
import {
  computeSubmenuPlacement,
  isInSafeTriangle,
  type FoldedDirectoryHint,
  type PopoverPlacement,
  type SafeTriangleOrigin,
  type SafeTriangleSubmenuEdge,
} from '../../common/directory-chain-fold';
import { formatSiblingDirectoryNames, type FormattedDirectoryName } from '../../common/directory-display-format';
import { FILE_LIST_DOM_LIMIT, fileEntryKey, fileListRows, fileListViewport } from '../../common/file-list-window';
import { resolveFileFormat, type FileFormatCategory } from '../../common/file-format';
import { resolvePreviewDescriptor } from '../../common/preview-file';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';
import { resolveEndpointCapabilities } from '../endpoint-capabilities';
import type { WorkbenchEntry, WorkbenchPane } from '../types';
import WorkbenchContextMenu from './WorkbenchContextMenu.vue';
import type { ContextAction } from './WorkbenchContextMenu.vue';
import DirectoryNameLabel from './DirectoryNameLabel.vue';

const props = defineProps<{ pane: WorkbenchPane; sideLabel: string }>();
const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();

const rowHeight = 43;
const browser = computed(() => props.pane.browserState!);
const isVirtualS3Root = computed(() => props.pane.endpointRef.kind === 'connection' && !browser.value.location.bucket);
const s3Profile = computed(() => workspace.connectionFor(props.pane.endpointRef));
const caps = computed(() => resolveEndpointCapabilities({
  endpointRef: props.pane.endpointRef,
  connection: s3Profile.value,
  bucket: browser.value.location.bucket,
}));
const canMutateS3 = computed(() => caps.value.canMutateBucket);
const cached = computed(() => fileListRows(browser.value.window));
const collator = new Intl.Collator('zh-CN', { numeric: true });

const FORMAT_ICON_MAP: Record<FileFormatCategory, unknown> = {
  bucket: Database,
  directory: Folder,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  pdf: FileText,
  spreadsheet: FileSpreadsheet,
  document: FileText,
  archive: FileArchive,
  code: FileCode,
  text: FileText,
  model: Box,
  binary: File,
};

function entryFormat(entry: WorkbenchEntry) {
  return resolveFileFormat(entry);
}

function entryIcon(entry: WorkbenchEntry) {
  return FORMAT_ICON_MAP[entryFormat(entry).category] || File;
}

function entryIconClass(entry: WorkbenchEntry): string {
  const category = entryFormat(entry).category;
  return category === 'directory' ? 'bv-folder-icon' : `bv-fmt-${category}`;
}

const isRemoteSearchActive = computed(() =>
  browser.value.searchMode === 'remote' &&
  !!browser.value.remoteSearch &&
  browser.value.remoteSearch.status !== 'idle'
);

const isCompareSourcePane = computed(() =>
  app.compareMode && !!workspace.target && props.pane === workspace.source && !isRemoteSearchActive.value
);

function entryDiffBadge(entry: WorkbenchEntry): { kind: string; label: string } | undefined {
  if (!app.compareMode || !workspace.target || isRemoteSearchActive.value || isVirtualS3Root.value) return undefined;
  const key = fileEntryKey(entry);
  if (props.pane === workspace.source) {
    return app.dualPaneDiffSummary.sourceMap.get(key);
  }
  if (props.pane === workspace.target) {
    return app.dualPaneDiffSummary.targetMap.get(key);
  }
  return undefined;
}

const rows = computed(() => {
  let entries: WorkbenchEntry[];
  if (isRemoteSearchActive.value) {
    entries = [...(browser.value.remoteSearch?.entries || [])];
  } else {
    const keyword = browser.value.search.trim().toLowerCase();
    entries = keyword
      ? cached.value.filter(entry => entry.name.toLowerCase().includes(keyword))
      : [...cached.value];
    if (isCompareSourcePane.value && app.compareFilter !== 'all') {
      entries = entries.filter(
        entry => app.dualPaneDiffSummary.sourceMap.get(fileEntryKey(entry))?.kind === app.compareFilter
      );
    }
  }
  const { key, direction } = browser.value.sort;
  if (!key) return entries;
  return entries.sort((first, second) => {
    const firstDir = first.type === 'directory' ? 0 : 1;
    const secondDir = second.type === 'directory' ? 0 : 1;
    if (firstDir !== secondDir) return firstDir - secondDir;
    const comparison = key === 'size'
      ? first.size - second.size
      : key === 'ext'
        ? collator.compare(entryFormat(first).rawExtension, entryFormat(second).rawExtension)
        : collator.compare(first[key], second[key]);
    return (comparison || collator.compare(first.objectName, second.objectName)) * (direction === 'ascending' ? 1 : -1);
  });
});

const formattedDirectoryNames = computed(() => {
  const dirNames = rows.value
    .filter(entry => entry.type === 'directory' && !foldedHint(entry))
    .map(entry => entry.name);
  return dirNames.length ? formatSiblingDirectoryNames(dirNames, 28) : new Map<string, FormattedDirectoryName>();
});

const viewport = ref<HTMLElement>();
const header = ref<HTMLElement>();
const height = ref(600);
const scrollTop = ref(browser.value.scrollTop);

const virtualizer = useVirtualizer(computed(() => ({
  count: rows.value.length,
  getScrollElement: () => viewport.value ?? null,
  estimateSize: () => rowHeight,
  getItemKey: (index: number) => fileEntryKey(rows.value[index]),
  overscan: 6,
  enabled: workspace.renderer === 'tanstack',
  rangeExtractor: (range: Parameters<typeof defaultRangeExtractor>[0]) => defaultRangeExtractor(range).slice(0, FILE_LIST_DOM_LIMIT),
})));

const visible = computed(() => {
  if (workspace.renderer === 'tanstack') {
    return virtualizer.value
      .getVirtualItems()
      .filter(item => item.index < rows.value.length)
      .map(item => ({ index: item.index, start: item.start }));
  }
  const range = fileListViewport(rows.value.length, scrollTop.value, height.value, rowHeight);
  return Array.from({ length: range.end - range.start }, (_, idx) => ({
    index: range.start + idx,
    start: (range.start + idx) * rowHeight,
  }));
});

const selected = computed(() => new Set(browser.value.selected));
const allSelected = computed(() => rows.value.length > 0 && rows.value.every(entry => selected.value.has(fileEntryKey(entry))));
const partialSelected = computed(() => !allSelected.value && rows.value.some(entry => selected.value.has(fileEntryKey(entry))));

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

function formatTime(iso: string): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString('zh-CN', { hour12: false });
}

let observer: ResizeObserver;
const menuScope = computed(() => [
  browser.value.window,
  browser.value.window.generation,
  browser.value.window.status,
  browser.value.location,
  browser.value.search,
  browser.value.sort.key,
  browser.value.sort.direction,
  workspace.session.activeSourceTabId,
  workspace.target?.paneId,
  app.section,
]);

const contextEntry = ref<WorkbenchEntry>();
const menuTitle = computed(() =>
  contextEntry.value
    ? browser.value.selected.length > 1
      ? `已选 ${browser.value.selected.length} 项`
      : contextEntry.value.name
    : '当前目录'
);

async function copyText(value: string, successMessage = '已复制路径。') {
  try {
    await navigator.clipboard.writeText(value);
    app.showToast(successMessage, 'success');
  } catch {
    workspace.notice = '无法访问剪贴板，请使用路径栏手动复制。';
  }
}

function currentPathText(): string {
  if (props.pane.endpointRef.kind === 'localRoot') {
    const root = workspace.localRootFor(props.pane.endpointRef);
    return root ? `${root.path}/${browser.value.location.prefix}` : browser.value.location.prefix;
  }
  return `${browser.value.location.bucket}/${browser.value.location.prefix}`;
}

function foldedHint(entry: WorkbenchEntry): FoldedDirectoryHint | undefined {
  if (entry.type !== 'directory' || isVirtualS3Root.value) return undefined;
  return browser.value.foldedChains?.[entry.objectName];
}

function openEntry(entry: WorkbenchEntry) {
  if (entry.type === 'directory') {
    const folded = foldedHint(entry);
    workspace.navigate(props.pane, {
      bucket: entry.bucket || browser.value.location.bucket,
      prefix: entry.bucket ? '' : (folded?.targetPrefix || entry.objectName),
    });
  }
}

interface PeekPopupLevel {
  bucket: string;
  prefix: string;
  items: readonly WorkbenchEntry[];
  formatted: ReadonlyMap<string, FormattedDirectoryName>;
  nextCursor: string | null;
  loading: boolean;
  error: string;
  activeObjectName: string;
  placement: PopoverPlacement;
}

const peekPopups = reactive<PeekPopupLevel[]>([]);
let peekTriggerTimer: number | null = null;
let peekCloseTimer: number | null = null;
let safeTriangleOrigin: SafeTriangleOrigin | null = null;
let safeTriangleEdge: SafeTriangleSubmenuEdge | null = null;
let peekGeneration = 0;

function clearPeekTimers() {
  if (peekTriggerTimer !== null) {
    window.clearTimeout(peekTriggerTimer);
    peekTriggerTimer = null;
  }
  if (peekCloseTimer !== null) {
    window.clearTimeout(peekCloseTimer);
    peekCloseTimer = null;
  }
}

function closeAllPeeks() {
  clearPeekTimers();
  peekGeneration += 1;
  safeTriangleOrigin = null;
  safeTriangleEdge = null;
  peekPopups.splice(0, peekPopups.length);
}

function closePeeksFrom(level: number) {
  if (level < peekPopups.length) {
    peekPopups.splice(level);
  }
}

function schedulePeekClose() {
  if (peekCloseTimer !== null) window.clearTimeout(peekCloseTimer);
  peekCloseTimer = window.setTimeout(() => {
    peekCloseTimer = null;
    closeAllPeeks();
  }, 260);
}

function cancelPeekClose() {
  if (peekCloseTimer !== null) {
    window.clearTimeout(peekCloseTimer);
    peekCloseTimer = null;
  }
}

async function openPeekLevel(
  bucket: string,
  prefix: string,
  anchorRect: { left: number; right: number; top: number; bottom: number },
  level: number,
  forceBounceLeft = false,
) {
  cancelPeekClose();
  closePeeksFrom(level);
  const myGen = ++peekGeneration;
  const expectedPaneId = props.pane.paneId;
  const expectedOpRev = workspace.session.operationRevision;
  const expectedListGen = props.pane.listGeneration;
  const isAlive = () =>
    peekGeneration === myGen
    && props.pane.paneId === expectedPaneId
    && workspace.session.operationRevision === expectedOpRev
    && props.pane.listGeneration === expectedListGen
    && peekPopups[level]?.prefix === prefix
    && peekPopups[level]?.bucket === bucket;

  const placement = computeSubmenuPlacement(anchorRect, window.innerWidth, window.innerHeight, forceBounceLeft);
  peekPopups.push({
    bucket,
    prefix,
    items: [],
    formatted: new Map(),
    nextCursor: null,
    loading: true,
    error: '',
    activeObjectName: '',
    placement,
  });

  try {
    const resp = await workspace.peekDirectoryChildren(props.pane, { bucket, prefix });
    if (!isAlive()) return;
    const popup = peekPopups[level];
    popup.items = resp.entries;
    popup.formatted = formatSiblingDirectoryNames(resp.entries.map(item => item.name), 26);
    popup.nextCursor = resp.nextCursor;
    popup.loading = false;
    await nextTick();
    if (!isAlive()) return;
    const popupsDom = document.querySelectorAll<HTMLElement>('.bv-peek-popup');
    const el = popupsDom[popupsDom.length - 1];
    if (el && safeTriangleOrigin) {
      const rect = el.getBoundingClientRect();
      safeTriangleEdge = {
        top: rect.top,
        bottom: rect.bottom,
        x: popup.placement.bounceLeft ? rect.right : rect.left,
      };
    }
  } catch {
    if (!isAlive()) return;
    peekPopups[level].loading = false;
    peekPopups[level].error = '读取子目录失败';
  }
}

function peekLocationFor(entry: WorkbenchEntry): { bucket: string; prefix: string } {
  if (entry.bucket) return { bucket: entry.bucket, prefix: '' };
  const folded = foldedHint(entry);
  return { bucket: browser.value.location.bucket, prefix: folded?.targetPrefix || entry.objectName };
}

function schedulePeekTrigger(entry: WorkbenchEntry, event: MouseEvent) {
  if (entry.type !== 'directory') return;
  const btn = event.currentTarget as HTMLElement | null;
  if (!btn) return;
  const rect = btn.getBoundingClientRect();
  if (peekTriggerTimer !== null) window.clearTimeout(peekTriggerTimer);
  const { bucket, prefix } = peekLocationFor(entry);
  if (peekPopups.length > 0 && peekPopups[0].bucket === bucket && peekPopups[0].prefix === prefix) {
    cancelPeekClose();
    return;
  }
  peekTriggerTimer = window.setTimeout(() => {
    peekTriggerTimer = null;
    closeAllPeeks();
    void openPeekLevel(bucket, prefix, rect, 0);
  }, 220);
}

function onPeekTriggerLeave() {
  if (peekTriggerTimer !== null) {
    window.clearTimeout(peekTriggerTimer);
    peekTriggerTimer = null;
  }
  if (peekPopups.length > 0) schedulePeekClose();
}

function openPeekImmediate(entry: WorkbenchEntry, event: MouseEvent) {
  if (entry.type !== 'directory') return;
  if (peekTriggerTimer !== null) {
    window.clearTimeout(peekTriggerTimer);
    peekTriggerTimer = null;
  }
  const btn = event.currentTarget as HTMLElement | null;
  if (!btn) return;
  const { bucket, prefix } = peekLocationFor(entry);
  if (peekPopups.length > 0 && peekPopups[0].bucket === bucket && peekPopups[0].prefix === prefix) {
    closeAllPeeks();
    return;
  }
  closeAllPeeks();
  void openPeekLevel(bucket, prefix, btn.getBoundingClientRect(), 0);
}

function onPeekItemEnter(item: WorkbenchEntry, level: number, event: MouseEvent) {
  cancelPeekClose();
  if (isInSafeTriangle(safeTriangleOrigin, safeTriangleEdge, event.clientX, event.clientY)) return;
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  safeTriangleOrigin = { x: event.clientX, y: event.clientY };
  const parent = peekPopups[level];
  if (!parent) return;
  parent.activeObjectName = item.objectName;
  const { bucket, prefix } = peekLocationFor(item);
  void openPeekLevel(bucket, prefix, el.getBoundingClientRect(), level + 1, parent.placement.bounceLeft);
}

function onPeekItemMove(event: MouseEvent) {
  if (safeTriangleOrigin && !isInSafeTriangle(safeTriangleOrigin, safeTriangleEdge, event.clientX, event.clientY)) {
    safeTriangleOrigin = null;
    safeTriangleEdge = null;
  }
}

function navigateFromPeek(item: WorkbenchEntry) {
  const { bucket, prefix } = peekLocationFor(item);
  closeAllPeeks();
  workspace.navigate(props.pane, { bucket, prefix });
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && peekPopups.length > 0) closeAllPeeks();
}

function handleGlobalPointerdown(event: PointerEvent) {
  if (!peekPopups.length) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('.bv-peek-popup') || target?.closest('.bv-dir-peek-btn')) return;
  closeAllPeeks();
}

function isPreviewable(entry: WorkbenchEntry): boolean {
  if (entry.type === 'directory') return false;
  return resolvePreviewDescriptor(entry.name || entry.objectName).supported;
}

function handleRowDoubleClick(entry: WorkbenchEntry) {
  if (entry.type === 'directory') {
    openEntry(entry);
    return;
  }
  if (!isVirtualS3Root.value) {
    void app.openEntryPreview(props.pane, entry);
  }
}

const menuActions = computed<ContextAction[]>(() => {
  const entry = contextEntry.value;
  const selectedCount = browser.value.selected.length;
  const single = selectedCount === 1;
  const loading = browser.value.window.status === 'loading';
  const cap = caps.value;
  if (cap.isVirtualRoot) {
    const bucketName = entry?.bucket || entry?.name || '';
    const connId = s3Profile.value?.id || '';
    return [
      ...(entry ? [
        { label: '打开 Bucket', icon: Folder, run: () => openEntry(entry) },
        ...(cap.isS3 ? [
          {
            label: '上传文件到此 Bucket…',
            icon: Upload,
            run: () => { void app.triggerQuickUpload(props.pane, 'files', { bucket: bucketName, prefix: '' }); },
            disabled: !cap.canWriteObjects,
          },
          {
            label: '上传文件夹到此 Bucket…',
            icon: Upload,
            run: () => { void app.triggerQuickUpload(props.pane, 'directory', { bucket: bucketName, prefix: '' }); },
            disabled: !cap.canWriteObjects,
          },
          {
            label: '复制 Bucket 名称',
            icon: Copy,
            run: () => { void copyText(bucketName, `已复制 Bucket 名称：${bucketName}`); },
            separator: true,
          },
          ...(cap.supportsBucketMount && connId ? [{
            label: '配置挂载此 Bucket…',
            icon: HardDrive,
            run: () => app.openMountSettings({ connectionId: connId, bucket: bucketName }),
          }] : []),
        ] : []),
      ] : []),
      {
        label: '刷新 Bucket 列表',
        icon: RefreshCw,
        run: () => void workspace.loadPage(props.pane),
        disabled: loading,
        separator: Boolean(entry),
      },
    ];
  }
  if (!entry) {
    return [
      { label: '刷新当前目录', icon: RefreshCw, run: () => void workspace.loadPage(props.pane), disabled: loading },
      ...(cap.isS3 ? [
        {
          label: '上传文件到当前目录…',
          icon: Upload,
          run: () => { void app.triggerQuickUpload(props.pane, 'files'); },
          disabled: !cap.canMutateBucket,
          separator: true,
        },
        {
          label: '上传文件夹到当前目录…',
          icon: Upload,
          run: () => { void app.triggerQuickUpload(props.pane, 'directory'); },
          disabled: !cap.canMutateBucket,
        },
        {
          label: selectedCount > 0 ? `下载已选 ${selectedCount} 项到本地…` : '下载当前目录到本地…',
          icon: Download,
          run: () => { void app.triggerQuickDownload(props.pane); },
        },
        {
          label: '新建文件夹…',
          icon: FolderPlus,
          run: () => app.openCreateFolderModal(props.pane),
          disabled: !cap.canMutateBucket,
        },
      ] : []),
      ...(selectedCount > 0 ? [{
        label: selectedCount > 1 ? `以已选 ${selectedCount} 项创建复制任务` : '以已选项创建复制任务',
        icon: ListPlus,
        run: () => app.copyFromPane(props.pane),
        separator: !cap.isS3,
      }] : []),
      { label: '以当前目录创建复制任务', icon: ListPlus, run: () => app.copyFromPane(props.pane, browser.value.location.prefix), separator: !cap.isS3 && selectedCount === 0 },
      { label: '复制当前路径', icon: Copy, run: () => { void copyText(currentPathText()); } },
      {
        label: '全选当前筛选结果',
        icon: CheckCheck,
        run: () => workspace.select(props.pane, rows.value, rows.value.map(fileEntryKey)),
        disabled: !rows.value.length,
        separator: true,
      },
      {
        label: '反选当前筛选结果',
        icon: CheckCheck,
        run: () => workspace.select(props.pane, rows.value, rows.value.filter(item => !selected.value.has(fileEntryKey(item))).map(fileEntryKey)),
        disabled: !rows.value.length,
      },
      {
        label: '清空选择',
        icon: X,
        run: () => { browser.value.selected = []; },
        disabled: !selectedCount,
      },
      ...(cap.isS3 && selectedCount > 0 ? [{
        label: `永久删除已选 ${selectedCount} 项…`,
        icon: Trash2,
        run: () => { void app.openS3DeleteModal(props.pane); },
        disabled: !cap.canMutateBucket,
        danger: true,
        separator: true,
      }] : []),
    ];
  }
  const copyTargets = selectedCount > 1
    ? rows.value.filter(item => selected.value.has(fileEntryKey(item)))
    : [entry];
  const entryKeyFor = (item: WorkbenchEntry): string =>
    item.type === 'directory' ? (foldedHint(item)?.targetPrefix || item.objectName) : item.objectName;
  const bucketName = browser.value.location.bucket;
  const dirUploadPrefix = entry.type === 'directory' ? (foldedHint(entry)?.targetPrefix || entry.objectName) : '';
  return [
    ...(entry.type === 'directory'
      ? [
          { label: '打开目录', icon: Folder, run: () => openEntry(entry), disabled: !single },
          ...(cap.isS3 && cap.inBucket ? [
            {
              label: '上传文件到此目录…',
              icon: Upload,
              run: () => { void app.triggerQuickUpload(props.pane, 'files', { bucket: bucketName, prefix: dirUploadPrefix }); },
              disabled: !single || !cap.canMutateBucket,
            },
            {
              label: '上传文件夹到此目录…',
              icon: Upload,
              run: () => { void app.triggerQuickUpload(props.pane, 'directory', { bucket: bucketName, prefix: dirUploadPrefix }); },
              disabled: !single || !cap.canMutateBucket,
            },
          ] : []),
        ]
      : [
          {
            label: '只读预览',
            icon: Eye,
            run: () => { void app.openEntryPreview(props.pane, entry); },
            disabled: !single || !isPreviewable(entry),
          },
          ...(cap.supportsPresignedShare && cap.inBucket ? [{
            label: copyTargets.filter(item => item.type !== 'directory').length > 1
              ? `批量分享（生成 ${copyTargets.filter(item => item.type !== 'directory').length} 条预签名链接）…`
              : '分享（生成预签名链接）…',
            icon: Share2,
            run: () => {
              const fileTargets = copyTargets.filter(item => item.type !== 'directory');
              void app.openS3ShareModal(props.pane, fileTargets.length > 1 ? fileTargets : entry);
            },
            disabled: !cap.canReadObjects || copyTargets.filter(item => item.type !== 'directory').length === 0 || copyTargets.filter(item => item.type !== 'directory').length > 100,
          }] : []),
          ...(cap.supportsObjectHeadMetadata && cap.inBucket ? [{
            label: '对象详情 / 元数据…',
            icon: Info,
            run: () => { void app.openS3ObjectDetailModal(props.pane, entry); },
            disabled: !single || !cap.canReadObjects,
          }] : []),
          ...(cap.supportsObjectRename && cap.inBucket ? [{
            label: '重命名…',
            icon: Pencil,
            run: () => app.openS3RenameModal(props.pane, entry),
            disabled: !single || !cap.canMutateBucket,
          }] : []),
        ]),
    selectedCount > 1
      ? {
          label: `以已选 ${selectedCount} 项创建复制任务`,
          icon: ListPlus,
          run: () => app.copyFromPane(props.pane),
        }
      : {
          label: entry.type === 'directory' ? '以此目录创建复制任务' : '以此文件创建复制任务…',
          icon: ListPlus,
          run: () => app.copyFromPane(props.pane, undefined, entry),
          disabled: !single,
        },
    ...(cap.isS3 ? [
      {
        label: selectedCount > 1 ? `下载已选 ${selectedCount} 项到默认目录` : '下载到默认目录',
        icon: Download,
        run: () => { void app.triggerQuickDownload(props.pane, selectedCount > 1 ? undefined : entry, 'default'); },
      },
      {
        label: selectedCount > 1 ? `另存已选 ${selectedCount} 项到指定目录…` : '另存到指定目录…',
        icon: Download,
        run: () => { void app.triggerQuickDownload(props.pane, selectedCount > 1 ? undefined : entry, 'pick'); },
      },
    ] : []),
    ...(cap.supportsObjectKeyCopy && cap.inBucket
      ? [{
          label: copyTargets.length > 1 ? `复制（已选 ${copyTargets.length} 项）` : '复制',
          icon: Copy,
          separator: true,
          children: [
            {
              label: '复制完整 ObjectKey',
              icon: Copy,
              run: () => {
                void copyText(
                  copyTargets.map(item => entryKeyFor(item)).join('\n'),
                  copyTargets.length > 1 ? `已复制 ${copyTargets.length} 项 ObjectKey。` : '已复制 ObjectKey。',
                );
              },
            },
            {
              label: '复制 Bucket / ObjectKey',
              icon: Copy,
              run: () => {
                void copyText(
                  copyTargets.map(item => `${bucketName}/${entryKeyFor(item)}`).join('\n'),
                  copyTargets.length > 1 ? `已复制 ${copyTargets.length} 项 Bucket / ObjectKey。` : '已复制 Bucket / ObjectKey。',
                );
              },
            },
            {
              label: '复制 s3:// 完整 URI',
              icon: Copy,
              run: () => {
                void copyText(
                  copyTargets.map(item => `s3://${bucketName}/${entryKeyFor(item)}`).join('\n'),
                  copyTargets.length > 1 ? `已复制 ${copyTargets.length} 项 s3:// URI。` : '已复制 s3:// URI。',
                );
              },
            },
          ],
        }]
      : [{
          label: copyTargets.length > 1
            ? `复制已选 ${copyTargets.length} 项路径`
            : entry.type === 'directory'
              ? '复制目录路径'
              : '复制文件路径',
          icon: Copy,
          run: () => {
            void copyText(
              copyTargets.map(item => item.objectName).join('\n'),
              copyTargets.length > 1 ? `已复制 ${copyTargets.length} 项路径。` : '已复制路径。',
            );
          },
          separator: true,
        }]),
    ...(cap.isS3 ? [{
      label: selectedCount > 1 ? `永久删除已选 ${selectedCount} 项…` : '永久删除…',
      icon: Trash2,
      run: () => {
        void app.openS3DeleteModal(
          props.pane,
          selectedCount > 1 ? undefined : [{ name: entry.name, kind: entry.type === 'directory' ? 'directory' : 'file' }]
        );
      },
      disabled: !cap.canMutateBucket,
      danger: true,
      separator: true,
    }] : []),
  ];
});

function contextMenu(event: MouseEvent) {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-entry-key]');
  contextEntry.value = row ? rows.value.find(entry => fileEntryKey(entry) === row.dataset.entryKey) : undefined;
  if (!isVirtualS3Root.value && contextEntry.value && !selected.value.has(fileEntryKey(contextEntry.value))) {
    browser.value.selected = [fileEntryKey(contextEntry.value)];
  }
}

function onScroll() {
  if (!viewport.value) return;
  browser.value.scrollTop = viewport.value.scrollTop;
  scrollTop.value = viewport.value.scrollTop;
  if (header.value) header.value.scrollLeft = viewport.value.scrollLeft;
}

function selectAll() {
  if (isVirtualS3Root.value) return;
  workspace.select(props.pane, rows.value, allSelected.value ? [] : rows.value.map(fileEntryKey));
}

function sortBy(key: 'name' | 'ext' | 'size' | 'modified') {
  browser.value.sort = {
    key,
    direction: browser.value.sort.key === key && browser.value.sort.direction === 'ascending' ? 'descending' : 'ascending',
  };
  browser.value.scrollTop = 0;
  void restoreScroll();
}

function focusRowByIndex(index: number): void {
  const target = rows.value[index];
  if (!target || !viewport.value) return;
  const top = index * rowHeight;
  if (top < viewport.value.scrollTop) {
    viewport.value.scrollTop = top;
    scrollTop.value = top;
  } else if (top + rowHeight > viewport.value.scrollTop + height.value) {
    viewport.value.scrollTop = Math.max(0, top + rowHeight - height.value);
    scrollTop.value = viewport.value.scrollTop;
  }
  const key = fileEntryKey(target);
  void nextTick(() => {
    const rowEl = Array.from(viewport.value?.querySelectorAll<HTMLElement>('.file-row[data-entry-key]') || [])
      .find(el => el.dataset.entryKey === key);
    rowEl?.focus();
  });
}

function handleRowKeydown(event: KeyboardEvent, index: number, entry: WorkbenchEntry): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusRowByIndex(Math.min(index + 1, rows.value.length - 1));
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusRowByIndex(Math.max(index - 1, 0));
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusRowByIndex(0);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusRowByIndex(rows.value.length - 1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    handleRowDoubleClick(entry);
  } else if (event.key === ' ') {
    if (isVirtualS3Root.value) return;
    event.preventDefault();
    workspace.toggleEntry(props.pane, entry);
  }
}

async function restoreScroll() {
  await nextTick();
  if (viewport.value) {
    viewport.value.scrollTop = browser.value.scrollTop;
    scrollTop.value = viewport.value.scrollTop;
  }
}

const dragTargetKey = ref<string | null>(null);

function isFileDrag(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer?.types || []);
  return types.includes('Files') && !types.includes('application/x-bv-connection-id') && !types.includes('application/x-bv-entries');
}

function isPaneEntryDrag(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer?.types || []);
  if (!types.includes('application/x-bv-entries')) return false;
  if (app.activePaneDrag && app.activePaneDrag.sourcePaneId === props.pane.paneId) return false;
  return true;
}

function handleRowDragStart(event: DragEvent, entry: WorkbenchEntry): void {
  if (isVirtualS3Root.value) {
    event.preventDefault();
    return;
  }
  const key = fileEntryKey(entry);
  let dragItems: WorkbenchEntry[];
  if (selected.value.has(key)) {
    const selectedSet = selected.value;
    dragItems = rows.value.filter(item => selectedSet.has(fileEntryKey(item)));
    if (!dragItems.length) dragItems = [entry];
  } else {
    dragItems = [entry];
  }
  app.activePaneDrag = {
    sourcePaneId: props.pane.paneId,
    entries: dragItems,
  };
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData('application/x-bv-entries', JSON.stringify({ sourcePaneId: props.pane.paneId }));
    event.dataTransfer.setData('text/plain', dragItems.map(item => item.name).join('\n'));
  }
}

function handleRowDragEnd(): void {
  app.activePaneDrag = null;
  dragTargetKey.value = null;
}

function crossPaneDropTargetForEntry(entry?: WorkbenchEntry): { key: string; bucket?: string; prefix?: string } | null {
  const drag = app.activePaneDrag;
  if (drag) {
    const srcPane = workspace.session.panes[drag.sourcePaneId];
    if (srcPane?.endpointRef.kind === 'localRoot' && props.pane.endpointRef.kind === 'localRoot') {
      return null;
    }
  }
  if (props.pane.endpointRef.kind === 'connection') {
    if (s3Profile.value?.dataReadOnly || !s3Profile.value?.enabled) return null;
    if (entry && entry.bucket) {
      return { key: fileEntryKey(entry), bucket: entry.bucket, prefix: '' };
    }
    if (isVirtualS3Root.value) return null;
    if (entry && entry.type === 'directory') {
      const prefix = foldedHint(entry)?.targetPrefix || entry.objectName;
      return { key: fileEntryKey(entry), bucket: browser.value.location.bucket, prefix };
    }
    return { key: '__container__', bucket: browser.value.location.bucket, prefix: browser.value.location.prefix };
  }
  if (props.pane.endpointRef.kind === 'localRoot') {
    const root = workspace.localRootFor(props.pane.endpointRef);
    if (!root?.writable) return null;
    if (entry && entry.type === 'directory') {
      return { key: fileEntryKey(entry), prefix: entry.objectName };
    }
    return { key: '__container__', prefix: browser.value.location.prefix };
  }
  return null;
}

function dropTargetForEntry(entry?: WorkbenchEntry): { key: string; bucket: string; prefix: string } | null {
  if (props.pane.endpointRef.kind !== 'connection') return null;
  if (entry && entry.bucket) {
    return { key: fileEntryKey(entry), bucket: entry.bucket, prefix: '' };
  }
  if (isVirtualS3Root.value) return null;
  if (entry && entry.type === 'directory') {
    const prefix = foldedHint(entry)?.targetPrefix || entry.objectName;
    return { key: fileEntryKey(entry), bucket: browser.value.location.bucket, prefix };
  }
  return { key: '__container__', bucket: browser.value.location.bucket, prefix: browser.value.location.prefix };
}

function handleDragOver(event: DragEvent, entry?: WorkbenchEntry) {
  if (isPaneEntryDrag(event)) {
    const target = crossPaneDropTargetForEntry(entry);
    if (!target) {
      dragTargetKey.value = isVirtualS3Root.value ? '__virtual_hint__' : null;
      return;
    }
    event.preventDefault();
    if (entry) event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    dragTargetKey.value = target.key;
    return;
  }
  if (!isFileDrag(event)) return;
  event.preventDefault();
  if (entry) event.stopPropagation();
  const target = dropTargetForEntry(entry);
  dragTargetKey.value = target ? target.key : (isVirtualS3Root.value ? '__virtual_hint__' : null);
}

function handleDragLeave(event: DragEvent) {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  dragTargetKey.value = null;
}

function handleDrop(event: DragEvent, entry?: WorkbenchEntry) {
  dragTargetKey.value = null;
  if (isPaneEntryDrag(event)) {
    event.preventDefault();
    if (entry) event.stopPropagation();
    const target = crossPaneDropTargetForEntry(entry);
    if (!target) {
      workspace.notice = '目标位置不支持投放（可能处于只读模式、未进入具体 Bucket 或为两个本地目录互传）。';
      app.activePaneDrag = null;
      return;
    }
    let sourcePaneId = app.activePaneDrag?.sourcePaneId || '';
    if (!sourcePaneId && event.dataTransfer) {
      try {
        const parsed = JSON.parse(event.dataTransfer.getData('application/x-bv-entries')) as { sourcePaneId?: string };
        sourcePaneId = parsed?.sourcePaneId || '';
      } catch {}
    }
    if (sourcePaneId) {
      void app.triggerCrossPaneDrop(sourcePaneId, props.pane, { bucket: target.bucket, prefix: target.prefix });
    }
    return;
  }
  if (!isFileDrag(event)) return;
  event.preventDefault();
  if (entry) event.stopPropagation();
  if (props.pane.endpointRef.kind !== 'connection') {
    workspace.notice = '请拖放至目标 S3 存储面板执行上传。';
    return;
  }
  const target = dropTargetForEntry(entry);
  if (!target) {
    workspace.notice = '请将文件或文件夹直接拖放到目标 Bucket 行上，或先进入目标 Bucket。';
    return;
  }
  const files = event.dataTransfer?.files;
  if (!files || !files.length) {
    workspace.notice = '未检测到有效本地文件或文件夹。';
    return;
  }
  const paths = [...new Set(window.workbenchLocalRoots?.extractDropPaths?.(files) || [])];
  if (!paths.length) {
    workspace.notice = '未能读取拖入的本地路径。请使用“上传文件/文件夹”选择器发起。';
    return;
  }
  void app.triggerQuickUpload(props.pane, paths, { bucket: target.bucket, prefix: target.prefix });
}

watch(menuScope, () => {
  closeAllPeeks();
});
watch(() => [props.pane.paneId, browser.value.location, workspace.renderer], restoreScroll, { flush: 'post' });
onMounted(() => {
  observer = new ResizeObserver(() => { height.value = viewport.value?.clientHeight || 600; });
  if (viewport.value) observer.observe(viewport.value);
  window.addEventListener('keydown', handleGlobalKeydown);
  window.addEventListener('pointerdown', handleGlobalPointerdown);
  void restoreScroll();
});
onUnmounted(() => {
  closeAllPeeks();
  window.removeEventListener('keydown', handleGlobalKeydown);
  window.removeEventListener('pointerdown', handleGlobalPointerdown);
  observer?.disconnect();
});
</script>

<template>
  <WorkbenchContextMenu :title="menuTitle" :actions="menuActions" :scope="menuScope" @request="contextMenu">
    <div
      class="file-content"
      :class="{ 'bv-drop-active': dragTargetKey === '__container__', 'bv-drop-virtual-hint': dragTargetKey === '__virtual_hint__' }"
      tabindex="0"
      data-context-target
      @dragenter="handleDragOver($event)"
      @dragover="handleDragOver($event)"
      @dragleave="handleDragLeave($event)"
      @drop="handleDrop($event)"
    >
      <div ref="header" class="file-header-viewport" data-context-target>
        <div class="file-grid file-header" role="row">
          <span>
            <input
              type="checkbox"
              :aria-label="sideLabel + '全选当前缓存筛选结果'"
              :disabled="isVirtualS3Root || !rows.length"
              :checked="allSelected"
              :indeterminate.prop="partialSelected"
              @change="selectAll"
            />
          </span>
          <span role="columnheader" :aria-sort="browser.sort.key === 'name' ? browser.sort.direction : 'none'">
            <button type="button" class="sort-button" @click="sortBy('name')">名称</button>
          </span>
          <span role="columnheader" :aria-sort="browser.sort.key === 'ext' ? browser.sort.direction : 'none'">
            <button type="button" class="sort-button" @click="sortBy('ext')">后缀</button>
          </span>
          <span role="columnheader" :aria-sort="browser.sort.key === 'size' ? browser.sort.direction : 'none'">
            <button type="button" class="sort-button" @click="sortBy('size')">大小</button>
          </span>
          <span v-if="!workspace.target" role="columnheader" :aria-sort="browser.sort.key === 'modified' ? browser.sort.direction : 'none'">
            <button type="button" class="sort-button" @click="sortBy('modified')">修改时间</button>
          </span>
          <span v-if="!workspace.target">类型</span>
          <span>操作</span>
        </div>
      </div>

      <div ref="viewport" class="file-viewport" role="grid" :aria-label="sideLabel + '文件列表'" data-context-target @scroll="onScroll">
        <div v-if="!rows.length && browser.window.status === 'loading'" class="bv-skeleton-list" aria-busy="true" aria-label="正在读取目录">
          <div v-for="n in 5" :key="n" class="bv-skeleton-row" role="presentation">
            <span class="bv-skeleton-bar" :style="{ width: (32 + (n * 11) % 28) + '%' }" />
            <span class="bv-skeleton-bar" style="width: 48px;" />
            <span class="bv-skeleton-bar" style="width: 64px; margin-left: auto;" />
          </div>
        </div>
        <div v-else-if="!rows.length" class="bv-empty-state">
          <Folder :size="26" class="bv-folder-icon" />
          <span class="bv-empty-title">{{ browser.search ? '当前缓存没有匹配项' : '空目录' }}</span>
          <p v-if="!browser.search && caps.canMutateBucket" class="bv-muted">可直接拖拽文件或文件夹至此，或使用下方快捷入口。</p>
          <div class="bv-empty-actions">
            <button v-if="browser.search" type="button" class="bv-button" @click="browser.search = ''">清除搜索</button>
            <template v-else-if="caps.canMutateBucket">
              <button type="button" class="bv-button primary" @click="void app.triggerQuickUpload(pane, 'files')">上传文件</button>
              <button type="button" class="bv-button" @click="app.openCreateFolderModal(pane)">新建文件夹</button>
            </template>
          </div>
        </div>
        <div v-else class="file-canvas" :style="{ height: rows.length * rowHeight + 'px' }">
          <div
            v-for="slot in visible"
            :key="fileEntryKey(rows[slot.index])"
            role="row"
            tabindex="0"
            class="file-grid file-row"
            :draggable="!isVirtualS3Root"
            data-context-target
            :data-entry-key="fileEntryKey(rows[slot.index])"
            :class="{ selected: selected.has(fileEntryKey(rows[slot.index])), 'bv-row-drop-target': dragTargetKey === fileEntryKey(rows[slot.index]) }"
            :style="{ height: rowHeight + 'px', transform: `translateY(${slot.start}px)` }"
            @dragstart="handleRowDragStart($event, rows[slot.index])"
            @dragend="handleRowDragEnd"
            @dragover="handleDragOver($event, rows[slot.index])"
            @drop="handleDrop($event, rows[slot.index])"
            @keydown="handleRowKeydown($event, slot.index, rows[slot.index])"
            @dblclick="handleRowDoubleClick(rows[slot.index])"
          >
            <span>
              <input
                type="checkbox"
                :aria-label="'选择 ' + rows[slot.index].name"
                :disabled="isVirtualS3Root"
                :checked="selected.has(fileEntryKey(rows[slot.index]))"
                @change="workspace.toggleEntry(pane, rows[slot.index])"
              />
            </span>
            <span class="file-name">
              <component :is="entryIcon(rows[slot.index])" :size="15" :class="entryIconClass(rows[slot.index])" />
              <template v-if="rows[slot.index].type === 'directory'">
                <button
                  class="bv-text-button"
                  :title="foldedHint(rows[slot.index]) ? `${rows[slot.index].name}/${foldedHint(rows[slot.index])!.tailText}` : rows[slot.index].name"
                  @click="openEntry(rows[slot.index])"
                >
                  <span v-if="foldedHint(rows[slot.index])" class="bv-truncate">{{ rows[slot.index].name }}</span>
                  <span v-else class="bv-truncate">
                    <DirectoryNameLabel :formatted="formattedDirectoryNames.get(rows[slot.index].name)" :fallback="rows[slot.index].name" />
                  </span>
                  <span v-if="foldedHint(rows[slot.index])" class="bv-folded-tail">/{{ foldedHint(rows[slot.index])!.tailText }}</span>
                </button>
                <button
                  type="button"
                  class="bv-dir-peek-btn"
                  :class="{ active: peekPopups[0]?.prefix === (rows[slot.index].bucket ? '' : (foldedHint(rows[slot.index])?.targetPrefix || rows[slot.index].objectName)) && peekPopups[0]?.bucket === (rows[slot.index].bucket || browser.location.bucket) }"
                  :title="`展开子目录 ${foldedHint(rows[slot.index]) ? `${rows[slot.index].name}/${foldedHint(rows[slot.index])!.tailText}` : rows[slot.index].name}`"
                  :aria-label="`展开子目录 ${rows[slot.index].name}`"
                  @mouseenter="schedulePeekTrigger(rows[slot.index], $event)"
                  @mouseleave="onPeekTriggerLeave"
                  @click.stop="openPeekImmediate(rows[slot.index], $event)"
                >
                  <ChevronRight :size="13" />
                </button>
              </template>
              <span v-else class="bv-truncate" :title="rows[slot.index].name">{{ rows[slot.index].name }}</span>
              <span
                v-if="entryDiffBadge(rows[slot.index])"
                class="bv-diff-pill"
                :class="'diff-' + entryDiffBadge(rows[slot.index])!.kind"
              >
                {{ entryDiffBadge(rows[slot.index])!.label }}
              </span>
            </span>
            <span class="bv-ext-cell">
              <span
                v-if="rows[slot.index].type !== 'directory' && entryFormat(rows[slot.index]).rawExtension"
                class="bv-ext-pill"
                :title="entryFormat(rows[slot.index]).extensionLabel"
              >
                {{ entryFormat(rows[slot.index]).extensionLabel }}
              </span>
              <span v-else class="bv-ext-muted">{{ entryFormat(rows[slot.index]).extensionLabel }}</span>
            </span>
            <span class="bv-numeric bv-muted">{{ rows[slot.index].type === 'directory' ? '—' : formatSize(rows[slot.index].size) }}</span>
            <span v-if="!workspace.target" class="bv-numeric bv-muted">{{ formatTime(rows[slot.index].modified) }}</span>
            <span v-if="!workspace.target" class="bv-muted">{{ entryFormat(rows[slot.index]).typeLabel }}</span>
            <span class="row-actions">
              <button
                v-if="rows[slot.index].type !== 'directory' && !isVirtualS3Root"
                class="bv-icon-button"
                title="只读预览"
                :aria-label="'预览 ' + rows[slot.index].name"
                :disabled="!isPreviewable(rows[slot.index])"
                @click="void app.openEntryPreview(pane, rows[slot.index])"
              >
                <Eye :size="14" />
              </button>
              <button
                v-if="pane.endpointRef.kind === 'connection' && !isVirtualS3Root"
                class="bv-icon-button"
                title="下载到本地…"
                :aria-label="'下载 ' + rows[slot.index].name"
                @click="void app.triggerQuickDownload(pane, rows[slot.index])"
              >
                <Download :size="14" />
              </button>
              <button
                class="bv-icon-button"
                title="创建复制任务"
                :aria-label="'复制 ' + rows[slot.index].name"
                :disabled="isVirtualS3Root"
                @click="app.copyFromPane(pane, undefined, rows[slot.index])"
              >
                <ListPlus :size="14" />
              </button>
            </span>
          </div>
        </div>
      </div>
    </div>
  </WorkbenchContextMenu>
  <Teleport to="body">
    <div
      v-for="(popup, idx) in peekPopups"
      :key="`${popup.bucket}::${popup.prefix}::${idx}`"
      class="bv-peek-popup"
      role="menu"
      :style="[
        popup.placement.bounceLeft ? { right: `${popup.placement.rightOffset}px` } : { left: `${popup.placement.x}px` },
        popup.placement.bounceUp ? { bottom: `${popup.placement.bottomOffset}px` } : { top: `${popup.placement.y}px` },
      ]"
      @mouseenter="cancelPeekClose"
      @mouseleave="schedulePeekClose"
    >
      <div v-if="popup.loading" class="bv-peek-status">正在加载子目录…</div>
      <div v-else-if="popup.error" class="bv-peek-status">{{ popup.error }}</div>
      <div v-else-if="!popup.items.length" class="bv-peek-status">无子目录</div>
      <div v-else class="bv-peek-list">
        <button
          v-for="item in popup.items"
          :key="item.objectName"
          type="button"
          class="bv-peek-item"
          :class="{ active: popup.activeObjectName === item.objectName }"
          :title="item.name"
          role="menuitem"
          @mouseenter="onPeekItemEnter(item, idx, $event)"
          @mousemove="onPeekItemMove"
          @click="navigateFromPeek(item)"
        >
          <Folder :size="13" class="bv-folder-icon" style="flex-shrink: 0;" />
          <span class="bv-peek-item-name">
            <DirectoryNameLabel :formatted="popup.formatted.get(item.name)" :fallback="item.name" />
          </span>
          <ChevronRight :size="12" style="flex-shrink: 0; color: var(--bv-muted);" />
        </button>
      </div>
      <div v-if="popup.nextCursor" class="bv-peek-footer">
        仅展示前 {{ popup.items.length }} 项，更多请在左侧目录树查看
      </div>
    </div>
  </Teleport>
</template>
