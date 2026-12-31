<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { Component } from 'vue';
import { ChevronRight } from '@lucide/vue';
import {
  ContextMenuRoot,
  ContextMenuTrigger,
  ContextMenuPortal,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
} from 'reka-ui';

export interface ContextAction {
  label: string;
  icon?: Component;
  colorSwatch?: string;
  run?: () => void;
  children?: ContextAction[];
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
}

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
  target.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: bounds.left + Math.min(24, bounds.width),
    clientY: bounds.top + Math.min(24, bounds.height),
  }));
}

function restoreFocus(event: Event) {
  event.preventDefault();
  if (
    returnTarget?.isConnected
    && (!document.activeElement || document.activeElement === document.body || document.activeElement.closest('[role="menu"]'))
  ) {
    returnTarget.focus({ preventScroll: true });
  }
}

function select(action: ContextAction) {
  if (!action.disabled && action.run) void nextTick(action.run);
}

function serializeScope(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

watch(() => serializeScope(props.scope), () => { open.value = false; });
</script>

<template>
  <ContextMenuRoot v-model:open="open" :modal="false">
    <ContextMenuTrigger as-child @contextmenu.capture="prepare" @keydown.capture="keyboard" @scroll.capture="open = false">
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent class="bv-menu-content bv-context-menu" :collision-padding="8" @close-auto-focus="restoreFocus" @contextmenu.prevent>
        <ContextMenuLabel class="bv-context-menu-label">{{ title }}</ContextMenuLabel>
        <template v-for="action in actions" :key="action.label">
          <ContextMenuSeparator v-if="action.separator" class="bv-context-menu-separator" />
          <ContextMenuSub v-if="action.children && action.children.length">
            <ContextMenuSubTrigger
              class="bv-menu-item bv-context-menu-item bv-context-menu-subtrigger"
              :disabled="action.disabled"
            >
              <span v-if="action.colorSwatch" class="bv-color-dot" :style="{ backgroundColor: action.colorSwatch }" />
              <component :is="action.icon" v-else-if="action.icon" :size="15" aria-hidden="true" />
              <span class="bv-spacer">{{ action.label }}</span>
              <ChevronRight :size="13" aria-hidden="true" />
            </ContextMenuSubTrigger>
            <ContextMenuPortal>
              <ContextMenuSubContent class="bv-menu-content bv-context-menu" :collision-padding="8">
                <template v-for="child in action.children" :key="child.label">
                  <ContextMenuSeparator v-if="child.separator" class="bv-context-menu-separator" />
                  <ContextMenuItem
                    class="bv-menu-item bv-context-menu-item"
                    :class="{ 'bv-context-menu-danger': child.danger }"
                    :disabled="child.disabled"
                    @select="select(child)"
                  >
                    <span v-if="child.colorSwatch" class="bv-color-dot" :style="{ backgroundColor: child.colorSwatch }" />
                    <component :is="child.icon" v-else-if="child.icon" :size="15" aria-hidden="true" />
                    <span>{{ child.label }}</span>
                  </ContextMenuItem>
                </template>
              </ContextMenuSubContent>
            </ContextMenuPortal>
          </ContextMenuSub>
          <ContextMenuItem
            v-else
            class="bv-menu-item bv-context-menu-item"
            :class="{ 'bv-context-menu-danger': action.danger }"
            :disabled="action.disabled"
            @select="select(action)"
          >
            <span v-if="action.colorSwatch" class="bv-color-dot" :style="{ backgroundColor: action.colorSwatch }" />
            <component :is="action.icon" v-else-if="action.icon" :size="15" aria-hidden="true" />
            <span>{{ action.label }}</span>
          </ContextMenuItem>
        </template>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
