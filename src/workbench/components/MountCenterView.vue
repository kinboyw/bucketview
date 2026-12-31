<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { FolderOpen, HardDrive, Plus, RefreshCw, Trash2, X } from '@lucide/vue';
import type { ListBucketsRequest } from '../../../electron/common/storage-workbench/connection-ipc';
import type { MountEntryView, VfsCacheMode } from '../../../electron/common/storage-workbench/mount-ipc';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';
import BucketComboInput from './BucketComboInput.vue';

const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();

const creatorOpen = ref(false);
const mountName = ref('');
const mountConnId = ref('');
const mountBucket = ref('');
const mountPrefix = ref('');
const mountPoint = ref('');
const mountPointManuallyEdited = ref(false);
const mountCacheMode = ref<VfsCacheMode>('writes');
const mountReadOnly = ref(false);
const mountBusyId = ref<string | null>(null);
const mountMessage = ref('');
const mountError = ref(false);

const showCreator = computed(() => creatorOpen.value || app.mounts.length === 0);
const selectedConnection = computed(() => workspace.connections.find(c => c.id === mountConnId.value));
const isPosixHost = computed(() => Boolean(app.mountEnvironment && app.mountEnvironment.platform !== 'win32'));
const effectiveFormReadOnly = computed(() => Boolean(mountReadOnly.value || selectedConnection.value?.dataReadOnly));

function buildMountFolderSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|\0]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'bucket';
}

const suggestedPosixMountPoint = computed(() => {
  const rootDir = app.mountEnvironment?.defaultMountRoot?.replace(/\/+$/, '');
  if (!rootDir || !isPosixHost.value) return '';
  const conn = selectedConnection.value;
  const fallbackBucket =
    mountBucket.value.trim() ||
    (conn?.scopePolicy.kind !== 'allAuthorizedBuckets' ? conn?.scopePolicy.bucket : '') ||
    conn?.displayName ||
    'bucket';
  const baseSlug = buildMountFolderSlug(mountName.value.trim() || fallbackBucket);
  const occupied = new Set(app.mounts.map(m => m.config.mountPoint.toLowerCase()));
  let candidate = `${rootDir}/${baseSlug}`;
  let suffix = 2;
  while (occupied.has(candidate.toLowerCase())) {
    candidate = `${rootDir}/${baseSlug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
});

const mountBucketProbeRequest = computed<ListBucketsRequest | null>(() => {
  if (!mountConnId.value) return null;
  const conn = workspace.connections.find(c => c.id === mountConnId.value);
  return conn ? { connectionId: conn.id, expectedRevision: conn.revision } : null;
});

const mountBucketProbeKey = computed(() => {
  const conn = workspace.connections.find(c => c.id === mountConnId.value);
  return conn ? `mount:${conn.id}:${conn.revision}` : '';
});

const driverStatusPill = computed(() => {
  const env = app.mountEnvironment;
  if (!env) return null;
  if (env.platform === 'win32') {
    return {
      ok: env.winfspInstalled,
      label: env.winfspInstalled
        ? `WinFsp 已就绪 · 空闲盘符 ${env.availableLetters.length}`
        : '未检测到 WinFsp 驱动',
    };
  }
  const driverName = env.fuseDriverLabel || '系统原生 NFS';
  if (driverName === '系统原生 NFS') {
    return {
      ok: env.winfspInstalled,
      label: env.winfspInstalled ? '系统原生挂载已就绪' : '未检测到系统 mount_nfs 组件',
    };
  }
  return {
    ok: env.winfspInstalled,
    label: env.winfspInstalled ? `${driverName} 已就绪` : `未检测到 ${driverName}`,
  };
});

function syncDefaultFormSelections(): void {
  if (app.mountTargetPreset) {
    mountConnId.value = app.mountTargetPreset.connectionId;
    mountBucket.value = app.mountTargetPreset.bucket;
    mountPrefix.value = '';
    mountPointManuallyEdited.value = false;
    creatorOpen.value = true;
    app.mountTargetPreset = null;
  } else if (!mountConnId.value && workspace.connections[0]) {
    mountConnId.value = workspace.connections[0].id;
  }
  if (
    app.mountEnvironment?.platform === 'win32' &&
    (!mountPoint.value || !app.mountEnvironment.availableLetters.includes(mountPoint.value)) &&
    app.mountEnvironment.availableLetters.length
  ) {
    mountPoint.value = app.mountEnvironment.availableLetters[app.mountEnvironment.availableLetters.length - 1];
  } else if (isPosixHost.value && !mountPointManuallyEdited.value && suggestedPosixMountPoint.value) {
    mountPoint.value = suggestedPosixMountPoint.value;
  }
}

watch(
  () => [
    app.mountTargetPreset,
    workspace.connections.length,
    app.mountEnvironment?.availableLetters.length,
    suggestedPosixMountPoint.value,
  ],
  () => syncDefaultFormSelections(),
  { immediate: true },
);

watch(
  () => [isPosixHost.value, effectiveFormReadOnly.value],
  ([posix, ro]) => {
    if (posix && !ro && mountCacheMode.value === 'off') {
      mountCacheMode.value = 'writes';
    }
  },
  { immediate: true },
);

onMounted(async () => {
  await app.refreshMounts();
  syncDefaultFormSelections();
});

function mountStatusLabel(status: MountEntryView['status']): string {
  const map: Record<MountEntryView['status'], string> = {
    unmounted: '未挂载',
    mounting: '挂载中',
    mounted: '已挂载',
    unmounting: '卸载中',
    needsAttention: '需关注',
    error: '异常',
  };
  return map[status] || status;
}

function shouldShowStatusNote(entry: MountEntryView): boolean {
  if (!entry.statusNote) return false;
  if (entry.status === 'error' || entry.status === 'needsAttention') return true;
  return entry.statusNote.includes('连接');
}

function describeMountError(error: string, detail?: string): string {
  const isPosix = app.mountEnvironment?.platform && app.mountEnvironment.platform !== 'win32';
  const map: Record<string, string> = {
    WINFSP_UNAVAILABLE: isPosix
      ? '未检测到系统挂载组件（/sbin/mount_nfs 或 FUSE），无法启动本地挂载。'
      : '本地挂载需要 WinFsp 驱动，可在「配置中心 → 运行环境与组件」检测安装。',
    DRIVE_DISCOVERY_UNAVAILABLE: '当前无法读取系统盘符占用快照，已停止挂载以避免冲突。',
    MOUNT_POINT_OCCUPIED: '目标盘符或路径已被占用，请更换其他位置。',
    MOUNT_POINT_NOT_EMPTY: '目标挂载目录非空，为防止遮盖本地已有文件已停止挂载，请改用空目录或新建子目录。',
    MOUNT_START_FAILED: '挂载启动失败',
    SCOPE_DENIED: '所选 Bucket 或前缀超出该连接的授权范围。',
    MOUNT_HAS_DIRTY_UPLOADS: '仍有本地写入缓存尚未同步到云端，请确认是否放弃待同步内容后再卸载。',
    MOUNT_OWNERSHIP_UNVERIFIED: '未能确认挂载进程归属，已停止操作。',
  };
  if (error === 'MOUNT_POINT_NOT_EMPTY') return map.MOUNT_POINT_NOT_EMPTY;
  return detail ? `${map[error] || '挂载操作失败'}（${detail}）` : (map[error] || '挂载操作失败');
}

async function chooseMountDirectory(): Promise<void> {
  if (!window.workbenchMounts?.pickDirectory) return;
  const res = await window.workbenchMounts.pickDirectory();
  if (res.success && res.value) {
    mountPointManuallyEdited.value = true;
    mountPoint.value = res.value;
  }
}

async function createMountTarget(): Promise<void> {
  mountMessage.value = '';
  mountError.value = false;
  if (!window.workbenchMounts) return;
  const conn = workspace.connections.find(c => c.id === mountConnId.value);
  const bucket =
    mountBucket.value.trim() ||
    (conn?.scopePolicy.kind !== 'allAuthorizedBuckets' ? conn?.scopePolicy.bucket : '') ||
    '';
  const pathPrefix =
    mountPrefix.value.trim() || (conn?.scopePolicy.kind === 'prefix' ? conn.scopePolicy.prefix : '');
  const res = await window.workbenchMounts.save({
    name: mountName.value.trim() || undefined,
    connectionId: mountConnId.value,
    bucket,
    pathPrefix,
    mountPoint: mountPoint.value.trim(),
    vfsCacheMode: mountCacheMode.value,
    readOnly: mountReadOnly.value,
  });
  if (!res.success) {
    mountError.value = true;
    mountMessage.value = describeMountError(res.error, res.detail);
    return;
  }
  mountName.value = '';
  mountPointManuallyEdited.value = false;
  creatorOpen.value = false;
  await app.refreshMounts();
  syncDefaultFormSelections();
  app.showToast(`已添加挂载点 ${res.value.config.mountPoint}（${res.value.config.name}）。`, 'success');
}

async function startMountTarget(id: string): Promise<void> {
  mountMessage.value = '';
  mountError.value = false;
  if (!window.workbenchMounts) return;
  mountBusyId.value = id;
  try {
    const res = await window.workbenchMounts.mount({ id });
    if (!res.success) {
      mountError.value = true;
      mountMessage.value = describeMountError(res.error, res.detail);
      return;
    }
    await app.refreshMounts();
    app.showToast(
      `已挂载到 ${res.value.config.mountPoint}（${res.value.effectiveReadOnly ? '只读' : '可读写'}）。`,
      'success',
    );
  } finally {
    mountBusyId.value = null;
  }
}

async function stopMountTarget(entry: MountEntryView, confirmDiscardDirty = false): Promise<void> {
  mountMessage.value = '';
  mountError.value = false;
  if (!window.workbenchMounts) return;
  mountBusyId.value = entry.config.id;
  try {
    const res = await window.workbenchMounts.unmount({ id: entry.config.id, confirmDiscardDirty });
    if (!res.success) {
      if (res.error === 'MOUNT_HAS_DIRTY_UPLOADS' && !confirmDiscardDirty) {
        app.confirmAction(
          '强制卸载含待同步缓存的挂载盘？',
          `${res.detail || '当前仍有本地更改尚未同步至云端'}。强制卸载可能丢失未同步文件，是否继续？`,
          () => void stopMountTarget(entry, true),
        );
        return;
      }
      mountError.value = true;
      mountMessage.value = describeMountError(res.error, res.detail);
      return;
    }
    await app.refreshMounts();
    syncDefaultFormSelections();
    app.showToast(`已卸载 ${entry.config.mountPoint}。`, 'success');
  } finally {
    mountBusyId.value = null;
  }
}

async function refreshMountVfsCache(id: string): Promise<void> {
  mountMessage.value = '';
  mountError.value = false;
  if (!window.workbenchMounts) return;
  const res = await window.workbenchMounts.refreshVfs({ id });
  if (!res.success) {
    mountError.value = true;
    mountMessage.value = describeMountError(res.error, res.detail);
    return;
  }
  await app.refreshMounts();
  app.showToast(res.value.lastRefresh?.message || '目录缓存已刷新。', 'success');
}

async function deleteMountTarget(id: string): Promise<void> {
  mountMessage.value = '';
  mountError.value = false;
  if (!window.workbenchMounts) return;
  const res = await window.workbenchMounts.remove({ id });
  if (!res.success) {
    mountError.value = true;
    mountMessage.value = describeMountError(res.error, res.detail);
    return;
  }
  await app.refreshMounts();
  syncDefaultFormSelections();
  app.showToast('已删除挂载项。', 'info');
}
</script>

<template>
  <section class="bv-transfer-center bv-mount-center" data-testid="mounts-manager" aria-label="磁盘挂载">
    <header class="bv-tc-header">
      <div class="bv-tc-head-left">
        <h1 class="bv-tc-title">磁盘挂载</h1>
        <span
          v-if="driverStatusPill"
          class="wb-status"
          :class="driverStatusPill.ok ? 'ok' : 'warning'"
        >
          {{ driverStatusPill.label }}
        </span>
      </div>

      <div class="bv-tc-head-right">
        <button type="button" class="bv-button" @click="void app.refreshMounts()">
          <RefreshCw :size="13" />刷新状态
        </button>
        <button
          v-if="app.mounts.length > 0"
          type="button"
          class="bv-button"
          :class="{ primary: !creatorOpen }"
          @click="creatorOpen = !creatorOpen"
        >
          <component :is="creatorOpen ? X : Plus" :size="14" />
          {{ creatorOpen ? '收起新建' : '新增挂载' }}
        </button>
      </div>
    </header>

    <div class="bv-mount-stage wb-form">
      <p v-if="mountMessage" :class="mountError ? 'wb-warning' : 'wb-info'" role="status">
        {{ mountMessage }}
      </p>

      <div v-if="showCreator" class="wb-card bv-mount-creator-card">
        <div class="bv-mount-card-head">
          <h2>新增本地磁盘挂载</h2>
          <button
            v-if="app.mounts.length > 0"
            type="button"
            class="bv-icon-button"
            aria-label="收起新增挂载表单"
            @click="creatorOpen = false"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="wb-grid two">
          <label>
            挂载显示名称（可选）
            <input v-model="mountName" aria-label="挂载名称" placeholder="例如 项目媒资盘" />
          </label>
          <label>
            所属存储连接
            <select v-model="mountConnId" aria-label="挂载连接">
              <option v-for="c in workspace.connections" :key="c.id" :value="c.id">
                {{ c.displayName }}{{ c.dataReadOnly ? '（只读连接）' : '' }}
              </option>
            </select>
          </label>
          <div class="wb-field-group">
            <span>Bucket</span>
            <BucketComboInput
              v-model="mountBucket"
              input-label="挂载 Bucket"
              placeholder="留空自动使用连接默认 Bucket"
              :probe-request="mountBucketProbeRequest"
              :probe-cache-key="mountBucketProbeKey"
              :fallback-buckets="mountConnId ? (workspace.knownBuckets[mountConnId] || []) : []"
            />
          </div>
          <label>
            子目录前缀（可选）
            <input v-model="mountPrefix" aria-label="挂载路径前缀" placeholder="留空挂载整个授权范围" />
          </label>
          <label>
            本地挂载盘符 / 路径
            <div v-if="app.mountEnvironment?.platform !== 'win32'" class="wb-actions">
              <input
                v-model="mountPoint"
                aria-label="挂载点"
                placeholder="例如 ~/BucketMounts/media"
                @input="mountPointManuallyEdited = Boolean(mountPoint.trim())"
              />
              <button type="button" class="bv-button" @click="void chooseMountDirectory()">浏览…</button>
            </div>
            <select v-else v-model="mountPoint" aria-label="挂载盘符">
              <option value="">请选择空闲盘符</option>
              <option v-for="letter in app.mountEnvironment?.availableLetters || []" :key="letter" :value="letter">
                {{ letter }}
              </option>
            </select>
          </label>
          <label>
            读写缓存模式
            <select v-model="mountCacheMode" aria-label="VFS 缓存模式">
              <option value="writes">写入缓存（推荐）</option>
              <option value="full">完整读写缓存</option>
              <option value="minimal">轻量缓存</option>
              <option value="off" :disabled="isPosixHost && !effectiveFormReadOnly">
                {{ isPosixHost && !effectiveFormReadOnly ? '不使用本地缓存（仅只读挂载可用）' : '不使用本地缓存' }}
              </option>
            </select>
          </label>
        </div>

        <div class="bv-mount-creator-foot">
          <label class="wb-check">
            <input v-model="mountReadOnly" type="checkbox" />
            以只读模式挂载
          </label>
          <div class="wb-actions">
            <button v-if="app.mounts.length > 0" type="button" class="bv-button" @click="creatorOpen = false">
              取消
            </button>
            <button
              type="button"
              class="bv-button primary"
              :disabled="!workspace.connections.length"
              @click="void createMountTarget()"
            >
              保存挂载目标
            </button>
          </div>
        </div>
      </div>

      <div v-if="app.mounts.length" class="bv-mount-table-card">
        <table class="wb-table bv-mount-table">
          <thead>
            <tr>
              <th>挂载名称</th>
              <th>盘符与存储路径</th>
              <th>状态与权限</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="entry in app.mounts" :key="entry.config.id">
              <td>
                <strong>{{ entry.config.name }}</strong>
                <small>{{ workspace.connections.find(c => c.id === entry.config.connectionId)?.displayName || '对象存储' }}</small>
              </td>
              <td>
                <code class="bv-mount-point-code">{{ entry.config.mountPoint }}</code>
                <small>{{ entry.config.bucket }}{{ entry.config.pathPrefix ? '/' + entry.config.pathPrefix : '' }}</small>
              </td>
              <td>
                <div class="bv-mount-status-row">
                  <span
                    class="wb-status"
                    :class="{
                      ok: entry.status === 'mounted',
                      warning: entry.status === 'needsAttention' || entry.status === 'error',
                    }"
                  >
                    {{ mountStatusLabel(entry.status) }}
                  </span>
                  <span class="bv-mount-perm-pill" :class="{ readonly: entry.effectiveReadOnly }">
                    {{ entry.effectiveReadOnly ? '只读' : '可读写' }}
                  </span>
                  <span
                    v-if="entry.vfsStats && (entry.vfsStats.uploadsInProgress > 0 || entry.vfsStats.uploadsQueued > 0)"
                    class="bv-mount-sync-pill"
                  >
                    同步中 {{ entry.vfsStats.uploadsInProgress + entry.vfsStats.uploadsQueued }} 项
                  </span>
                </div>
                <small v-if="shouldShowStatusNote(entry)" class="bv-mount-alert-note">
                  {{ entry.statusNote }}
                </small>
              </td>
              <td>
                <div class="wb-actions">
                  <button
                    v-if="entry.status === 'mounted'"
                    type="button"
                    class="bv-button"
                    @click="void app.openMountInExplorer(entry.config.id)"
                  >
                    <FolderOpen :size="12" />打开目录
                  </button>
                  <button
                    v-if="entry.status === 'unmounted' || entry.status === 'error'"
                    type="button"
                    class="bv-button primary"
                    :disabled="mountBusyId === entry.config.id"
                    @click="void startMountTarget(entry.config.id)"
                  >
                    挂载
                  </button>
                  <button
                    v-if="entry.status === 'mounted' || entry.status === 'mounting'"
                    type="button"
                    class="bv-button"
                    :disabled="mountBusyId === entry.config.id"
                    @click="void stopMountTarget(entry, false)"
                  >
                    卸载
                  </button>
                  <button
                    v-if="entry.status === 'mounted'"
                    type="button"
                    class="bv-button"
                    @click="void refreshMountVfsCache(entry.config.id)"
                  >
                    刷新缓存
                  </button>
                  <button
                    type="button"
                    class="bv-button"
                    :disabled="entry.status === 'mounted' || entry.status === 'mounting' || entry.status === 'needsAttention'"
                    @click="void deleteMountTarget(entry.config.id)"
                  >
                    <Trash2 :size="12" />删除
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else class="bv-mount-empty">
        <HardDrive :size="22" />
        <span>尚未配置任何本地挂载点。填写上方信息即可将存储桶映射为本地盘符或目录。</span>
      </div>
    </div>
  </section>
</template>
