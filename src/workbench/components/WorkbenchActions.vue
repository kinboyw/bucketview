<script setup lang="ts">
import { computed } from 'vue';
import { ArrowLeftRight, Columns2, ListTodo, Trash2 } from '@lucide/vue';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';

const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();

const canCopyFromSource = computed(() => {
  const pane = workspace.source;
  if (!pane?.browserState) return false;
  if (pane.endpointRef.kind === 'localRoot') return true;
  return !!pane.browserState.location.bucket;
});

const activeDeletePane = computed(() =>
  workspace.target && workspace.session.focusedSide === 'target' ? workspace.target : workspace.source
);

const canDeleteSelected = computed(() => {
  const pane = activeDeletePane.value;
  if (!pane?.browserState || pane.endpointRef.kind !== 'connection') return false;
  if (!pane.browserState.location.bucket || !pane.browserState.selected.length) return false;
  const profile = workspace.connectionFor(pane.endpointRef);
  return !!profile && profile.enabled && !profile.dataReadOnly;
});

const deleteButtonTitle = computed(() => {
  const pane = activeDeletePane.value;
  if (!pane?.browserState) return '请选择要删除的对象';
  if (pane.endpointRef.kind === 'localRoot') return '本地目录暂不支持直接删除，避免误删工作区外文件';
  const profile = workspace.connectionFor(pane.endpointRef);
  if (profile?.dataReadOnly) return '当前连接已设为数据只读（dataReadOnly），禁止删除';
  if (!pane.browserState.location.bucket) return '请先进入具体 Bucket';
  if (!pane.browserState.selected.length) return '请先勾选要删除的文件或文件夹';
  return '永久删除所选 S3 对象…';
});
</script>

<template>
  <div class="toolbar-actions" aria-label="文件操作">
    <button
      class="bv-button primary"
      :disabled="!canCopyFromSource"
      @click="workspace.source && app.copyFromPane(workspace.source)"
    >
      <ListTodo :size="14" />创建复制任务
    </button>
    <button
      class="bv-button square-button"
      :title="deleteButtonTitle"
      aria-label="删除选中对象"
      :disabled="!canDeleteSelected"
      @click="activeDeletePane && void app.openS3DeleteModal(activeDeletePane)"
    >
      <Trash2 :size="14" />
    </button>
    <span class="toolbar-divider" />
    <button
      class="bv-button target-toggle"
      :class="{ soft: workspace.target }"
      :aria-label="workspace.target ? '关闭目标视图' : '打开目标视图'"
      :disabled="!workspace.source && !workspace.target"
      @click="workspace.target ? workspace.closeTarget() : workspace.openTarget()"
    >
      <Columns2 :size="14" />{{ workspace.target ? '收起目标面板' : '打开目标面板' }}
    </button>
    <button
      class="bv-button square-button"
      title="传输列表"
      aria-label="传输列表"
      @click="app.transfersOpen = true"
    >
      <ArrowLeftRight :size="15" />
    </button>
  </div>
</template>
