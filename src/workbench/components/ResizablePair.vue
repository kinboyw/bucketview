<script setup lang="ts">
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui';

withDefaults(defineProps<{ name: string; firstSize?: number; firstMin?: number; firstMax?: number }>(), {
  firstSize: 50,
  firstMin: 35,
  firstMax: 65,
});
</script>

<template>
  <SplitterGroup direction="horizontal" class="resizable-pair">
    <SplitterPanel v-if="firstMax > 0" :default-size="firstSize" :min-size="firstMin" :max-size="firstMax" class="resizable-panel">
      <slot name="first" />
    </SplitterPanel>
    <SplitterResizeHandle v-if="firstMax > 0" class="resize-handle" :aria-label="name + '调整宽度'" />
    <SplitterPanel :default-size="100 - firstSize" :min-size="100 - firstMax" class="resizable-panel">
      <slot name="second" />
    </SplitterPanel>
  </SplitterGroup>
</template>
