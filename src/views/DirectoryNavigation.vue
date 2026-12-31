<template>
  <aside class="directory-navigation" :data-pane-id="paneId" aria-label="目录导航">
    <div class="directory-navigation-header">
      <span>目录导航</span>
      <button type="button" aria-label="刷新目录导航" title="刷新目录导航" @click="$emit('refresh')"><ReloadOutlined /></button>
    </div>
    <div ref="viewport" class="directory-navigation-viewport" role="tree" aria-label="存储目录" @scroll="onScroll">
      <div :style="{ paddingTop: start * ROW_HEIGHT + 'px', paddingBottom: Math.max(0, rows.length - end) * ROW_HEIGHT + 'px' }">
        <div v-for="row in visibleRows" :key="row.key" class="directory-navigation-row" :class="{ selected: row.selected, 'status-row': row.kind !== 'node' }"
          :style="{ paddingLeft: 8 + row.depth * 16 + 'px' }" :role="row.kind === 'node' ? 'treeitem' : undefined"
          :aria-level="row.kind === 'node' ? row.depth + 1 : undefined" :aria-expanded="row.kind === 'node' ? row.expanded : undefined"
          :aria-selected="row.kind === 'node' ? row.selected : undefined">
          <template v-if="row.kind === 'node'">
            <button type="button" class="directory-expand" :aria-label="(row.expanded ? '收起 ' : '展开 ') + row.label"
              :aria-expanded="row.expanded" @click="$emit('toggle', row.nodeId)">
              <DownOutlined v-if="row.expanded" /><RightOutlined v-else />
            </button>
            <button type="button" class="directory-label" :title="row.label" @click="$emit('navigate', row.nodeId)"
              @keydown.right.prevent="$emit('expand', row.nodeId)" @keydown.left.prevent="$emit('collapse', row.nodeId)">
              <FolderOpenOutlined v-if="row.expanded" /><FolderOutlined v-else /><span>{{ row.label }}</span>
            </button>
          </template>
          <span v-else-if="row.kind === 'loading'" class="directory-status"><LoadingOutlined spin /> 正在加载</span>
          <button v-else-if="row.kind === 'more'" type="button" class="directory-page-action" @click="$emit('more', row.nodeId)">加载更多目录</button>
          <button v-else-if="row.kind === 'error'" type="button" class="directory-page-action directory-error" @click="$emit('retry', row.nodeId)">{{ errorLabel(row.errorCode) }}</button>
          <span v-else class="directory-status">无子目录</span>
        </div>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { DownOutlined, RightOutlined, FolderOutlined, FolderOpenOutlined, ReloadOutlined, LoadingOutlined } from '@ant-design/icons-vue';
import { DIRECTORY_DOM_LIMIT } from '../common/directory-navigation';
import type { DirectoryViewRow } from '../common/directory-navigation';

const props = defineProps<{ paneId: string; rows: readonly DirectoryViewRow[] }>();
defineEmits<{
  toggle: [nodeId: string]; navigate: [nodeId: string]; more: [nodeId: string]; retry: [nodeId: string];
  expand: [nodeId: string]; collapse: [nodeId: string]; refresh: [];
}>();
const ROW_HEIGHT = 28;
const viewport = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(600);
let observer: ResizeObserver | undefined;
const start = computed(() => Math.max(0, Math.min(Math.floor(scrollTop.value / ROW_HEIGHT) - 6, Math.max(0, props.rows.length - 1))));
const end = computed(() => Math.min(props.rows.length, start.value + Math.min(DIRECTORY_DOM_LIMIT, Math.ceil(viewportHeight.value / ROW_HEIGHT) + 12)));
const visibleRows = computed(() => props.rows.slice(start.value, end.value));
const onScroll = () => { scrollTop.value = viewport.value?.scrollTop || 0; };
const errorLabel = (code: string | null): string => {
  if (code === 'TREE_CACHE_LIMIT') return '目录缓存已满，收起其他分支后重试';
  if (code === 'ACCESS_DENIED') return '没有访问权限，点击重试';
  if (code === 'REQUEST_CANCELLED') return '加载已取消，点击重试';
  return '加载失败，点击重试';
};
watch(() => props.rows.findIndex(row => row.kind === 'node' && row.selected), async index => {
  await nextTick();
  if (index < 0 || !viewport.value) return;
  const top = index * ROW_HEIGHT;
  if (top < viewport.value.scrollTop || top + ROW_HEIGHT > viewport.value.scrollTop + viewport.value.clientHeight) {
    viewport.value.scrollTop = top;
    onScroll();
  }
});
watch(() => props.rows.length, async () => { await nextTick(); onScroll(); });
onMounted(() => {
  observer = new ResizeObserver(() => { viewportHeight.value = viewport.value?.clientHeight || 600; });
  if (viewport.value) observer.observe(viewport.value);
});
onUnmounted(() => { observer?.disconnect(); });
</script>

<style scoped lang="less">
.directory-navigation {
  --directory-bg: var(--ant-color-bg-container, #ffffff);
  --directory-text: var(--ant-color-text, #334155);
  --directory-muted: var(--ant-color-text-secondary, #64748b);
  --directory-border: var(--ant-color-border-secondary, #e8edf2);
  --directory-hover: var(--ant-color-fill-tertiary, #f4f6f8);
  --directory-selected: var(--ant-color-primary-bg, #edf2f4);
  display: flex;
  flex-direction: column;
  flex: 0 0 220px;
  width: 220px;
  min-width: 160px;
  max-width: 32%;
  min-height: 0;
  border-right: 1px solid var(--directory-border);
  background: var(--directory-bg);
  color: var(--directory-text);
  font-size: 12px;
}
.directory-navigation-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 42px;
  padding: 0 12px;
  border-bottom: 1px solid var(--directory-border);
  color: var(--directory-muted);
}
button { border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--ant-color-primary, var(--theme-color, #264653)); outline-offset: -2px; }
.directory-navigation-viewport { flex: 1; min-height: 0; overflow: auto; }
.directory-navigation-row { display: flex; align-items: center; height: 28px; box-sizing: border-box; padding-right: 8px; white-space: nowrap; }
.directory-navigation-row:not(.status-row):hover { background: var(--directory-hover); }
.directory-navigation-row.selected { background: var(--directory-selected); box-shadow: inset 2px 0 var(--theme-color, #264653); }
.directory-expand { flex: 0 0 22px; height: 26px; font-size: 10px; }
.directory-label { display: flex; align-items: center; gap: 7px; flex: 1; min-width: 0; height: 26px; text-align: left; }
.directory-label span:last-child { overflow: hidden; text-overflow: ellipsis; }
.directory-status { color: var(--directory-muted); padding-left: 8px; }
.directory-page-action { color: var(--directory-text); padding-left: 8px; text-align: left; white-space: normal; line-height: 14px; }
.directory-error { color: var(--directory-muted); }
.dark-theme .directory-navigation {
  --directory-bg: var(--ant-color-bg-container, #141414);
  --directory-text: var(--ant-color-text, #e2e8f0);
  --directory-muted: var(--ant-color-text-secondary, #94a3b8);
  --directory-border: var(--ant-color-border-secondary, #30363e);
  --directory-hover: var(--ant-color-fill-tertiary, #20262d);
  --directory-selected: var(--ant-color-primary-bg, #27343b);
}
</style>
