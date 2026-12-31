<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowRight, CheckCircle2, Loader2, X } from '@lucide/vue';
import type { CopyRunDetail, CopyRunSummary } from '../../../electron/common/storage-workbench/durable-copy';
import type { RunMetricView } from '../../../electron/common/storage-workbench/diagnostics-ipc';
import { formatBytesCompact, formatEndpointShortName } from '../transfer-display';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';

const app = useWorkbenchApp();
const workspace = useWorkbenchWorkspace();
const liveMetrics = ref<Record<string, RunMetricView>>({});
let pollTimer: number | null = null;

const activeRuns = computed(() =>
  app.runs.filter(run => ['queued', 'submitting', 'running', 'cancelling', 'reconciling'].includes(run.status))
);

const focusRun = computed<CopyRunSummary | undefined>(() => {
  if (activeRuns.value.length) return activeRuns.value[0];
  if (app.miniTransferDismissed || !app.latestBarRunId) return undefined;
  return app.runs.find(run => run.runId === app.latestBarRunId);
});

const focusDetail = computed<CopyRunDetail | undefined>(() =>
  focusRun.value ? app.runDetails[focusRun.value.runId] : undefined
);

async function pullMetrics(): Promise<void> {
  if (!activeRuns.value.length || !window.workbenchDiagnostics?.metrics) return;
  try {
    const res = await window.workbenchDiagnostics.metrics();
    const next: Record<string, RunMetricView> = {};
    for (const item of res.runs) next[item.runId] = item;
    liveMetrics.value = next;
  } catch {}
}

function syncPolling(): void {
  if (typeof window === 'undefined') return;
  if (activeRuns.value.length && pollTimer === null) {
    void pullMetrics();
    pollTimer = window.setInterval(() => {
      void pullMetrics();
      if (focusRun.value) void app.refreshRunDetail(focusRun.value.runId);
    }, 1000);
  } else if (!activeRuns.value.length && pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

watch(() => activeRuns.value.length, () => syncPolling(), { immediate: true });
onMounted(() => syncPolling());
onUnmounted(() => {
  if (pollTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
});

const routeSummary = computed(() => {
  const run = focusRun.value;
  if (!run) return null;
  const srcEp = run.sourceEndpoint ?? focusDetail.value?.spec.source;
  const dstEp = run.destinationEndpoint ?? focusDetail.value?.spec.destination;
  if (!srcEp || !dstEp) return null;
  return {
    source: formatEndpointShortName(srcEp, workspace.connections, workspace.localRoots),
    destination: formatEndpointShortName(dstEp, workspace.connections, workspace.localRoots),
  };
});

const percent = computed<number | null>(() => {
  const run = focusRun.value;
  if (!run) return null;
  if (run.status === 'succeeded') return 100;
  const stats = focusDetail.value?.stats ?? run.stats;
  if (!stats) return null;
  const total = stats.transfers + stats.checks;
  if (total <= 0) return null;
  return Math.min(99, Math.round((stats.transfers / total) * 100));
});

const speedText = computed(() => {
  const run = focusRun.value;
  if (!run) return '';
  const metric = liveMetrics.value[run.runId];
  const stats = focusDetail.value?.stats ?? run.stats;
  const rate = metric?.payloadRateBps ?? stats?.speed ?? 0;
  if (activeRuns.value.length && rate > 0) return `${formatBytesCompact(rate)}/s`;
  const bytes = stats?.bytes ?? 0;
  return bytes > 0 ? formatBytesCompact(bytes) : '';
});

function openTransferCenterDetail(): void {
  app.openTransferCenter({ tab: 'runs', runId: focusRun.value?.runId });
}
</script>

<template>
  <footer
    v-if="focusRun || app.quickTransferBusy"
    class="bv-mini-transfer-bar"
    data-testid="mini-transfer-bar"
    role="status"
    aria-live="polite"
  >
    <template v-if="app.quickTransferBusy && !activeRuns.length">
      <span class="wb-status">
        <Loader2 :size="12" class="spinning" style="margin-right: 4px;" />正在准备传输清单…
      </span>
    </template>
    <template v-else-if="focusRun">
      <span
        class="wb-status"
        :class="{
          ok: !activeRuns.length && focusRun.status === 'succeeded',
          warning: !activeRuns.length && focusRun.status !== 'succeeded',
        }"
      >
        <Loader2 v-if="activeRuns.length" :size="12" class="spinning" style="margin-right: 4px;" />
        <CheckCircle2 v-else-if="focusRun.status === 'succeeded'" :size="12" style="margin-right: 4px;" />
        {{ activeRuns.length
          ? `正在传输 ${activeRuns.length} 项`
          : focusRun.status === 'succeeded'
            ? '传输已完成'
            : '传输需关注' }}
      </span>

      <span v-if="routeSummary" class="bv-mini-route bv-truncate">
        <span>{{ routeSummary.source }}</span>
        <ArrowRight :size="12" />
        <span>{{ routeSummary.destination }}</span>
      </span>

      <div class="bv-mini-progress-track" aria-hidden="true">
        <div
          class="bv-mini-progress-fill"
          :class="{ indeterminate: activeRuns.length > 0 && percent === null }"
          :style="percent !== null ? { width: percent + '%' } : undefined"
        />
      </div>

      <span class="bv-mini-metrics bv-numeric">
        <template v-if="percent !== null">{{ percent }}%</template>
        <template v-if="percent !== null && speedText"> · </template>
        <template v-if="speedText">{{ speedText }}</template>
      </span>

      <span class="bv-spacer" />

      <button type="button" class="bv-button" data-testid="mini-bar-open-detail" @click="openTransferCenterDetail">
        查看详情
      </button>
      <button
        v-if="!activeRuns.length"
        type="button"
        class="bv-icon-button"
        aria-label="收起迷你传输条"
        @click="app.miniTransferDismissed = true"
      >
        <X :size="14" />
      </button>
    </template>
  </footer>
</template>
