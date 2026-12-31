<script setup lang="ts">
import type { FormattedDirectoryName } from '../../common/directory-display-format';

defineProps<{
  formatted?: FormattedDirectoryName | null;
  fallback: string;
}>();
</script>

<template>
  <template v-if="formatted">
    {{ formatted.anchorPrefix }}<span v-if="formatted.collapsed" class="bv-dir-ellipsis">…</span><span v-if="formatted.contextBefore">{{ formatted.contextBefore }}</span><mark v-if="formatted.highlightSegment" class="bv-dir-diff">{{ formatted.highlightSegment }}</mark><span>{{ formatted.tailSuffix }}</span>
  </template>
  <template v-else>{{ fallback }}</template>
</template>
