<script setup lang="ts">
import { DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem } from 'reka-ui';
import { MoreHorizontal } from '@lucide/vue';

defineProps<{ label: string; actions: { label: string; run: () => void; disabled?: boolean }[] }>();
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger class="bv-icon-button" :aria-label="label"><MoreHorizontal :size="18" /></DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent class="bv-menu-content" align="end" :side-offset="6">
        <DropdownMenuItem
          v-for="action in actions"
          :key="action.label"
          class="bv-menu-item"
          :disabled="action.disabled"
          @select="action.run"
        >
          {{ action.label }}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
