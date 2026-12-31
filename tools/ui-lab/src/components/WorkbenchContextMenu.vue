<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { ContextMenuRoot, ContextMenuTrigger, ContextMenuPortal, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator } from 'reka-ui';
import type { ContextAction } from '../context-menu';

const props = defineProps<{ title: string; actions: ContextAction[]; scope: unknown }>();
const emit = defineEmits<{ request: [event: MouseEvent] }>();
const open = ref(false);
let returnTarget: HTMLElement | null = null;

function prepare(event: MouseEvent) {
  returnTarget = (event.target as HTMLElement).closest<HTMLElement>('[data-context-target]');
  emit('request', event);
}

function keyboard(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  event.stopPropagation();
  const target = event.target as HTMLElement;
  const bounds = target.getBoundingClientRect();
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
    clientX: bounds.left + Math.min(24, bounds.width), clientY: bounds.top + Math.min(24, bounds.height) }));
}

function restoreFocus(event: Event) {
  event.preventDefault();
  if (returnTarget?.isConnected && (!document.activeElement || document.activeElement === document.body || document.activeElement.closest('[role="menu"]'))) {
    returnTarget.focus({ preventScroll: true });
  }
}

function select(action: ContextAction) {
  if (!action.disabled) void nextTick(action.run);
}

watch(() => props.scope, () => { open.value = false; });
</script>

<template>
  <ContextMenuRoot v-model:open="open" :modal="false">
    <ContextMenuTrigger as-child @contextmenu.capture="prepare" @keydown.capture="keyboard" @scroll.capture="open = false">
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent class="menu-content context-menu" :collision-padding="8" @close-auto-focus="restoreFocus" @contextmenu.prevent>
        <ContextMenuLabel class="context-menu-label">{{ title }}</ContextMenuLabel>
        <template v-for="action in actions" :key="action.label">
          <ContextMenuSeparator v-if="action.separator" class="context-menu-separator" />
          <ContextMenuItem class="menu-item context-menu-item" :class="{ 'context-menu-danger': action.danger }" :disabled="action.disabled" @select="select(action)">
            <component :is="action.icon" :size="15" aria-hidden="true" /><span>{{ action.label }}</span>
          </ContextMenuItem>
        </template>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
