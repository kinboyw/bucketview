<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { ArrowRight, Play, SlidersHorizontal, X } from '@lucide/vue';
import type { TransferConflictPolicy } from '../types';
import { useWorkbenchApp } from '../workbench-app';

const app = useWorkbenchApp();

const preview = computed(() => app.activePreview);
const addCount = computed(() => {
  if (!preview.value) return 0;
  return Math.max(0, preview.value.itemCount - preview.value.overwriteCount - preview.value.skipCount);
});
const needsDestructiveConsent = computed(() => {
  if (!preview.value) return false;
  return preview.value.action === 'move' || preview.value.action === 'sync' || preview.value.deleteCount > 0;
});
const previewExpired = computed(() => !!preview.value && Date.now() >= preview.value.expiresAt);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

function actionLabel(action?: string): string {
  if (action === 'delete') return '删除';
  if (action === 'update') return '覆盖';
  if (action === 'skip') return '跳过';
  return '新增';
}

function onConflictPolicyChange(raw: string): void {
  const next: TransferConflictPolicy =
    raw === 'skipExisting' ? 'skipExisting' : raw === 'updateNewer' ? 'updateNewer' : 'overwrite';
  void app.updateQuickPreflightConflictPolicy(next);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && app.quickPreflightOpen) {
    app.closeQuickPreflight();
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <aside
    v-if="app.quickPreflightOpen"
    class="bv-preflight-drawer"
    data-testid="quick-preflight-drawer"
    role="dialog"
    aria-label="确认传输计划"
  >
    <header class="bv-preflight-header">
      <div class="bv-truncate">
        <h2>确认传输计划</h2>
        <p class="bv-truncate">
          {{ app.endpointText(app.draft.source) }}
          <ArrowRight :size="11" style="vertical-align: middle;" />
          {{ app.endpointText(app.draft.destination) }}
        </p>
      </div>
      <button type="button" class="bv-icon-button" aria-label="收起预演抽屉" @click="app.closeQuickPreflight()">
        <X :size="16" />
      </button>
    </header>

    <div class="bv-preflight-body wb-form">
      <label>
        同名文件处理策略
        <select
          :value="app.draft.options.conflictPolicy"
          aria-label="预演同名文件策略"
          :disabled="app.previewLoading || app.startLoading"
          @change="onConflictPolicyChange(($event.target as HTMLSelectElement).value)"
        >
          <option value="updateNewer">仅覆盖较新或体积不同的文件</option>
          <option value="skipExisting">跳过已存在的文件</option>
          <option value="overwrite">全部覆盖同名文件</option>
        </select>
      </label>

      <p v-if="app.previewLoading" class="bv-muted" style="padding: 16px 0;">正在分析源与目标目录差异…</p>

      <template v-else-if="preview">
        <div class="bv-preflight-stats">
          <article class="ok">
            <span>预计新增</span>
            <strong>{{ addCount }}</strong>
          </article>
          <article :class="{ warn: preview.overwriteCount > 0 || preview.deleteCount > 0 }">
            <span>{{ preview.deleteCount > 0 ? '覆盖 / 删除' : '将覆盖' }}</span>
            <strong>{{ preview.deleteCount > 0 ? `${preview.overwriteCount} / ${preview.deleteCount}` : preview.overwriteCount }}</strong>
          </article>
          <article>
            <span>总数据量</span>
            <strong>{{ formatBytes(preview.totalBytes) }}</strong>
          </article>
        </div>

        <div
          v-if="preview.emptySourceBlocked"
          class="wb-warning"
          data-error-code="SYNC_EMPTY_SOURCE_BLOCKED"
          role="alert"
        >
          源目录当前为空，已自动拦截镜像同步，防止误删目标目录文件。
        </div>
        <div v-else-if="preview.action === 'sync' && preview.deleteCount > 0" class="wb-warning" role="alert">
          镜像同步将删除目标目录中多余的 {{ preview.deleteCount }} 个文件，请确认下方清单。
        </div>
        <div v-else-if="preview.action === 'move'" class="wb-warning" role="alert">
          移动操作将在传输校验完成后清理源端文件。
        </div>
        <div v-else-if="preview.completeness === 'incomplete' || preview.truncated" class="wb-info">
          文件数量较多，以下展示前 {{ preview.items.length }} 项（共 {{ preview.itemCount }} 项）。
        </div>

        <div class="wb-table-wrap bv-preflight-table">
          <table class="wb-table">
            <thead>
              <tr>
                <th>动作</th>
                <th>文件路径</th>
                <th>大小</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in preview.items"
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
                    {{ actionLabel(item.changeAction) }}
                  </span>
                </td>
                <td :title="item.destinationPath">{{ item.path }}</td>
                <td class="bv-numeric">{{ formatBytes(item.size) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!preview.items.length" class="bv-empty-state" style="padding: 20px 10px;">
            当前策略下无需传输文件。
          </p>
        </div>

        <label v-if="needsDestructiveConsent" class="wb-check" style="margin-top: 10px;">
          <input
            v-model="app.quickPreflightConsent"
            type="checkbox"
            :disabled="preview.emptySourceBlocked"
            aria-label="确认执行包含删除或移动的传输"
          />
          我已核对以上文件变更范围，确认执行本次操作。
        </label>
      </template>

      <div v-if="app.draftErrors.length" class="wb-warning" role="alert">
        <p v-for="err in app.draftErrors" :key="err">{{ err }}</p>
      </div>
    </div>

    <footer class="bv-preflight-footer">
      <button
        type="button"
        class="bv-text-button"
        title="设置并发、限速、过滤规则或保存为常用任务"
        @click="app.openFullEditorFromQuickPreflight()"
      >
        <SlidersHorizontal :size="12" style="vertical-align: middle; margin-right: 4px;" />打开完整任务编辑器
      </button>
      <span class="bv-spacer" />
      <button type="button" class="bv-button" @click="app.closeQuickPreflight()">取消</button>
      <button
        type="button"
        class="bv-button primary"
        :disabled="
          app.previewLoading ||
          app.startLoading ||
          !preview ||
          preview.emptySourceBlocked ||
          preview.itemCount === 0 ||
          previewExpired ||
          (needsDestructiveConsent && !app.quickPreflightConsent)
        "
        @click="void app.confirmQuickPreflightStart()"
      >
        <Play :size="12" />{{ app.startLoading ? '正在启动…' : '开始传输' }}
      </button>
    </footer>
  </aside>
</template>
