import { computed } from 'vue';
import type { Component } from 'vue';
import { useDemo } from './demo';
import { useLabWorkspace } from './workspace';
import type { LabPane } from './workspace';

export interface ContextAction {
  label: string;
  icon: Component;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
}

export function usePaneMenuScope(pane: () => LabPane) {
  const workspace = useLabWorkspace();
  const demo = useDemo();
  return computed(() => [pane().browserState, pane().browserState!.window, pane().browserState!.window.generation, pane().browserState!.window.status, pane().browserState!.location,
    pane().browserState!.search, pane().browserState!.sort.key, pane().browserState!.sort.direction, workspace.session.activeSourceTabId, workspace.target?.paneId,
    demo.section, demo.modal, demo.compareResult, demo.compareFilter]);
}

export async function copyContextPath(value: string) {
  const workspace = useLabWorkspace();
  try {
    await navigator.clipboard.writeText(value);
    workspace.notice = '已复制路径。';
  } catch {
    workspace.notice = '无法访问剪贴板，请使用路径栏或对象属性手动复制。';
  }
}
