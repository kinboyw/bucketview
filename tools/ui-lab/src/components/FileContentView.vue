<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { CheckCheck, Copy, Download, Eye, File, Folder, Info, ListPlus, RefreshCw, Share2, Trash2, Upload, X } from '@lucide/vue';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/vue-virtual';
import { FILE_LIST_DOM_LIMIT, fileEntryKey, fileListRows, fileListViewport } from '../../../../src/common/file-list-window';
import { useLabWorkspace } from '../workspace';
import type { LabPane } from '../workspace';
import { useDemo } from '../demo';
import type { LabEntry } from '../fixtures';
import { copyContextPath, usePaneMenuScope } from '../context-menu';
import type { ContextAction } from '../context-menu';
import WorkbenchContextMenu from './WorkbenchContextMenu.vue';
import { uploadMetadata } from '../upload';

const props = defineProps<{ pane: LabPane; sideLabel: string }>();
const workspace = useLabWorkspace();
const demo = useDemo();
const rowHeight = 43;
const browser = computed(() => props.pane.browserState!);
const cached = computed(() => fileListRows(browser.value.window));
const collator = new Intl.Collator('zh-CN', { numeric: true });
const rows = computed(() => {
  const entries = cached.value.filter(entry => entry.name.toLowerCase().includes(browser.value.search.trim().toLowerCase()) &&
    (!workspace.target || !demo.compareResult || demo.compareFilter === 'all' || demo.compareStatus(entry) === demo.compareFilter));
  const { key, direction } = browser.value.sort;
  if (!key) return entries;
  return entries.sort((first, second) => {
    if (first.type !== second.type) return first.type === 'directory' ? -1 : 1;
    const comparison = key === 'size' ? first.size - second.size : collator.compare(first[key], second[key]);
    return (comparison || collator.compare(first.objectName, second.objectName)) * (direction === 'ascending' ? 1 : -1);
  });
});
const viewport = ref<HTMLElement>();
const header = ref<HTMLElement>();
const height = ref(600);
const scrollTop = ref(browser.value.scrollTop);
const virtualizer = useVirtualizer(computed(() => ({
  count: rows.value.length, getScrollElement: () => viewport.value ?? null, estimateSize: () => rowHeight,
  getItemKey: (index: number) => fileEntryKey(rows.value[index]), overscan: 6,
  enabled: workspace.renderer === 'tanstack',
  rangeExtractor: (range: Parameters<typeof defaultRangeExtractor>[0]) => defaultRangeExtractor(range).slice(0, FILE_LIST_DOM_LIMIT),
})));
const visible = computed(() => {
  if (workspace.renderer === 'tanstack') return virtualizer.value.getVirtualItems().filter(item => item.index < rows.value.length).map(item => ({ index: item.index, start: item.start }));
  const range = fileListViewport(rows.value.length, scrollTop.value, height.value, rowHeight);
  return Array.from({ length: range.end - range.start }, (unused, index) => ({ index: range.start + index, start: (range.start + index) * rowHeight }));
});
const selected = computed(() => new Set(browser.value.selected));
const allSelected = computed(() => rows.value.length > 0 && rows.value.every(entry => selected.value.has(fileEntryKey(entry))));
const partialSelected = computed(() => !allSelected.value && rows.value.some(entry => selected.value.has(fileEntryKey(entry))));
const size = (bytes: number) => bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
let observer: ResizeObserver;
const menuScope = usePaneMenuScope(() => props.pane);
const contextEntry = ref<LabEntry>();
const menuTitle = computed(() => contextEntry.value ? browser.value.selected.length > 1 ? `已选 ${browser.value.selected.length} 项` : contextEntry.value.name : '当前目录');
const menuActions = computed<ContextAction[]>(() => {
  const entry = contextEntry.value;
  const single = browser.value.selected.length === 1;
  const loading = browser.value.window.status === 'loading';
  if (!browser.value.location.bucket) return [
    ...(entry ? [{ label: '打开 Bucket', icon: Folder, run: () => workspace.navigate(props.pane, { bucket: entry.bucket!, prefix: '' }) }] : []),
    { label: '刷新 Bucket 列表', icon: RefreshCw, run: () => workspace.loadPage(props.pane), disabled: loading },
    { label: '上传文件…', icon: Upload, run: () => {}, disabled: true },
    { label: '下载…', icon: Download, run: () => {}, disabled: true },
    { label: '删除所选项目…', icon: Trash2, run: () => {}, disabled: true },
  ];
  if (!entry) return [
    { label: '上传文件…', icon: Upload, run: () => demo.fileAction('upload', undefined, props.pane), disabled: loading },
    { label: '刷新当前目录', icon: RefreshCw, run: () => workspace.loadPage(props.pane), disabled: loading },
    { label: '以当前目录创建任务', icon: ListPlus, run: () => demo.taskFromPane(props.pane, browser.value.location.prefix, []), separator: true },
    { label: '复制当前路径', icon: Copy, run: () => { void copyContextPath(`${browser.value.location.bucket}/${browser.value.location.prefix}`); } },
    { label: '全选当前筛选结果', icon: CheckCheck, run: () => workspace.select(props.pane, rows.value, rows.value.map(fileEntryKey)), disabled: !rows.value.length, separator: true },
    { label: '反选当前筛选结果', icon: CheckCheck, run: () => workspace.select(props.pane, rows.value, rows.value.filter(entry => !selected.value.has(fileEntryKey(entry))).map(fileEntryKey)), disabled: !rows.value.length },
    { label: '清空选择', icon: X, run: () => { browser.value.selected = []; }, disabled: !browser.value.selected.length },
  ];
  return [
    ...(entry.type === 'directory'
      ? [{ label: '打开目录', icon: Folder, run: () => workspace.navigate(props.pane, { bucket: browser.value.location.bucket, prefix: entry.objectName }), disabled: !single }]
      : [{ label: '预览', icon: Eye, run: () => demo.openObject(entry, props.pane), disabled: !single }]),
    ...(entry.type === 'directory' ? [{ label: '上传到此目录…', icon: Upload, run: () => demo.fileAction('upload', entry, props.pane), disabled: !single || loading }] : []),
    { label: '下载…', icon: Download, run: () => demo.fileAction('download', undefined, props.pane) },
    { label: '以所选项目创建任务', icon: ListPlus, run: () => demo.taskFromPane(props.pane), separator: true },
    { label: entry.type === 'directory' ? '复制目录路径' : '复制对象键', icon: Copy, run: () => { void copyContextPath(entry.type === 'directory' ? `${browser.value.location.bucket}/${entry.objectName}` : entry.objectName); }, disabled: !single },
    { label: '对象分享…', icon: Share2, run: () => demo.openObject(entry, props.pane, 'share'), disabled: !single || entry.type === 'directory' },
    { label: '属性', icon: Info, run: () => demo.openObject(entry, props.pane, 'properties'), disabled: !single },
    { label: '删除所选项目…', icon: Trash2, run: () => demo.fileAction('delete', undefined, props.pane), danger: true, separator: true },
  ];
});

function contextMenu(event: MouseEvent) {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-entry-key]');
  contextEntry.value = row ? rows.value.find(entry => fileEntryKey(entry) === row.dataset.entryKey) : undefined;
  if (browser.value.location.bucket && contextEntry.value && !selected.value.has(fileEntryKey(contextEntry.value))) browser.value.selected = [fileEntryKey(contextEntry.value)];
}

function onScroll() {
  if (!viewport.value) return;
  browser.value.scrollTop = viewport.value.scrollTop;
  scrollTop.value = viewport.value.scrollTop;
  if (header.value) header.value.scrollLeft = viewport.value.scrollLeft;
}

function selectAll() {
  if (!browser.value.location.bucket) return;
  workspace.select(props.pane, rows.value, allSelected.value ? [] : rows.value.map(fileEntryKey));
}

function sortBy(key: 'name' | 'size' | 'modified') {
  browser.value.sort = { key, direction: browser.value.sort.key === key && browser.value.sort.direction === 'ascending' ? 'descending' : 'ascending' };
  browser.value.scrollTop = 0; void restoreScroll();
}

function dragOver(event: DragEvent) {
  if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = browser.value.location.bucket ? 'copy' : 'none'; }
}

function dropFiles(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault(); event.stopPropagation();
  if (!browser.value.location.bucket) { workspace.notice = '请先打开一个 Bucket，再拖入文件。'; return; }
  if (demo.modal || browser.value.window.status === 'loading') { workspace.notice = '请先关闭对话框或等待读取完成，再拖入文件。'; return; }
  if (Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) { workspace.notice = '拖入目录未展开。请使用上传对话框中的“选择上传目录”，不会静默跳过目录。'; return; }
  try {
    const files = uploadMetadata(event.dataTransfer.files);
    if (!files.length) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-entry-key]');
    const entry = rows.value.find(candidate => fileEntryKey(candidate) === row?.dataset.entryKey && candidate.type === 'directory');
    demo.fileAction('upload', entry, props.pane, files);
  } catch (error) { workspace.notice = (error as Error).message; }
}

function preview(action: string, entry: LabEntry) {
  if (action === '下载') demo.fileAction('download', entry, props.pane);
  else demo.openObject(entry, props.pane, action === '分享' ? 'share' : 'preview');
}

async function restoreScroll() {
  await nextTick();
  if (viewport.value) viewport.value.scrollTop = browser.value.scrollTop;
  onScroll();
}

watch(() => browser.value.search, () => { browser.value.scrollTop = 0; void restoreScroll(); });
watch(() => browser.value.window, () => { scrollTop.value = browser.value.scrollTop; void restoreScroll(); });
watch(() => workspace.renderer, restoreScroll);
watch(() => cached.value.length, restoreScroll);
onMounted(() => {
  observer = new ResizeObserver(() => { height.value = viewport.value?.clientHeight || 600; });
  observer.observe(viewport.value!);
  void restoreScroll();
});
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <WorkbenchContextMenu :title="menuTitle" :actions="menuActions" :scope="menuScope" @request="contextMenu">
  <div class="file-content" role="table" :aria-label="sideLabel + '文件列表'" :aria-rowcount="rows.length + 1" :aria-colcount="workspace.target ? 4 : 6"
    tabindex="0" data-context-target @dragover="dragOver" @drop="dropFiles"
    :aria-busy="browser.window.status === 'loading'" :data-cache-count="cached.length" :data-renderer="workspace.renderer">
    <div ref="header" class="file-header-viewport" role="rowgroup">
      <div class="file-grid file-header" role="row">
        <span role="columnheader"><input type="checkbox" :aria-label="sideLabel + '选择当前缓存筛选结果'" :disabled="!browser.location.bucket" :checked="allSelected" :indeterminate="partialSelected" @change="selectAll" /></span>
        <span role="columnheader" :aria-sort="browser.sort.key === 'name' ? browser.sort.direction : 'none'"><button class="sort-button" :aria-label="sideLabel + '按名称排序当前缓存'" @click="sortBy('name')">名称 {{ browser.sort.key === 'name' ? browser.sort.direction === 'ascending' ? '↑' : '↓' : '' }}</button></span>
        <span role="columnheader" :aria-sort="browser.sort.key === 'size' ? browser.sort.direction : 'none'"><button class="sort-button" :aria-label="sideLabel + '按大小排序当前缓存'" @click="sortBy('size')">大小 {{ browser.sort.key === 'size' ? browser.sort.direction === 'ascending' ? '↑' : '↓' : '' }}</button></span>
        <span v-if="!workspace.target" role="columnheader" :aria-sort="browser.sort.key === 'modified' ? browser.sort.direction : 'none'"><button class="sort-button" :aria-label="sideLabel + '按修改时间排序当前缓存'" @click="sortBy('modified')">最后修改 {{ browser.sort.key === 'modified' ? browser.sort.direction === 'ascending' ? '↑' : '↓' : '' }}</button></span><span role="columnheader">{{ workspace.target ? '比较结果' : '存储类型' }}</span><span v-if="!workspace.target" role="columnheader">操作</span>
      </div>
    </div>
    <div ref="viewport" class="file-viewport" role="rowgroup" :aria-label="sideLabel + '文件滚动区域'" @scroll="onScroll">
      <div class="file-canvas" :style="{ height: rows.length * rowHeight + 'px' }" role="none">
        <div v-for="item in visible" :key="fileEntryKey(rows[item.index])" class="file-grid file-row" role="row" :aria-rowindex="item.index + 2"
          :class="{ selected: selected.has(fileEntryKey(rows[item.index])) }" :data-entry="rows[item.index].objectName"
          tabindex="0" data-context-target :data-entry-key="fileEntryKey(rows[item.index])"
          :style="{ transform: 'translateY(' + item.start + 'px)', height: rowHeight + 'px' }">
          <span role="cell"><input type="checkbox" :aria-label="'选择 ' + rows[item.index].name" :disabled="!browser.location.bucket" :checked="selected.has(fileEntryKey(rows[item.index]))" @change="workspace.toggleEntry(pane, rows[item.index])" /></span>
          <span role="cell" class="file-name"><component :is="rows[item.index].type === 'directory' ? Folder : File" :size="16" :class="{ 'folder-icon': rows[item.index].type === 'directory' }" />
            <button v-if="rows[item.index].type === 'directory'" class="text-button truncate" :title="rows[item.index].name"
              @click="workspace.navigate(pane, { bucket: rows[item.index].bucket || browser.location.bucket, prefix: rows[item.index].bucket ? '' : rows[item.index].objectName })">{{ rows[item.index].name }}</button>
            <button v-else class="file-object-name truncate" :title="rows[item.index].name" :aria-label="'打开对象 ' + rows[item.index].name" @click="demo.openObject(rows[item.index], pane)">{{ rows[item.index].name }}</button>
          </span>
          <span role="cell" class="muted numeric">{{ rows[item.index].type === 'directory' ? '—' : size(rows[item.index].size) }}</span>
          <span v-if="!workspace.target" role="cell" class="muted numeric">{{ rows[item.index].modified }}</span>
          <span role="cell" class="muted">{{ workspace.target ? rows[item.index].type === 'directory' ? '目录' : demo.compareResult ? (demo.compareStatus(rows[item.index]) === 'same' ? '相同（示例）' : '有差异（示例）') : '未比较' : rows[item.index].type === 'directory' ? '—' : 'Standard' }}</span>
          <span v-if="!workspace.target" role="cell" class="row-actions" v-show="browser.location.bucket">
            <button class="icon-button" :aria-label="'预览 ' + rows[item.index].name + '（示例）'" @click="preview('预览', rows[item.index])"><Eye :size="14" /></button>
            <button class="icon-button" :aria-label="'下载 ' + rows[item.index].name + '（示例）'" @click="preview('下载', rows[item.index])"><Download :size="14" /></button>
            <button class="icon-button" :aria-label="'分享 ' + rows[item.index].name + '（示例）'" @click="preview('分享', rows[item.index])"><Share2 :size="14" /></button>
          </span>
        </div>
      </div>
      <p v-if="!rows.length && browser.window.status !== 'loading'" class="empty-state">{{ browser.search ? '当前缓存中没有匹配项' : '尚无已加载内容' }}</p>
    </div>
  </div>
  </WorkbenchContextMenu>
</template>
