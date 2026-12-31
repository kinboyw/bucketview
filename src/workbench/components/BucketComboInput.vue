<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ChevronDown, RefreshCw } from '@lucide/vue';
import type { ListBucketsRequest } from '../../../electron/common/storage-workbench/connection-ipc';

const bucketListCache = new Map<string, { buckets: readonly string[]; summary: string }>();

const props = defineProps<{
  modelValue: string;
  inputLabel: string;
  placeholder?: string;
  disabled?: boolean;
  probeRequest: ListBucketsRequest | null;
  probeCacheKey: string;
  fallbackBuckets?: readonly string[];
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

const open = ref(false);
const dropUp = ref(false);
const loading = ref(false);
const probedBuckets = ref<readonly string[]>([]);
const statusNote = ref('');
const hasError = ref(false);
const activeIndex = ref(-1);
const rootRef = ref<HTMLElement | null>(null);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let requestSerial = 0;

const allBuckets = computed(() => {
  const merged = new Set<string>();
  for (const name of probedBuckets.value) merged.add(name);
  for (const name of props.fallbackBuckets ?? []) merged.add(name);
  return [...merged].sort((a, b) => a.localeCompare(b));
});

const filteredBuckets = computed(() => {
  const q = props.modelValue.trim().toLowerCase();
  if (!q) return allBuckets.value;
  return allBuckets.value.filter(name => name.toLowerCase().includes(q));
});

async function fetchBuckets(force = false): Promise<void> {
  const req = props.probeRequest;
  const key = props.probeCacheKey;
  if (!req || !key) {
    probedBuckets.value = [];
    statusNote.value = '';
    hasError.value = false;
    return;
  }
  if (!force && bucketListCache.has(key)) {
    const cached = bucketListCache.get(key)!;
    probedBuckets.value = cached.buckets;
    statusNote.value = cached.summary;
    hasError.value = false;
    return;
  }
  const bridge = window.workbenchConnections?.listBuckets;
  if (!bridge) return;
  const serial = ++requestSerial;
  loading.value = true;
  hasError.value = false;
  try {
    const res = await bridge(req);
    if (serial !== requestSerial) return;
    if (res.ok) {
      probedBuckets.value = [...res.buckets];
      statusNote.value = res.summary;
      hasError.value = false;
      bucketListCache.set(key, { buckets: [...res.buckets], summary: res.summary });
    } else {
      probedBuckets.value = [];
      statusNote.value = res.summary;
      hasError.value = true;
    }
  } catch (err) {
    if (serial !== requestSerial) return;
    probedBuckets.value = [];
    statusNote.value = err instanceof Error ? err.message : '无法自动获取存储桶列表（可手动输入）';
    hasError.value = true;
  } finally {
    if (serial === requestSerial) loading.value = false;
  }
}

function scheduleProbe(key: string): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (!props.probeRequest || !key) {
    probedBuckets.value = [];
    statusNote.value = '';
    hasError.value = false;
    return;
  }
  if (bucketListCache.has(key)) {
    const cached = bucketListCache.get(key)!;
    probedBuckets.value = cached.buckets;
    statusNote.value = cached.summary;
    hasError.value = false;
    return;
  }
  const delay = props.probeRequest.connectionId ? 0 : 280;
  debounceTimer = setTimeout(() => {
    void fetchBuckets(false);
  }, delay);
}

watch(() => props.probeCacheKey, (key) => {
  scheduleProbe(key);
}, { immediate: true });

function updateMenuDirection(): void {
  const rect = rootRef.value?.getBoundingClientRect();
  if (!rect) {
    dropUp.value = false;
    return;
  }
  const spaceBelow = window.innerHeight - rect.bottom;
  dropUp.value = spaceBelow < 220 && rect.top > 220;
}

function setDropdownOpen(nextOpen: boolean): void {
  if (nextOpen) updateMenuDirection();
  open.value = nextOpen;
}

function selectBucket(name: string): void {
  emit('update:modelValue', name);
  setDropdownOpen(false);
  activeIndex.value = -1;
}

function onInput(event: Event): void {
  const next = (event.target as HTMLInputElement).value;
  emit('update:modelValue', next);
  if (props.disabled) return;
  const trimmed = next.trim().toLowerCase();
  const matches = trimmed
    ? allBuckets.value.filter(name => name.toLowerCase().includes(trimmed))
    : allBuckets.value;
  if (matches.length === 0 || (matches.length === 1 && matches[0] === next.trim())) {
    setDropdownOpen(false);
  } else {
    setDropdownOpen(true);
  }
  activeIndex.value = -1;
}

function onFocus(): void {
  if (props.disabled) return;
  if (allBuckets.value.length > 0) setDropdownOpen(true);
}

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  if (rootRef.value && next && rootRef.value.contains(next)) return;
  setDropdownOpen(false);
  activeIndex.value = -1;
}

function onKeydown(event: KeyboardEvent): void {
  if (props.disabled) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    if (!open.value) setDropdownOpen(true);
    if (filteredBuckets.value.length > 0) {
      activeIndex.value = (activeIndex.value + 1) % filteredBuckets.value.length;
    }
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (open.value && filteredBuckets.value.length > 0) {
      activeIndex.value = (activeIndex.value - 1 + filteredBuckets.value.length) % filteredBuckets.value.length;
    }
  } else if (event.key === 'Enter' && open.value) {
    if (activeIndex.value >= 0) {
      const picked = filteredBuckets.value[activeIndex.value];
      if (picked) {
        event.preventDefault();
        selectBucket(picked);
        return;
      }
    }
    setDropdownOpen(false);
  } else if ((event.key === 'Escape' || event.key === 'Tab') && open.value) {
    if (event.key === 'Escape') event.preventDefault();
    setDropdownOpen(false);
  }
}

function toggleDropdown(): void {
  if (props.disabled) return;
  setDropdownOpen(!open.value);
  if (open.value && allBuckets.value.length === 0 && props.probeRequest) {
    void fetchBuckets(true);
  }
}

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
});
</script>

<template>
  <div ref="rootRef" class="bv-bucket-combo" @focusout="onFocusOut">
    <div class="bv-bucket-combo-row">
      <input
        :value="modelValue"
        role="combobox"
        :aria-label="inputLabel"
        :aria-expanded="open && filteredBuckets.length > 0"
        aria-autocomplete="list"
        :placeholder="placeholder"
        :disabled="disabled"
        @input="onInput"
        @focus="onFocus"
        @keydown="onKeydown"
      />
      <button
        type="button"
        class="bv-icon-button bv-bucket-combo-btn"
        :title="loading ? '正在列举存储桶…' : '自动列举存储桶'"
        :aria-label="'刷新 ' + inputLabel + ' 列表'"
        :disabled="!probeRequest || loading"
        @click="void fetchBuckets(true)"
      >
        <RefreshCw :size="13" :class="{ spinning: loading }" />
      </button>
      <button
        v-if="allBuckets.length > 0"
        type="button"
        class="bv-icon-button bv-bucket-combo-btn"
        title="展开可用存储桶"
        :aria-label="'展开 ' + inputLabel + ' 选项'"
        :disabled="disabled"
        @click="toggleDropdown"
      >
        <ChevronDown :size="13" />
      </button>
    </div>

    <div v-if="open && !disabled && filteredBuckets.length > 0" class="bv-bucket-combo-menu" :class="{ 'drop-up': dropUp }" role="listbox">
      <button
        v-for="(bucket, idx) in filteredBuckets"
        :key="bucket"
        type="button"
        role="option"
        class="bv-bucket-combo-option"
        :class="{ active: idx === activeIndex || bucket === modelValue }"
        :aria-selected="bucket === modelValue"
        @mousedown.prevent="selectBucket(bucket)"
      >
        {{ bucket }}
      </button>
    </div>

    <small v-if="statusNote || loading" class="bv-bucket-combo-status" :class="{ error: hasError }">
      {{ loading ? '正在列举存储桶…' : statusNote }}
    </small>
  </div>
</template>
