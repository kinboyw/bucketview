<script setup lang="ts">
import { ArrowLeftRight, Columns2, Download, ListTodo, Trash2, Upload } from '@lucide/vue';
import { useLabWorkspace } from '../workspace';
import { useDemo } from '../demo';

const workspace = useLabWorkspace();
const demo = useDemo();
</script>

<template>
  <div class="toolbar-actions" aria-label="文件操作">
    <button class="button primary" :disabled="!workspace.source?.browserState?.location.bucket" @click="demo.fileAction('upload')"><Upload :size="14" />上传</button>
    <button class="button" :disabled="!workspace.source?.browserState?.location.bucket || !workspace.source?.browserState?.selected.length" @click="demo.fileAction('download')"><Download :size="14" />下载</button>
    <button class="button square-button" aria-label="删除所选项目（预览）" :disabled="!workspace.source?.browserState?.location.bucket || !workspace.source?.browserState?.selected.length" @click="demo.fileAction('delete')"><Trash2 :size="14" /></button>
    <span class="toolbar-divider" />
    <button class="button" :disabled="!workspace.source?.browserState?.location.bucket" @click="demo.newTask(true)"><ListTodo :size="14" />创建任务</button>
    <button class="button target-toggle" :class="{ soft: workspace.target }" :aria-label="workspace.target ? '关闭目标视图' : '打开目标视图'"
      :disabled="!workspace.source && !workspace.target" @click="workspace.target ? workspace.closeTarget() : workspace.openTarget()"><Columns2 :size="14" />{{ workspace.target ? '收起目标面板' : '打开目标面板' }}</button>
    <button class="button square-button" aria-label="传输列表（预览）" @click="demo.showTransfers()"><ArrowLeftRight :size="15" /></button>
  </div>
</template>
