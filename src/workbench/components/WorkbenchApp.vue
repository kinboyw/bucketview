<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowLeftRight, ChevronRight, Folder, FolderOpen, FolderPlus, GitCompareArrows, HardDrive, Lock, Moon, Palette, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Settings, Star, Sun, Trash2, X } from '@lucide/vue';
import type { ConnectionGroupEntry } from '../../../electron/common/storage-workbench/connection-ipc';
import type { MountEntryView } from '../../../electron/common/storage-workbench/mount-ipc';
import type { S3StorageConnection } from '../../common/storage-connection';
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useSettingStore } from '../../store/setting';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { GROUP_COLOR_OPTIONS, groupColorHex, useWorkbenchApp } from '../workbench-app';
import ResizablePair from './ResizablePair.vue';
import StorageView from './StorageView.vue';
import WorkbenchActions from './WorkbenchActions.vue';
import MiniTransferBar from './MiniTransferBar.vue';
import WorkbenchContextMenu from './WorkbenchContextMenu.vue';
import type { ContextAction } from './WorkbenchContextMenu.vue';

const TransferCenterView = defineAsyncComponent(() => import('./TransferCenterView.vue'));
const MountCenterView = defineAsyncComponent(() => import('./MountCenterView.vue'));
const QuickTransferPreflightDrawer = defineAsyncComponent(() => import('./QuickTransferPreflightDrawer.vue'));
const SettingsDialog = defineAsyncComponent(() => import('./SettingsDialog.vue'));
const WorkbenchModals = defineAsyncComponent(() => import('./WorkbenchModals.vue'));

const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();
const settingStore = useSettingStore();

const SIDEBAR_COLLAPSED_WIDTH = 60;
const SIDEBAR_COLLAPSE_SNAP_WIDTH = 96;
const SIDEBAR_EXPAND_SNAP_WIDTH = 112;
const MAIN_STAGE_MIN_WIDTH = 460;

function clampSidebarSettingWidth(raw: unknown): number {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return SIDEBAR_DEFAULT_WIDTH;
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(numeric)));
}

function readInitialSidebarWidth(): number {
  const storeVal = (settingStore as unknown as { sidebarWidth?: unknown }).sidebarWidth;
  if (Number.isFinite(Number(storeVal)) && Number(storeVal) > 0) {
    return clampSidebarSettingWidth(storeVal);
  }
  try {
    const raw = localStorage.getItem('setting');
    if (raw) {
      const parsed = JSON.parse(raw) as { sidebarWidth?: unknown };
      if (Number.isFinite(Number(parsed?.sidebarWidth)) && Number(parsed?.sidebarWidth) > 0) {
        return clampSidebarSettingWidth(parsed.sidebarWidth);
      }
    }
  } catch {}
  return SIDEBAR_DEFAULT_WIDTH;
}

const sidebarCollapsed = ref(false);
const isResizingSidebar = ref(false);
const sidebarWidth = ref<number>(readInitialSidebarWidth());
const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1280);
const maxSidebarWidth = computed(() =>
  Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, viewportWidth.value - MAIN_STAGE_MIN_WIDTH)),
);
const effectiveSidebarWidth = computed(() =>
  Math.max(SIDEBAR_MIN_WIDTH, Math.min(maxSidebarWidth.value, sidebarWidth.value)),
);
const sidebarInlineStyle = computed(() =>
  sidebarCollapsed.value ? undefined : { width: `${effectiveSidebarWidth.value}px` },
);
let stopActiveSidebarResize: (() => void) | null = null;

function persistSidebarWidth(nextWidth: number): void {
  const clamped = clampSidebarSettingWidth(nextWidth);
  sidebarWidth.value = clamped;
  try {
    if (typeof settingStore.setSidebarWidth === 'function') {
      settingStore.setSidebarWidth(clamped);
    } else {
      (settingStore as unknown as Record<string, unknown>).sidebarWidth = clamped;
    }
  } catch {}
  try {
    const raw = localStorage.getItem('setting');
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (parsed.sidebarWidth !== clamped) {
      parsed.sidebarWidth = clamped;
      localStorage.setItem('setting', JSON.stringify(parsed));
    }
  } catch {}
}

watch(
  () => (settingStore as unknown as { sidebarWidth?: unknown }).sidebarWidth,
  nextVal => {
    if (!isResizingSidebar.value && Number.isFinite(Number(nextVal)) && Number(nextVal) > 0) {
      sidebarWidth.value = clampSidebarSettingWidth(nextVal);
    }
  },
);

function updateViewportWidth(): void {
  if (typeof window !== 'undefined') {
    viewportWidth.value = window.innerWidth;
  }
}

function onSidebarResizeStart(event: PointerEvent): void {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  stopActiveSidebarResize?.();

  updateViewportWidth();
  const handle = event.currentTarget as HTMLElement | null;
  const pointerId = event.pointerId;
  const startX = event.clientX;
  const preDragExpandedWidth = effectiveSidebarWidth.value;
  const startWidth = sidebarCollapsed.value ? SIDEBAR_COLLAPSED_WIDTH : preDragExpandedWidth;

  try {
    handle?.setPointerCapture(pointerId);
  } catch {}

  isResizingSidebar.value = true;
  let pendingFrame: number | null = null;
  let latestClientX = startX;

  const applyWidthAt = (clientX: number) => {
    const rawWidth = startWidth + (clientX - startX);
    if (rawWidth < SIDEBAR_COLLAPSE_SNAP_WIDTH) {
      sidebarCollapsed.value = true;
      sidebarWidth.value = preDragExpandedWidth;
      return;
    }
    if (sidebarCollapsed.value && rawWidth < SIDEBAR_EXPAND_SNAP_WIDTH) {
      return;
    }
    sidebarCollapsed.value = false;
    sidebarWidth.value = Math.max(
      SIDEBAR_MIN_WIDTH,
      Math.min(maxSidebarWidth.value, Math.round(rawWidth)),
    );
  };

  const onPointerMove = (moveEvent: PointerEvent) => {
    latestClientX = moveEvent.clientX;
    if (pendingFrame !== null) return;
    pendingFrame = window.requestAnimationFrame(() => {
      pendingFrame = null;
      applyWidthAt(latestClientX);
    });
  };

  const cleanup = (finalClientX?: number) => {
    if (pendingFrame !== null) {
      window.cancelAnimationFrame(pendingFrame);
      pendingFrame = null;
    }
    if (typeof finalClientX === 'number') {
      applyWidthAt(finalClientX);
    }
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    try {
      if (handle?.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
    } catch {}
    isResizingSidebar.value = false;
    persistSidebarWidth(sidebarWidth.value);
    if (stopActiveSidebarResize === stopHandle) {
      stopActiveSidebarResize = null;
    }
  };

  const onPointerEnd = (endEvent: PointerEvent) => {
    cleanup(endEvent.clientX);
  };

  const stopHandle = () => cleanup();
  stopActiveSidebarResize = stopHandle;
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
}

function resetSidebarWidth(): void {
  stopActiveSidebarResize?.();
  sidebarCollapsed.value = false;
  persistSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
}

function onSidebarResizeKeydown(event: KeyboardEvent): void {
  const step = event.shiftKey ? 24 : 12;
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (sidebarCollapsed.value) {
      sidebarCollapsed.value = false;
    } else {
      persistSidebarWidth(Math.min(maxSidebarWidth.value, effectiveSidebarWidth.value + step));
    }
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (!sidebarCollapsed.value) {
      if (event.shiftKey && effectiveSidebarWidth.value <= SIDEBAR_MIN_WIDTH) {
        sidebarCollapsed.value = true;
      } else {
        persistSidebarWidth(Math.max(SIDEBAR_MIN_WIDTH, effectiveSidebarWidth.value - step));
      }
    }
  } else if (event.key === 'Home') {
    event.preventDefault();
    sidebarCollapsed.value = false;
    persistSidebarWidth(SIDEBAR_MIN_WIDTH);
  } else if (event.key === 'End') {
    event.preventDefault();
    sidebarCollapsed.value = false;
    persistSidebarWidth(maxSidebarWidth.value);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    sidebarCollapsed.value = !sidebarCollapsed.value;
  }
}

const dragOverGroup = ref<string | null>(null);
const draggingConnection = ref<{ id: string; revision: string } | null>(null);
const tabMenuScope = computed(() => [
  workspace.session.activeSourceTabId,
  ...workspace.session.sourceTabs.map(tab => tab.tabId),
  app.section,
  app.transferTab,
  app.settingsOpen,
]);

const connectionGroups = computed<ConnectionGroupEntry[]>(() => {
  const map = new Map<string, ConnectionGroupEntry>();
  for (const g of app.connectionGroups) map.set(g.name, g);
  if (!map.has('默认分组')) map.set('默认分组', { name: '默认分组', colorId: 'slate', order: 0 });
  for (const conn of workspace.connections) {
    const name = conn.group || '默认分组';
    if (!map.has(name)) {
      map.set(name, { name, colorId: 'blue', order: map.size });
    }
  }
  return [...map.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
});

const connectionsByGroup = computed(() => {
  const map = new Map<string, S3StorageConnection[]>();
  for (const conn of workspace.connections) {
    const groupName = conn.group || '默认分组';
    const bucket = map.get(groupName);
    if (bucket) bucket.push(conn);
    else map.set(groupName, [conn]);
  }
  return map;
});

const activeMountByConnection = computed(() => {
  const map = new Map<string, MountEntryView>();
  for (const m of app.mounts) {
    if ((m.status === 'mounted' || m.status === 'mounting') && !map.has(m.config.connectionId)) {
      map.set(m.config.connectionId, m);
    }
  }
  return map;
});

const settingsActivated = ref(false);
watch(
  () => app.settingsOpen || !!app.settingsConnectionId || !!app.settingsManagerTab,
  shouldLoad => {
    if (shouldLoad) settingsActivated.value = true;
  },
  { immediate: true },
);

const modalsActivated = ref(false);
watch(
  () =>
    app.confirmOpen ||
    app.legacyModalOpen ||
    app.groupModal.open ||
    app.createFolderModal.open ||
    app.deleteModal.open ||
    app.shareModal.open ||
    app.objectDetailModal.open ||
    app.renameModal.open,
  shouldLoad => {
    if (shouldLoad) modalsActivated.value = true;
  },
  { immediate: true },
);

function toggleTheme() {
  const next = settingStore.themeMode === 'dark' ? 'light' : 'dark';
  settingStore.setThemeMode(next);
  document.documentElement.setAttribute('data-theme', next);
}

async function moveTab(event: KeyboardEvent, index: number) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const tabs = workspace.session.sourceTabs;
  if (!tabs.length) return;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  workspace.activate(tabs[next].tabId);
  await nextTick();
  document.getElementById('tab-' + tabs[next].tabId)?.focus();
}

function tabActions(tabId: string): ContextAction[] {
  const tabs = workspace.session.sourceTabs;
  const index = tabs.findIndex(tab => tab.tabId === tabId);
  const close = async (ids: string[]) => {
    for (const id of ids) workspace.closeTab(id);
    await nextTick();
    (document.getElementById('tab-' + workspace.session.activeSourceTabId) || document.querySelector<HTMLElement>('.connection-main'))?.focus();
  };
  return [
    { label: '关闭当前标签', icon: X, run: () => { void close([tabId]); } },
    { label: '关闭其他标签', icon: X, run: () => { void close(tabs.filter(tab => tab.tabId !== tabId).map(tab => tab.tabId)); }, disabled: tabs.length < 2 },
    { label: '关闭右侧标签', icon: X, run: () => { void close(tabs.slice(index + 1).map(tab => tab.tabId)); }, disabled: index === tabs.length - 1 },
    { label: '关闭全部源标签', icon: X, run: () => { void close(tabs.map(tab => tab.tabId)); }, separator: true },
  ];
}

function connectionActions(item: S3StorageConnection): ContextAction[] {
  const currentGroup = item.group || '默认分组';
  const moveTargets: ContextAction[] = connectionGroups.value.map(g => ({
    label: g.name === currentGroup ? `${g.name}（当前）` : g.name,
    colorSwatch: groupColorHex(g.colorId),
    disabled: g.name === currentGroup,
    run: () => {
      void app.setConnectionGroup({
        connectionId: item.id,
        expectedRevision: item.revision,
        group: g.name,
      });
    },
  }));
  moveTargets.push({
    label: '新建分组并移入…',
    icon: FolderPlus,
    separator: true,
    run: () => {
      app.openGroupModal({
        mode: 'create',
        targetConnectionId: item.id,
        targetConnectionRevision: item.revision,
      });
    },
  });
  const activeMount = app.activeMountForConnection(item.id);
  return [
    { label: '在新源标签打开', icon: Plus, run: () => { workspace.openSourceConnection(item.id); app.section = 'files'; }, disabled: !item.enabled },
    { label: '编辑连接配置', icon: Settings, run: () => { app.settingsConnectionId = item.id; } },
    ...(activeMount
      ? [
          {
            label: `打开磁盘目录 (${activeMount.config.mountPoint})`,
            icon: FolderOpen,
            separator: true,
            run: () => { void app.openMountInExplorer(activeMount.config.id); },
          },
          {
            label: `安全卸载 (${activeMount.config.mountPoint})`,
            icon: HardDrive,
            run: () => { void app.unmountFromSidebar(activeMount); },
          },
        ]
      : [
          {
            label: '配置本地磁盘挂载…',
            icon: HardDrive,
            separator: true,
            run: () => app.openMountSettings({ connectionId: item.id }),
          },
        ]),
    { label: '添加到分组', icon: Folder, separator: true, children: moveTargets },
  ];
}

function groupHeaderActions(group: ConnectionGroupEntry): ContextAction[] {
  const paletteActions: ContextAction[] = GROUP_COLOR_OPTIONS.map(color => ({
    label: color.id === group.colorId ? `${color.label}（当前）` : color.label,
    colorSwatch: color.hex,
    disabled: color.id === group.colorId,
    run: () => {
      void app.upsertConnectionGroup({ name: group.name, colorId: color.id, order: group.order });
    },
  }));
  const actions: ContextAction[] = [
    { label: '新建空分组…', icon: FolderPlus, run: () => app.openGroupModal({ mode: 'create' }) },
    { label: '切换分组主题色', icon: Palette, children: paletteActions },
  ];
  if (group.name !== '默认分组') {
    actions.push({
      label: '重命名分组…',
      icon: Pencil,
      separator: true,
      run: () => app.openGroupModal({ mode: 'rename', previousName: group.name, name: group.name, colorId: group.colorId }),
    });
    actions.push({
      label: '删除此分组',
      icon: Trash2,
      danger: true,
      run: () => app.confirmAction(
        `删除分组「${group.name}」？`,
        '该分组内的所有连接将保留并自动移回「默认分组」，不会修改端点或凭据。',
        () => { void app.deleteConnectionGroup(group.name); },
      ),
    });
  }
  return actions;
}

function onConnectionDragStart(event: DragEvent, item: S3StorageConnection): void {
  draggingConnection.value = { id: item.id, revision: item.revision };
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-bv-connection-id', item.id);
    event.dataTransfer.setData('text/plain', item.displayName);
  }
}

function onConnectionDragEnd(): void {
  draggingConnection.value = null;
  dragOverGroup.value = null;
}

function onGroupDragOver(event: DragEvent, groupName: string): void {
  const isConnDrag = !!draggingConnection.value
    || Array.from(event.dataTransfer?.types || []).includes('application/x-bv-connection-id');
  if (!isConnDrag) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  dragOverGroup.value = groupName;
}

function onGroupDragLeave(event: DragEvent, groupName: string): void {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  if (dragOverGroup.value === groupName) dragOverGroup.value = null;
}

async function onGroupDrop(event: DragEvent, groupName: string): Promise<void> {
  dragOverGroup.value = null;
  const connId = draggingConnection.value?.id || event.dataTransfer?.getData('application/x-bv-connection-id');
  draggingConnection.value = null;
  if (!connId) return;
  event.preventDefault();
  const item = workspace.connections.find(c => c.id === connId);
  if (!item || (item.group || '默认分组') === groupName) return;
  await app.setConnectionGroup({
    connectionId: item.id,
    expectedRevision: item.revision,
    group: groupName,
  });
}

onMounted(async () => {
  updateViewportWidth();
  window.addEventListener('resize', updateViewportWidth);
  await app.refreshAll();
  app.startRunSubscription();
  if (!workspace.session.sourceTabs.length) {
    if (workspace.enabledConnections[0]) {
      workspace.openSourceConnection(workspace.enabledConnections[0].id);
    } else if (workspace.localRoots[0]) {
      workspace.openSourceLocalRoot(workspace.localRoots[0].id);
    }
  }
});

onUnmounted(() => {
  stopActiveSidebarResize?.();
  window.removeEventListener('resize', updateViewportWidth);
  app.stopRunSubscription();
  workspace.dispose();
});
</script>

<template>
  <div
    class="workbench-shell"
    :class="{ 'is-resizing-sidebar': isResizingSidebar }"
    :data-theme="settingStore.themeMode"
  >
    <div class="application-body">
      <aside
        class="connection-sidebar"
        :class="{ collapsed: sidebarCollapsed, resizing: isResizingSidebar }"
        :style="sidebarInlineStyle"
        aria-label="连接侧栏"
      >
        <nav class="app-navigation" aria-label="工作台导航">
          <button
            class="sidebar-action"
            :class="{ active: app.section === 'files' }"
            :aria-current="app.section === 'files' ? 'page' : undefined"
            title="文件浏览"
            @click="app.section = 'files'"
          >
            <Folder :size="15" /><span>文件浏览</span>
          </button>
          <button
            class="sidebar-action"
            data-testid="nav-transfer-center"
            :class="{ active: app.section === 'copy' }"
            :aria-current="app.section === 'copy' ? 'page' : undefined"
            title="传输中心"
            @click="app.openTransferCenter({ tab: 'runs' })"
          >
            <ArrowLeftRight :size="15" />
            <span>传输中心</span>
            <small v-if="app.activeRunCount > 0" class="bv-nav-count-pill">{{ app.activeRunCount }}</small>
          </button>
          <button
            class="sidebar-action"
            data-testid="nav-mount-center"
            :class="{ active: app.section === 'mounts' }"
            :aria-current="app.section === 'mounts' ? 'page' : undefined"
            title="磁盘挂载"
            @click="app.openMountSettings()"
          >
            <HardDrive :size="15" />
            <span>磁盘挂载</span>
            <small v-if="app.activeMountCount > 0" class="bv-nav-count-pill is-ok">{{ app.activeMountCount }}</small>
          </button>
        </nav>

        <div class="connection-groups">
          <div class="connection-groups-toolbar">
            <span>连接分组</span>
            <button
              type="button"
              class="bv-icon-button"
              title="新建连接分组"
              aria-label="新建连接分组"
              @click="app.openGroupModal({ mode: 'create' })"
            >
              <FolderPlus :size="13" />
            </button>
          </div>
          <section
            v-for="group in connectionGroups"
            :key="group.name"
            class="connection-group"
            :class="{ 'bv-group-drop-target': dragOverGroup === group.name }"
            :data-group-color="group.colorId"
            :aria-label="group.name"
            @dragover="onGroupDragOver($event, group.name)"
            @dragleave="onGroupDragLeave($event, group.name)"
            @drop="void onGroupDrop($event, group.name)"
          >
            <WorkbenchContextMenu
              :title="group.name"
              :actions="groupHeaderActions(group)"
              :scope="[group.name, group.colorId, app.connectionGroups.length]"
            >
              <div class="section-label group-header" data-context-target tabindex="-1">
                <span class="group-title-wrap">
                  <span class="bv-color-dot group-color-dot" />
                  <span class="bv-truncate">{{ group.name }}</span>
                </span>
                <span class="group-count">{{ (connectionsByGroup.get(group.name) || []).length }}</span>
              </div>
            </WorkbenchContextMenu>
            <WorkbenchContextMenu
              v-for="item in connectionsByGroup.get(group.name) || []"
              :key="item.id"
              :title="item.displayName"
              :actions="connectionActions(item)"
              :scope="[item.revision, item.group, connectionGroups.length, app.section, app.settingsOpen, app.activeMountCount]"
            >
              <div
                class="connection-item"
                draggable="true"
                data-context-target
                tabindex="-1"
                :class="{ active: workspace.source?.endpointRef.kind === 'connection' && workspace.source.endpointRef.connectionId === item.id }"
                @dragstart="onConnectionDragStart($event, item)"
                @dragend="onConnectionDragEnd"
              >
                <button
                  class="connection-main"
                  :aria-label="'选择连接 ' + item.displayName"
                  :title="item.displayName"
                  @click="workspace.selectConnection(item.id); app.section = 'files'"
                >
                  <span class="connection-badge">{{ item.displayName.slice(0, 1).toUpperCase() || 'S' }}</span>
                  <strong>{{ item.displayName }}</strong>
                  <span
                    v-if="item.dataReadOnly"
                    class="bv-conn-readonly-pill"
                    title="只读连接：禁止上传、重命名或删除对象"
                  >
                    只读
                  </span>
                  <span
                    v-else-if="item.configLocked"
                    class="bv-conn-lock-icon"
                    title="连接配置防误改锁已启用（不影响正常文件读写）"
                  >
                    <Lock :size="11" />
                  </span>
                </button>
                <button
                  v-if="activeMountByConnection.get(item.id)"
                  type="button"
                  class="bv-conn-mount-pill"
                  :title="`已挂载到本地 ${activeMountByConnection.get(item.id)!.config.mountPoint} · 点击打开磁盘目录`"
                  :aria-label="`打开挂载盘 ${activeMountByConnection.get(item.id)!.config.mountPoint}`"
                  @click.stop="void app.openMountInExplorer(activeMountByConnection.get(item.id)!.config.id)"
                >
                  {{ activeMountByConnection.get(item.id)!.config.mountPoint }}
                </button>
                <button
                  class="bv-icon-button new-tab"
                  :aria-label="'新建源标签 ' + item.displayName"
                  @click="workspace.openSourceConnection(item.id); app.section = 'files'"
                >
                  <Plus :size="13" />
                </button>
              </div>
            </WorkbenchContextMenu>
          </section>

          <section v-if="workspace.localRoots.length" class="connection-group" aria-label="本地目录">
            <div class="section-label">本地目录</div>
            <div
              v-for="root in workspace.localRoots"
              :key="root.id"
              class="connection-item"
              :class="{ active: workspace.source?.endpointRef.kind === 'localRoot' && workspace.source.endpointRef.rootId === root.id }"
            >
              <button
                class="connection-main"
                :aria-label="'选择本地目录 ' + root.label"
                :title="root.path"
                @click="workspace.selectLocalRoot(root.id); app.section = 'files'"
              >
                <span class="connection-badge"><HardDrive :size="13" /></span>
                <strong>{{ root.label }}</strong>
              </button>
              <button
                class="bv-icon-button new-tab"
                :aria-label="'新建本地标签 ' + root.label"
                @click="workspace.openSourceLocalRoot(root.id); app.section = 'files'"
              >
                <Plus :size="13" />
              </button>
            </div>
          </section>

          <section v-if="app.visibleBookmarks.length" class="connection-group bv-bookmarks-section" aria-label="常用路径书签">
            <div class="section-label">
              <span>常用路径书签</span>
              <span class="group-count">{{ app.visibleBookmarks.length }}</span>
            </div>
            <div
              v-for="bm in app.visibleBookmarks"
              :key="bm.id"
              class="connection-item bv-bookmark-item"
            >
              <button
                type="button"
                class="connection-main"
                :aria-label="'打开书签 ' + bm.label"
                :title="`${app.bookmarkTargetLabel(bm)} · ${bm.label}`"
                @click="app.openBookmark(bm)"
              >
                <span class="connection-badge small bv-bookmark-badge"><Star :size="11" /></span>
                <span class="bv-bookmark-texts bv-truncate">
                  <strong>{{ bm.label }}</strong>
                  <small class="bv-truncate">{{ app.bookmarkTargetLabel(bm) }}</small>
                </span>
              </button>
              <button
                type="button"
                class="bv-icon-button new-tab"
                :aria-label="'移除书签 ' + bm.label"
                title="移除书签"
                @click="void app.removeBookmark(bm.id)"
              >
                <X :size="12" />
              </button>
            </div>
          </section>
        </div>

        <div class="sidebar-footer">
          <div class="sidebar-tools">
            <button class="bv-icon-button" aria-label="配置中心" title="配置中心" @click="app.settingsOpen = true">
              <Settings :size="15" />
            </button>
            <button
              class="bv-icon-button"
              :aria-label="settingStore.themeMode === 'dark' ? '切换浅色外观' : '切换深色外观'"
              @click="toggleTheme"
            >
              <component :is="settingStore.themeMode === 'dark' ? Sun : Moon" :size="15" />
            </button>
            <button
              class="bv-icon-button"
              :aria-label="sidebarCollapsed ? '展开连接侧栏' : '收起连接侧栏'"
              :aria-expanded="!sidebarCollapsed"
              @click="sidebarCollapsed = !sidebarCollapsed"
            >
              <component :is="sidebarCollapsed ? PanelLeftOpen : PanelLeftClose" :size="15" />
            </button>
          </div>
        </div>
      </aside>

      <div
        class="sidebar-resize-handle"
        :class="{ active: isResizingSidebar }"
        data-testid="sidebar-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整连接侧栏宽度"
        :aria-valuemin="SIDEBAR_MIN_WIDTH"
        :aria-valuemax="maxSidebarWidth"
        :aria-valuenow="sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH : effectiveSidebarWidth"
        tabindex="0"
        title="拖拽调整侧栏宽度（双击恢复默认宽度）"
        @pointerdown="onSidebarResizeStart"
        @dblclick="resetSidebarWidth"
        @keydown="onSidebarResizeKeydown"
      />

      <main class="workbench-main">
        <div v-if="workspace.notice" class="inline-error workbench-notice" role="status">
          <span>{{ workspace.notice }}</span>
          <button class="bv-text-button" @click="workspace.notice = ''">关闭</button>
        </div>

        <div v-show="app.section === 'files'" class="file-workbench">
          <div class="source-tabs-bar">
            <div class="source-tabs" role="tablist" aria-label="源存储标签页">
              <WorkbenchContextMenu
                v-for="(tab, index) in workspace.session.sourceTabs"
                :key="tab.tabId"
                :title="tab.label"
                :actions="tabActions(tab.tabId)"
                :scope="tabMenuScope"
              >
                <div class="source-tab" data-context-target :class="{ active: tab.tabId === workspace.session.activeSourceTabId }">
                  <button
                    :id="'tab-' + tab.tabId"
                    role="tab"
                    :aria-selected="tab.tabId === workspace.session.activeSourceTabId"
                    :aria-controls="'pane-' + tab.paneId"
                    :tabindex="tab.tabId === workspace.session.activeSourceTabId ? 0 : -1"
                    @click="workspace.activate(tab.tabId)"
                    @keydown="moveTab($event, index)"
                  >
                    <span class="connection-badge small">{{ workspace.endpointBadge(tab.endpointRef) }}</span>
                    <span class="bv-truncate">{{ tab.label }}</span>
                  </button>
                  <button class="bv-icon-button tab-close" :aria-label="'关闭 ' + tab.label" @click="workspace.closeTab(tab.tabId)">
                    <X :size="12" />
                  </button>
                </div>
              </WorkbenchContextMenu>
            </div>
            <button
              v-if="workspace.source"
              class="bv-icon-button add-tab"
              aria-label="以当前存储新建标签页"
              @click="workspace.source.endpointRef.kind === 'connection'
                ? workspace.openSourceConnection(workspace.source.endpointRef.connectionId)
                : workspace.source.endpointRef.kind === 'localRoot' && workspace.openSourceLocalRoot(workspace.source.endpointRef.rootId)"
            >
              <Plus :size="15" />
            </button>
          </div>

          <header v-if="workspace.target" class="workspace-toolbar">
            <span class="workspace-description">左侧源视图 · 右侧目标视图 · 双端独立浏览</span>
            <WorkbenchActions />
          </header>

          <div
            v-if="workspace.source && workspace.target"
            class="bv-compare-bar"
            data-testid="dual-compare-bar"
            role="toolbar"
            aria-label="双栏目录差异对比"
          >
            <button
              type="button"
              class="bv-compare-toggle"
              :class="{ active: app.compareMode }"
              :aria-pressed="app.compareMode"
              @click="app.compareMode = !app.compareMode; if (!app.compareMode) app.compareFilter = 'all'"
            >
              <GitCompareArrows :size="13" />
              <span>对比差异</span>
            </button>

            <template v-if="app.compareMode">
              <div class="bv-compare-pills" role="group" aria-label="差异筛选">
                <button
                  type="button"
                  class="bv-compare-pill"
                  :class="{ active: app.compareFilter === 'all' }"
                  @click="app.compareFilter = 'all'"
                >
                  全部 ({{ app.dualPaneDiffSummary.totalCount }})
                </button>
                <button
                  type="button"
                  class="bv-compare-pill"
                  :class="{ active: app.compareFilter === 'onlySource' }"
                  @click="app.compareFilter = 'onlySource'"
                >
                  仅源端 ({{ app.dualPaneDiffSummary.onlySourceCount }})
                </button>
                <button
                  type="button"
                  class="bv-compare-pill"
                  :class="{ active: app.compareFilter === 'different' }"
                  @click="app.compareFilter = 'different'"
                >
                  内容有差异 ({{ app.dualPaneDiffSummary.differentCount }})
                </button>
              </div>
              <button
                type="button"
                class="bv-text-button"
                :disabled="app.dualPaneDiffSummary.onlySourceCount + app.dualPaneDiffSummary.differentCount === 0"
                @click="app.selectDiffEntriesInSource()"
              >
                勾选差异项
              </button>
              <button
                type="button"
                class="bv-button soft"
                style="height: 26px; padding: 0 10px; font-size: 11px;"
                :disabled="app.dualPaneDiffSummary.onlySourceCount + app.dualPaneDiffSummary.differentCount === 0"
                @click="void app.syncDiffEntriesToTarget()"
              >
                同步差异到目标
              </button>
            </template>

            <span class="bv-spacer" />
            <span class="bv-compare-hint">支持将一侧文件直接拖拽至另一侧目录投放</span>
          </div>

          <div class="storage-workspace">
            <ResizablePair v-if="workspace.target" name="源与目标存储">
              <template #first>
                <StorageView v-if="workspace.source" :key="workspace.source.paneId" :pane="workspace.source" side="source" />
                <div v-else class="bv-empty-state">请从左侧连接或本地目录打开源视图</div>
              </template>
              <template #second>
                <StorageView :key="workspace.target.paneId" :pane="workspace.target" side="target" />
              </template>
            </ResizablePair>
            <StorageView v-else-if="workspace.source" :key="workspace.source.paneId" :pane="workspace.source" side="source" />
            <div v-else class="bv-empty-state">
              <p>暂无已打开的存储视图。</p>
              <div class="wb-actions" style="justify-content: center; margin-top: 12px;">
                <button class="bv-button primary" @click="app.settingsOpen = true">前往配置中心添加 S3 连接或本地目录</button>
              </div>
            </div>
          </div>

          <footer v-if="workspace.source && workspace.target" class="copy-direction">
            <span>复制方向</span>
            <span>{{ workspace.endpointLabel(workspace.source.endpointRef) }}</span>
            <ChevronRight :size="14" />
            <span>{{ workspace.endpointLabel(workspace.target.endpointRef) }}</span>
            <span v-if="workspace.source.browserState?.selected.length" class="wb-status" style="margin-left: 6px;">
              已选择 {{ workspace.source.browserState.selected.length }} 项
            </span>
            <span class="bv-spacer" />
            <button class="bv-button primary" @click="app.copyFromPane(workspace.source)">创建复制任务</button>
          </footer>
          <MiniTransferBar />
        </div>

        <TransferCenterView v-if="app.section === 'copy'" />
        <MountCenterView v-else-if="app.section === 'mounts'" />
      </main>
    </div>

    <QuickTransferPreflightDrawer v-if="app.quickPreflightOpen" />
    <SettingsDialog v-if="settingsActivated" />
    <WorkbenchModals v-if="modalsActivated" />
    <div
      v-if="app.toast.open"
      class="bv-toast"
      :class="'bv-toast-' + app.toast.kind"
      role="status"
      aria-live="polite"
    >
      <span>{{ app.toast.message }}</span>
      <button type="button" class="bv-text-button" aria-label="关闭提示" @click="app.dismissToast()">关闭</button>
    </div>
  </div>
</template>
