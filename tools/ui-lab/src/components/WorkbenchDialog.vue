<script setup lang="ts">
import { DialogRoot, DialogTrigger, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose } from 'reka-ui';
import { X } from '@lucide/vue';

defineProps<{ title: string; description: string }>();
</script>

<template>
  <DialogRoot>
    <DialogTrigger as-child><slot name="trigger" /></DialogTrigger>
    <DialogPortal>
      <DialogOverlay class="dialog-overlay" />
      <DialogContent class="dialog-content">
        <div class="dialog-heading">
          <DialogTitle>{{ title }}</DialogTitle>
          <DialogClose class="icon-button" aria-label="关闭对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="muted">{{ description }}</DialogDescription>
        <div class="dialog-body"><slot /></div>
        <div class="dialog-footer"><DialogClose class="button primary">完成</DialogClose></div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
