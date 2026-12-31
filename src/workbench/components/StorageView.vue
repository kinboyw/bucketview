<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, ArrowUp, ChevronDown, Cloud, Download, File, Folder, FolderPlus, HardDrive, Home, Loader2, PanelLeftClose, PanelLeftOpen, Pencil, RefreshCw, Search, Star, Upload, X } from '@lucide/vue';
import { fileEntryKey, fileListRows, nextFileCursor, previousFileCursor } from '../../common/file-list-window';
import { parentPrefix, pathSegments } from '../raw-path';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';
import type { WorkbenchPane } from '../types';
import FileContentView from './FileContentView.vue';
import NavigationTree from './NavigationTree.vue';
import ResizablePair from './ResizablePair.vue';
import WorkbenchActions from './WorkbenchActions.vue';
import WorkbenchMenu from './WorkbenchMenu.vue';

const props = defineProps<{ pane: WorkbenchPane; side: 'source' | 'target' }>();
const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();

const browser = computed(() => props.pane.browserState!);
const sideLabel = computed(() => (props.side === 'source' ? '源存储' : '目标存储'));
const dual = computed(() => !!workspace.target);
const isLocalRoot = computed(() => props.pane.endpointRef.kind === 'localRoot');
const s3Profile = computed(() => workspace.connectionFor(props.pane.endpointRef));
const canCreateS3Folder = computed(() =>
  !isLocalRoot.value && !!browser.value.location.bucket && !!s3Profile.value?.enabled && !s3Profile.value?.dataReadOnly
);
const localRoot = computed(() => workspace.localRootFor(props.pane.endpointRef));

const pathInput = ref(browser.value.location.prefix);
const editingPath = ref(false);
const breadcrumbsExpanded = ref(false);
const pathField = ref<HTMLInputElement>();

const rows = computed(() => fileListRows(browser.value.window));
const folders = computed(() => rows.value.filter(entry => entry.type === 'directory').length);
const cachedKeys = computed(() => new Set(rows.value.map(fileEntryKey)));
const outside = computed(() => browser.value.selected.filter(key => !cachedKeys.value.has(key)).length);
const loading = computed(() => browser.value.window.status === 'loading');
const segments = computed(() => pathSegments(browser.value.location.prefix));
const displayedSegments = computed(() => {
  const all = segments.value;
  if (breadcrumbsExpanded.value || all.length <= 4) {
    return {
      leading: all,
      collapsed: [] as typeof all,
      trailing: [] as typeof all,
    };
  }
  return {
    leading: all.slice(0, 1),
    collapsed: all.slice(1, -3),
    trailing: all.slice(-3),
  };
});
const rootLocation = computed(() => workspace.rootLocationFor(props.pane));
const atRoot = computed(() =>
  browser.value.location.bucket === rootLocation.value.bucket && browser.value.location.prefix === rootLocation.value.prefix
);
const navigationWidth = computed(() => (dual.value ? 28 : 18));

const targetSelectValue = computed(() => {
  if (props.pane.endpointRef.kind === 'connection') return `conn:${props.pane.endpointRef.connectionId}`;
  if (props.pane.endpointRef.kind === 'localRoot') return `local:${props.pane.endpointRef.rootId}`;
  return '';
});

const bucketChoices = computed(() => {
  if (!s3Profile.value) return [];
  return workspace.knownBuckets[s3Profile.value.id] || [];
});

watch(() => browser.value.location.prefix, prefix => {
  pathInput.value = prefix;
  breadcrumbsExpanded.value = false;
});

function switchTarget(value: string) {
  if (value.startsWith('conn:')) {
    workspace.openTarget({ kind: 'connection', connectionId: value.slice(5) });
  } else if (value.startsWith('local:')) {
    workspace.openTarget({ kind: 'localRoot', rootId: value.slice(6) });
  }
}

function goToPath() {
  const prefix = pathInput.value;
  workspace.navigate(props.pane, {
    bucket: browser.value.location.bucket,
    prefix: prefix && !prefix.endsWith('/') ? prefix + '/' : prefix,
  });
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
  if (isLocalRoot.value) {
    workspace.navigate(props.pane, { bucket: rootLocation.value.bucket, prefix });
    return;
  }
  const scope = s3Profile.value?.scopePolicy;
  const clamped = !browser.value.location.prefix || (scope?.kind === 'prefix' && prefix.length < scope.prefix.length);
  workspace.navigate(props.pane, clamped ? rootLocation.value : { bucket: browser.value.location.bucket, prefix });
}
</script>

<template>
  <section
    :id="'pane-' + pane.paneId"
    class="storage-pane"
    :class="{ 'dual-pane': dual }"
    :data-side="side"
    :data-pane-id="pane.paneId"
    :aria-label="sideLabel"
    :role="side === 'source' ? 'tabpanel' : 'region'"
    :aria-labelledby="side === 'source' ? 'tab-' + workspace.session.activeSourceTabId : undefined"
    @focusin="workspace.session.focusedSide = side"
    @pointerdown="workspace.session.focusedSide = side"
  >
    <header class="pane-toolbar" :class="{ 'single-toolbar': !dual }">
      <template v-if="dual">
        <span class="pane-role">{{ side === 'source' ? '源位置' : '目标位置' }}</span>
        <span class="connection-badge small">{{ workspace.endpointBadge(pane.endpointRef) }}</span>
        <strong v-if="side === 'source'" class="bv-truncate">{{ workspace.endpointLabel(pane.endpointRef) }}</strong>
        <select
          v-else
          :value="targetSelectValue"
          aria-label="目标存储"
          class="connection-select"
          @change="switchTarget(($event.target as HTMLSelectElement).value)"
        >
          <optgroup v-if="workspace.connections.length" label="S3 连接">
            <option
              v-for="item in workspace.connections"
              :key="item.id"
              :value="'conn:' + item.id"
              :disabled="!item.enabled"
            >
              {{ item.displayName }}{{ item.enabled ? '' : '（已停用）' }}
            </option>
          </optgroup>
          <optgroup v-if="workspace.localRoots.length" label="已登记本地目录">
            <option
              v-for="root in workspace.localRoots"
              :key="root.id"
              :value="'local:' + root.id"
              :disabled="!root.readable && !root.writable"
            >
              本地 · {{ root.label }}
            </option>
          </optgroup>
        </select>
        <span class="bv-spacer" />
      </template>

      <button
        v-if="!dual"
        class="bv-button square-button"
        :aria-label="sideLabel + (pane.treeHidden ? '显示目录导航' : '收起目录导航')"
        :aria-expanded="!pane.treeHidden"
        @click="pane.treeHidden = !pane.treeHidden"
      >
        <Folder :size="15" />
      </button>

      <div
        class="search-field"
        :class="{ 'has-remote-toggle': !isLocalRoot && !!browser.location.bucket }"
        :title="browser.searchMode === 'remote' ? '按回车在当前目录及子目录递归检索（单批最多扫描 5000 项）' : '实时筛选当前已加载列表'"
      >
        <Search :size="14" />
        <input
          v-model="browser.search"
          :aria-label="sideLabel + (browser.searchMode === 'remote' ? '远端检索关键字' : '搜索当前缓存')"
          :placeholder="browser.searchMode === 'remote' ? '输入关键字回车远端检索…' : (dual ? '筛选文件名…' : '搜索当前目录文件名…')"
          @keydown.enter.prevent="browser.searchMode === 'remote' && void workspace.runRemoteSearch(pane, false)"
        />
        <div
          v-if="!isLocalRoot && browser.location.bucket"
          class="bv-search-seg"
          role="group"
          :aria-label="sideLabel + '检索范围'"
        >
          <button
            type="button"
            :class="{ active: browser.searchMode !== 'remote' }"
            :aria-pressed="browser.searchMode !== 'remote'"
            @click.prevent="workspace.setSearchMode(pane, 'local')"
          >
            当前列表
          </button>
          <button
            type="button"
            :class="{ active: browser.searchMode === 'remote' }"
            :aria-pressed="browser.searchMode === 'remote'"
            @click.prevent="workspace.setSearchMode(pane, 'remote')"
          >
            远端检索
          </button>
        </div>
      </div>

      <button
        v-if="dual"
        class="bv-button square-button"
        :aria-label="sideLabel + (pane.treeHidden ? '显示目录导航' : '收起目录导航')"
        :aria-expanded="!pane.treeHidden"
        @click="pane.treeHidden = !pane.treeHidden"
      >
        <component :is="pane.treeHidden ? PanelLeftOpen : PanelLeftClose" :size="15" />
      </button>
      <button v-if="side === 'target'" class="bv-icon-button" aria-label="关闭目标存储" @click="workspace.closeTarget">
        <X :size="14" />
      </button>
      <WorkbenchActions v-if="!dual" />
    </header>

    <div v-if="browser.window.errorCode" class="inline-error" role="alert">
      <span>{{ workspace.describeBrowseError(browser.window.errorCode) }}</span>
      <button class="bv-text-button" @click="workspace.loadPage(pane, browser.window.retryDirection || 'reset')">重试</button>
    </div>

    <div class="storage-body">
      <ResizablePair
        :key="pane.treeHidden ? 'hidden' : 'visible'"
        :name="sideLabel + '目录与内容'"
        :first-size="pane.treeHidden ? 0 : navigationWidth"
        :first-min="pane.treeHidden ? 0 : dual ? 22 : 13"
        :first-max="pane.treeHidden ? 0 : dual ? 42 : 30"
      >
        <template #first>
          <NavigationTree v-if="!pane.treeHidden" :pane="pane" :side-label="sideLabel" />
        </template>
        <template #second>
          <div class="content-region">
            <div class="location-toolbar">
              <select
                v-if="s3Profile?.scopePolicy.kind === 'allAuthorizedBuckets'"
                class="connection-select"
                :aria-label="sideLabel + '选择 Bucket'"
                :value="browser.location.bucket"
                @change="workspace.navigate(pane, { bucket: ($event.target as HTMLSelectElement).value, prefix: '' })"
              >
                <option value="">全部已授权 Bucket</option>
                <option v-for="bucket in bucketChoices" :key="bucket" :value="bucket">{{ bucket }}</option>
              </select>

              <div class="history-buttons">
                <button class="bv-icon-button" :aria-label="sideLabel + '后退'" :disabled="browser.historyIndex === 0" @click="workspace.history(pane, -1)">
                  <ArrowLeft :size="13" />
                </button>
                <button class="bv-icon-button" :aria-label="sideLabel + '前进'" :disabled="browser.historyIndex >= browser.history.length - 1" @click="workspace.history(pane, 1)">
                  <ArrowRight :size="13" />
                </button>
                <button class="bv-icon-button" :aria-label="sideLabel + '刷新'" :disabled="loading" @click="workspace.loadPage(pane)">
                  <RefreshCw :size="13" :class="{ spinning: loading }" />
                </button>
              </div>

              <form v-if="editingPath" class="path-form" @submit.prevent="goToPath">
                <span class="bucket-label">{{ isLocalRoot ? (localRoot?.label || '') : browser.location.bucket }} /</span>
                <input
                  ref="pathField"
                  v-model="pathInput"
                  :aria-label="sideLabel + '目录路径'"
                  placeholder="根目录"
                  spellcheck="false"
                  @keydown.esc.stop="stopEditing"
                />
                <button class="bv-icon-button" type="submit" :aria-label="sideLabel + '跳转目录'">
                  <ArrowRight :size="13" />
                </button>
              </form>

              <nav v-else class="breadcrumbs" :aria-label="sideLabel + '目录位置'">
                <button v-if="!dual" class="crumb" @click="workspace.navigate(pane, rootLocation)">
                  <Home :size="14" />{{ workspace.endpointLabel(pane.endpointRef) }}
                </button>
                <span v-if="!dual" class="crumb-separator">/</span>
                <button
                  v-if="isLocalRoot"
                  class="crumb"
                  :class="{ current: !segments.length }"
                  @click="workspace.navigate(pane, rootLocation)"
                >
                  {{ localRoot?.label || '本地根目录' }}
                </button>
                <button
                  v-else
                  class="crumb"
                  :class="{ current: !segments.length }"
                  :disabled="s3Profile?.scopePolicy.kind === 'prefix' && !!s3Profile.scopePolicy.prefix"
                  @click="workspace.navigate(pane, { bucket: browser.location.bucket, prefix: '' })"
                >
                  {{ browser.location.bucket || '全部已授权 Bucket' }}
                </button>
                <template v-for="(segment, index) in displayedSegments.leading" :key="segment.prefix">
                  <span class="crumb-separator">/</span>
                  <button
                    class="crumb"
                    :class="{ current: !displayedSegments.collapsed.length && !displayedSegments.trailing.length && index === displayedSegments.leading.length - 1 }"
                    :disabled="!isLocalRoot && s3Profile?.scopePolicy.kind === 'prefix' && segment.prefix.length < s3Profile.scopePolicy.prefix.length"
                    @click="workspace.navigate(pane, { bucket: browser.location.bucket, prefix: segment.prefix })"
                  >
                    {{ segment.label }}
                  </button>
                </template>
                <template v-if="displayedSegments.collapsed.length">
                  <span class="crumb-separator">/</span>
                  <button
                    type="button"
                    class="crumb crumb-ellipsis"
                    :title="'展开折叠层级：' + displayedSegments.collapsed.map(s => s.label).join(' / ')"
                    aria-label="展开折叠路径层级"
                    @click="breadcrumbsExpanded = true"
                  >
                    …
                  </button>
                </template>
                <template v-for="(segment, index) in displayedSegments.trailing" :key="segment.prefix">
                  <span class="crumb-separator">/</span>
                  <button
                    class="crumb"
                    :class="{ current: index === displayedSegments.trailing.length - 1 }"
                    :disabled="!isLocalRoot && s3Profile?.scopePolicy.kind === 'prefix' && segment.prefix.length < s3Profile.scopePolicy.prefix.length"
                    @click="workspace.navigate(pane, { bucket: browser.location.bucket, prefix: segment.prefix })"
                  >
                    {{ segment.label }}
                  </button>
                </template>
              </nav>

              <button class="bv-icon-button parent-button" :aria-label="sideLabel + '上一级'" :disabled="atRoot" @click="up">
                <ArrowUp :size="13" />
              </button>
              <button
                :id="'edit-path-' + pane.paneId"
                class="bv-icon-button edit-path"
                :aria-label="sideLabel + '编辑目录路径'"
                :aria-expanded="editingPath"
                :disabled="!isLocalRoot && !browser.location.bucket"
                @click="editingPath ? stopEditing() : editPath()"
              >
                <Pencil :size="12" />
              </button>
              <span
                v-if="!isLocalRoot && s3Profile?.dataReadOnly"
                class="bv-conn-readonly-pill"
                title="当前连接处于只读保护模式，禁止上传、重命名或删除文件"
              >
                只读
              </span>
              <button
                type="button"
                class="bv-icon-button bv-bookmark-btn"
                :class="{ active: app.isPaneBookmarked(pane) }"
                :aria-label="sideLabel + (app.isPaneBookmarked(pane) ? '取消收藏当前路径' : '收藏当前路径')"
                :title="app.isPaneBookmarked(pane) ? '取消收藏当前路径' : '收藏到左侧常用路径书签'"
                :disabled="!isLocalRoot && !browser.location.bucket"
                @click="void app.togglePaneBookmark(pane)"
              >
                <Star :size="13" />
              </button>

              <button
                v-if="!isLocalRoot"
                class="bv-icon-button"
                :aria-label="sideLabel + '快捷上传文件'"
                :title="s3Profile?.dataReadOnly ? '数据只读连接禁止上传' : '上传本地文件到当前目录…'"
                :disabled="!canCreateS3Folder"
                @click="void app.triggerQuickUpload(pane, 'files')"
              >
                <Upload :size="13" />
              </button>

              <div v-if="!isLocalRoot" class="bv-split-action">
                <button
                  class="bv-icon-button"
                  :aria-label="sideLabel + '下载到默认目录'"
                  :title="
                    !browser.location.bucket
                      ? '请先进入具体 Bucket'
                      : app.defaultDownloadDir
                        ? `一键下载到默认目录：${app.defaultDownloadDir}`
                        : '一键下载到默认下载目录（首次点击将选择保存文件夹）'
                  "
                  :disabled="!browser.location.bucket"
                  @click="void app.triggerQuickDownload(pane, undefined, 'default')"
                >
                  <Download :size="13" />
                </button>
                <WorkbenchMenu
                  :label="sideLabel + '下载方式'"
                  :actions="[
                    {
                      label: app.defaultDownloadDir
                        ? `下载到默认目录（${app.defaultDownloadDir.split(/[\\\\/]/).filter(Boolean).pop() || app.defaultDownloadDir}）`
                        : '下载并设置默认目录…',
                      run: () => { void app.triggerQuickDownload(pane, undefined, 'default'); },
                      disabled: !browser.location.bucket,
                    },
                    {
                      label: '另存到指定目录…',
                      run: () => { void app.triggerQuickDownload(pane, undefined, 'pick'); },
                      disabled: !browser.location.bucket,
                    },
                    {
                      label: '更改默认下载目录…',
                      run: () => { void app.pickAndSaveDefaultDownloadDir(); },
                    },
                  ]"
                >
                  <button
                    type="button"
                    class="bv-icon-button bv-split-caret"
                    :aria-label="sideLabel + '下载方式'"
                    :disabled="!browser.location.bucket"
                  >
                    <ChevronDown :size="11" />
                  </button>
                </WorkbenchMenu>
              </div>

              <button
                v-if="!isLocalRoot"
                class="bv-icon-button"
                :aria-label="sideLabel + '新建文件夹'"
                :title="s3Profile?.dataReadOnly ? '数据只读连接禁止新建文件夹' : '新建文件夹'"
                :disabled="!canCreateS3Folder"
                @click="app.openCreateFolderModal(pane)"
              >
                <FolderPlus :size="13" />
              </button>

              <WorkbenchMenu
                :label="sideLabel + '更多操作'"
                :actions="[
                  { label: '刷新当前目录', run: () => void workspace.loadPage(pane) },
                  ...(!isLocalRoot ? [
                    { label: '上传文件到当前目录…', run: () => { void app.triggerQuickUpload(pane, 'files'); }, disabled: !canCreateS3Folder },
                    { label: '上传文件夹到当前目录…', run: () => { void app.triggerQuickUpload(pane, 'directory'); }, disabled: !canCreateS3Folder },
                    { label: '下载到默认目录', run: () => { void app.triggerQuickDownload(pane, undefined, 'default'); }, disabled: !browser.location.bucket },
                    { label: '另存到指定目录…', run: () => { void app.triggerQuickDownload(pane, undefined, 'pick'); }, disabled: !browser.location.bucket },
                    { label: '新建文件夹…', run: () => app.openCreateFolderModal(pane), disabled: !canCreateS3Folder },
                  ] : []),
                  { label: '清空当前选择', run: () => { browser.selected = []; } },
                ]"
              />
            </div>

            <div
              v-if="!isLocalRoot && browser.location.bucket && browser.searchMode === 'remote'"
              class="bv-remote-search-bar"
              data-testid="remote-search-bar"
              role="status"
            >
              <template v-if="browser.remoteSearch?.status === 'scanning'">
                <Loader2 :size="13" class="spinning" />
                <span>正在远端递归检索“{{ browser.remoteSearch.query }}”（已扫描 {{ browser.remoteSearch.scannedTotal }} 项）…</span>
                <button type="button" class="bv-text-button" @click="workspace.stopRemoteSearch(pane)">停止扫描</button>
              </template>
              <template v-else-if="browser.remoteSearch?.status === 'error'">
                <span>{{ browser.remoteSearch.error }}</span>
                <button type="button" class="bv-text-button" @click="void workspace.runRemoteSearch(pane, false)">重试</button>
              </template>
              <template v-else-if="browser.remoteSearch?.status === 'done'">
                <span>
                  远端检索“{{ browser.remoteSearch.query }}”：已扫描 {{ browser.remoteSearch.scannedTotal }} 个对象，匹配 {{ browser.remoteSearch.entries.length }} 项
                </span>
                <button
                  v-if="browser.remoteSearch.nextCursor"
                  type="button"
                  class="bv-button soft"
                  style="height: 24px; padding: 0 8px; font-size: 11px;"
                  @click="void workspace.runRemoteSearch(pane, true)"
                >
                  继续扫描下一批
                </button>
                <button
                  type="button"
                  class="bv-text-button"
                  @click="void workspace.runRemoteSearch(pane, false)"
                >
                  重新检索
                </button>
              </template>
              <template v-else>
                <span>远端检索模式：输入关键字后点击检索或按回车（单批最多扫描 5000 个对象）</span>
                <button
                  type="button"
                  class="bv-button soft"
                  style="height: 24px; padding: 0 8px; font-size: 11px;"
                  :disabled="!browser.search.trim()"
                  @click="void workspace.runRemoteSearch(pane, false)"
                >
                  开始检索
                </button>
              </template>
              <span class="bv-spacer" />
              <button type="button" class="bv-text-button" @click="workspace.resetRemoteSearch(pane, true)">
                返回当前列表
              </button>
            </div>

            <FileContentView :pane="pane" :side-label="sideLabel" />
          </div>
        </template>
      </ResizablePair>
    </div>

    <footer class="pane-footer">
      <span class="entry-count"><Folder :size="12" />{{ folders }} 个目录</span>
      <span class="entry-count"><File :size="12" />{{ rows.length - folders }} 个文件</span>
      <span class="selection-count" aria-live="polite">
        已选 {{ browser.selected.length }}<span v-if="outside"> · 其他页 {{ outside }}</span>
      </span>
      <span class="bv-spacer" />
      <span v-if="!dual" class="endpoint-label">
        <component :is="isLocalRoot ? HardDrive : Cloud" :size="13" />
        {{ isLocalRoot ? (localRoot?.path || '本地目录') : (s3Profile?.publicConfig.endpoint || '') }}
      </span>
      <span
        class="cache-count"
        :title="nextFileCursor(browser.window) ? '当前目录包含更多项目，可点击下一批继续浏览' : '已加载当前目录条目'"
      >
        已加载 {{ rows.length }} 项
      </span>
      <button v-if="loading" class="bv-text-button" @click="workspace.cancel(pane)">取消读取</button>
      <button class="pagination-button" :disabled="loading || !previousFileCursor(browser.window)" @click="workspace.loadPage(pane, 'previous')">上一批</button>
      <button class="pagination-button" :disabled="loading || !nextFileCursor(browser.window)" @click="workspace.loadPage(pane, 'next')">下一批</button>
    </footer>
  </section>
</template>
