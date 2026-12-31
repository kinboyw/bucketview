<template>
  <section class="storage-view" :data-pane-id="paneId" :data-side="side" :aria-label="side === 'source' ? '源存储视图' : '目标存储视图'"
    @focusin="$emit('focus')" @pointerdown="$emit('focus')">
    <slot name="navigation" />
    <div class="file-panel"><slot /></div>
  </section>
</template>

<script setup lang="ts">
defineProps<{ paneId: string; side: 'source' | 'target' }>();
defineEmits<{ focus: [] }>();
</script>

<style scoped>
.storage-view { display: flex; flex: 1; min-height: 0; min-width: 0; overflow: hidden; }
.file-panel { display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; }
</style>
