<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight, Cloud, File, Folder, Home, PanelLeftClose, PanelLeftOpen, Pencil, RefreshCw, Search, X } from '@lucide/vue';
import { fileEntryKey, fileListRows, nextFileCursor, previousFileCursor } from '../../../../src/common/file-list-window';
import { connections, fixtureBuckets } from '../fixtures';
import { parentPrefix, pathSegments } from '../raw-path';
import { useLabWorkspace } from '../workspace';
import type { LabPane } from '../workspace';
import FileContentView from './FileContentView.vue';
import NavigationTree from './NavigationTree.vue';
import ResizablePair from './ResizablePair.vue';
import WorkbenchActions from './WorkbenchActions.vue';
import WorkbenchMenu from './WorkbenchMenu.vue';

const props = defineProps<{ pane: LabPane; side: 'source' | 'target' }>();
const workspace = useLabWorkspace();
const browser = computed(() => props.pane.browserState!);
const sideLabel = computed(() => props.side === 'source' ? '源存储' : '目标存储');
const dual = computed(() => !!workspace.target);
const pathInput = ref(browser.value.location.prefix);
const editingPath = ref(false);
const pathField = ref<HTMLInputElement>();
const rows = computed(() => fileListRows(browser.value.window));
const folders = computed(() => rows.value.filter(entry => entry.type === 'directory').length);
const cachedKeys = computed(() => new Set(rows.value.map(fileEntryKey)));
const outside = computed(() => browser.value.selected.filter(key => !cachedKeys.value.has(key)).length);
const loading = computed(() => browser.value.window.status === 'loading');
const segments = computed(() => pathSegments(browser.value.location.prefix));
const scopeRoot = computed(() => workspace.connection(props.pane).profile.scopePolicy);
const rootLocation = computed(() => scopeRoot.value.kind === 'allAuthorizedBuckets' ? { bucket: '', prefix: '' } : { bucket: scopeRoot.value.bucket, prefix: scopeRoot.value.kind === 'prefix' ? scopeRoot.value.prefix : '' });
const atRoot = computed(() => browser.value.location.bucket === rootLocation.value.bucket && browser.value.location.prefix === rootLocation.value.prefix);
const navigationWidth = computed(() => dual.value ? 28 : 17.7);
watch(() => browser.value.location.prefix, prefix => { pathInput.value = prefix; });

function goToPath() {
  const prefix = pathInput.value;
  workspace.navigate(props.pane, { bucket: browser.value.location.bucket, prefix: prefix && !prefix.endsWith('/') ? prefix + '/' : prefix });
  stopEditing();
}

async function editPath() {
  editingPath.value = true;
  await nextTick();
  pathField.value?.focus();
  pathField.value?.select();
}

function stopEditing() {
  editingPath.value = false;
  pathInput.value = browser.value.location.prefix;
  void nextTick(() => document.getElementById('edit-path-' + props.pane.paneId)?.focus());
}

function up() {
  const prefix = parentPrefix(browser.value.location.prefix);
  workspace.navigate(props.pane, !browser.value.location.prefix || (scopeRoot.value.kind === 'prefix' && prefix.length < scopeRoot.value.prefix.length) ? rootLocation.value : { bucket: browser.value.location.bucket, prefix });
}
</script>

<template>
  <section :id="'pane-' + pane.paneId" class="storage-pane" :class="{ 'dual-pane': dual }" :data-side="side" :data-pane-id="pane.paneId" :aria-label="sideLabel"
    :role="side === 'source' ? 'tabpanel' : 'region'" :aria-labelledby="side === 'source' ? 'tab-' + workspace.session.activeSourceTabId : undefined"
    @focusin="workspace.session.focusedSide = side" @pointerdown="workspace.session.focusedSide = side">
    <header class="pane-toolbar" :class="{ 'single-toolbar': !dual }">
      <template v-if="dual"><span class="pane-role">{{ side === 'source' ? '源位置' : '目标位置' }}</span><span class="connection-badge small">{{ workspace.connection(pane).badge }}</span>
        <strong v-if="side === 'source'" class="truncate">{{ workspace.connection(pane).displayName }}</strong>
        <select v-else :value="workspace.connection(pane).id" aria-label="目标连接" class="connection-select" @change="workspace.openTarget(($event.target as HTMLSelectElement).value)">
          <option v-for="item in connections" :key="item.id" :value="item.id" :disabled="!item.profile.enabled">{{ item.displayName }}</option>
        </select><span class="spacer" /></template>
      <button v-if="!dual" class="button square-button" :aria-label="sideLabel + (pane.treeHidden ? '显示目录导航' : '收起目录导航')" :aria-expanded="!pane.treeHidden" @click="pane.treeHidden = !pane.treeHidden"><Folder :size="15" /></button>
      <label class="search-field" title="仅搜索当前已加载缓存，不搜索整个存储"><Search :size="14" /><input v-model="browser.search" :aria-label="sideLabel + '搜索当前缓存'" :placeholder="side === 'target' ? '搜索目标文件名' : '搜索文件名'" /></label>
      <span class="scope-label">仅当前缓存</span>
      <button v-if="dual" class="button square-button" :aria-label="sideLabel + (pane.treeHidden ? '显示目录导航' : '收起目录导航')" :aria-expanded="!pane.treeHidden" @click="pane.treeHidden = !pane.treeHidden"><component :is="pane.treeHidden ? PanelLeftOpen : PanelLeftClose" :size="15" /></button>
      <button v-if="side === 'target'" class="icon-button" aria-label="关闭目标存储" @click="workspace.closeTarget"><X :size="14" /></button>
      <WorkbenchActions v-if="!dual" />
    </header>
    <div v-if="browser.window.errorCode" class="inline-error" role="alert">
      <span>{{ browser.window.errorCode === 'REQUEST_CANCELLED' ? '读取已取消，保留已加载内容。' : '模拟读取失败，保留已加载内容。' }}</span>
      <button class="text-button" @click="workspace.loadPage(pane, browser.window.retryDirection || 'reset')">重试</button>
    </div>
    <div class="storage-body">
      <ResizablePair :key="pane.treeHidden ? 'hidden' : 'visible'" :name="sideLabel + '目录与内容'" :first-size="pane.treeHidden ? 0 : navigationWidth" :first-min="pane.treeHidden ? 0 : dual ? 22 : 13" :first-max="pane.treeHidden ? 0 : dual ? 42 : 30">
        <template #first><NavigationTree v-if="!pane.treeHidden" :pane="pane" :side-label="sideLabel" /></template>
        <template #second>
          <div class="content-region">
            <div class="location-toolbar">
              <select v-if="scopeRoot.kind === 'allAuthorizedBuckets'" class="connection-select" :aria-label="sideLabel + '选择 Bucket'" :value="browser.location.bucket" @change="workspace.navigate(pane, { bucket: ($event.target as HTMLSelectElement).value, prefix: '' })"><option value="">全部已授权 Bucket</option><option v-for="bucket in fixtureBuckets()" :key="bucket" :value="bucket">{{ bucket }}</option></select>
              <div class="history-buttons">
                <button class="icon-button" :aria-label="sideLabel + '后退'" :disabled="browser.historyIndex === 0" @click="workspace.history(pane, -1)"><ArrowLeft :size="13" /></button>
                <button class="icon-button" :aria-label="sideLabel + '前进'" :disabled="browser.historyIndex >= browser.history.length - 1" @click="workspace.history(pane, 1)"><ArrowRight :size="13" /></button>
                <button class="icon-button" :aria-label="sideLabel + '刷新'" :disabled="loading" @click="workspace.loadPage(pane)"><RefreshCw :size="13" :class="{ spinning: loading }" /></button>
              </div>
              <form v-if="editingPath" class="path-form" @submit.prevent="goToPath"><span class="bucket-label">{{ browser.location.bucket }} /</span><input ref="pathField" v-model="pathInput" :aria-label="sideLabel + '目录路径'" placeholder="根目录" spellcheck="false" @keydown.esc.stop="stopEditing" /><button class="icon-button" type="submit" :aria-label="sideLabel + '跳转目录'"><ArrowRight :size="13" /></button></form>
              <nav v-else class="breadcrumbs" :aria-label="sideLabel + '目录位置'">
                <button v-if="!dual" class="crumb" @click="workspace.navigate(pane, rootLocation)"><Home :size="14" />{{ workspace.connection(pane).displayName }}</button><span v-if="!dual" class="crumb-separator">/</span>
                <button class="crumb" :class="{ current: !segments.length }" :disabled="scopeRoot.kind === 'prefix' && !!scopeRoot.prefix" @click="workspace.navigate(pane, { bucket: browser.location.bucket, prefix: '' })">{{ browser.location.bucket || '全部已授权 Bucket' }}</button>
                <template v-for="(segment, index) in segments" :key="segment.prefix"><span class="crumb-separator">/</span><button class="crumb" :class="{ current: index === segments.length - 1 }" :disabled="scopeRoot.kind === 'prefix' && segment.prefix.length < scopeRoot.prefix.length" @click="workspace.navigate(pane, { bucket: browser.location.bucket, prefix: segment.prefix })">{{ segment.label }}</button></template>
              </nav>
              <button class="icon-button parent-button" :aria-label="sideLabel + '上一级'" :disabled="atRoot" @click="up"><ArrowUp :size="13" /></button>
              <button :id="'edit-path-' + pane.paneId" class="icon-button edit-path" :aria-label="sideLabel + '编辑目录路径'" :aria-expanded="editingPath" :disabled="!browser.location.bucket" @click="editingPath ? stopEditing() : editPath()"><Pencil :size="12" /></button>
              <WorkbenchMenu :label="sideLabel + '更多操作'" :actions="[
                { label: '刷新当前目录', run: () => workspace.loadPage(pane) },
                { label: '清空当前选择', run: () => browser.selected = [] },
              ]" />
            </div>
            <FileContentView :pane="pane" :side-label="sideLabel" />
          </div>
        </template>
      </ResizablePair>
    </div>
    <footer class="pane-footer">
      <span class="entry-count"><Folder :size="12" />{{ folders }} 个目录</span><span class="entry-count"><File :size="12" />{{ rows.length - folders }} 个文件</span>
      <span class="selection-count" aria-live="polite">已选 {{ browser.selected.length }}<span v-if="outside"> · 缓存外 {{ outside }}</span></span>
      <span class="spacer" /><span v-if="browser.sort.key" class="cache-sort-label" title="排序仅影响本侧当前缓存，不是整个远端目录排序">仅缓存排序</span><span v-if="!dual" class="endpoint-label"><Cloud :size="13" />示例端点</span><span class="cache-count">缓存 {{ rows.length }} / 1000 项</span>
      <button v-if="loading" class="text-button" @click="workspace.cancel(pane)">取消读取</button>
      <button class="pagination-button" :disabled="loading || !previousFileCursor(browser.window)" @click="workspace.loadPage(pane, 'previous')">上一批</button>
      <button class="pagination-button" :disabled="loading || !nextFileCursor(browser.window)" @click="workspace.loadPage(pane, 'next')">下一批</button>
    </footer>
  </section>
</template>
