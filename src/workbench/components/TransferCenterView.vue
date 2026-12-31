<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  Download,
  ExternalLink,
  Folder,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
} from '@lucide/vue';
import type {
  CopyRunDetail,
  CopyRunStatus,
  CopyRunSummary,
  RunLedgerFilter,
  RunLedgerPage,
  TaskDefinition,
} from '../../../electron/common/storage-workbench/durable-copy';
import type { RunMetricView } from '../../../electron/common/storage-workbench/diagnostics-ipc';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';
import {
  describeRunFailureHuman,
  formatBytesCompact,
  formatConflictPolicyHuman,
  formatDurationCompact,
  formatEndpointFullLabel,
  formatEndpointShortName,
  formatLedgerOutcomeHuman,
  formatPlannedActionHuman,
  formatRunDirectionVerb,
  formatRunHumanTitle,
  formatRunStatusLabel,
  formatVerificationHuman,
  resolveRunFormatBadge,
} from '../transfer-display';
import TransferPipelineCreator from './TransferPipelineCreator.vue';

const app = useWorkbenchApp();
const workspace = useWorkbenchWorkspace();

type QueueFilter = 'all' | 'active' | 'attention' | 'done';

const queueFilter = ref<QueueFilter>('all');
const queueSearch = ref('');
const ledgerFilter = ref<RunLedgerFilter>('all');
const ledgerQuery = ref('');
const ledgerPage = ref<RunLedgerPage | null>(null);
const ledgerLoading = ref(false);
const techDrawerOpen = ref(false);
const diagnosticJson = ref<Record<string, string>>({});
const metricByRunId = ref<Record<string, RunMetricView>>({});

let pollTimer: number | null = null;
let ledgerQueryTimer: number | null = null;

const ACTIVE_STATUSES = new Set<CopyRunStatus>(['queued', 'submitting', 'running', 'cancelling', 'reconciling']);
const ATTENTION_STATUSES = new Set<CopyRunStatus>(['failed', 'partial', 'unknown']);
const TERMINAL_STATUSES = new Set<CopyRunStatus>(['succeeded', 'partial', 'failed', 'cancelled']);

const activeRunsCount = computed(() => app.runs.filter(r => ACTIVE_STATUSES.has(r.status)).length);
const attentionRunsCount = computed(() => app.runs.filter(r => ATTENTION_STATUSES.has(r.status)).length);
const doneRunsCount = computed(() => app.runs.filter(r => r.status === 'succeeded' || r.status === 'cancelled').length);
const terminalRunsCount = computed(() => app.runs.filter(r => TERMINAL_STATUSES.has(r.status)).length);

function runTitle(run: CopyRunSummary): string {
  return formatRunHumanTitle(run, app.runDetails[run.runId]);
}

function runRouteShort(run: CopyRunSummary): string {
  const detail = app.runDetails[run.runId];
  const src = formatEndpointShortName(
    run.sourceEndpoint ?? detail?.spec.source,
    workspace.connections,
    workspace.localRoots,
  );
  const dst = formatEndpointShortName(
    run.destinationEndpoint ?? detail?.spec.destination,
    workspace.connections,
    workspace.localRoots,
  );
  return `${src} → ${dst}`;
}

const filteredRuns = computed(() => {
  const q = queueSearch.value.trim().toLowerCase();
  return app.runs.filter(run => {
    if (queueFilter.value === 'active' && !ACTIVE_STATUSES.has(run.status)) return false;
    if (queueFilter.value === 'attention' && !ATTENTION_STATUSES.has(run.status)) return false;
    if (queueFilter.value === 'done' && run.status !== 'succeeded' && run.status !== 'cancelled') return false;
    if (q) {
      const hay = `${runTitle(run)} ${runRouteShort(run)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

const selectedRun = computed<CopyRunSummary | undefined>(() => {
  if (app.selectedRunId) {
    const exact = app.runs.find(r => r.runId === app.selectedRunId);
    if (exact) return exact;
  }
  return filteredRuns.value[0] ?? app.runs[0];
});

const selectedDetail = computed<CopyRunDetail | undefined>(() =>
  selectedRun.value ? app.runDetails[selectedRun.value.runId] : undefined
);

const selectedStats = computed(() => selectedDetail.value?.stats ?? selectedRun.value?.stats ?? null);

function runProgressPercent(run: CopyRunSummary): number | null {
  if (run.status === 'succeeded') return 100;
  const stats = app.runDetails[run.runId]?.stats ?? run.stats;
  if (!stats) return null;
  const total = stats.transfers + stats.checks;
  if (total <= 0) return null;
  return Math.min(99, Math.round((stats.transfers / total) * 100));
}

function statusTone(status: CopyRunStatus): 'ok' | 'accent' | 'warn' | 'danger' | 'muted' {
  if (status === 'succeeded') return 'ok';
  if (ACTIVE_STATUSES.has(status)) return 'accent';
  if (status === 'failed') return 'danger';
  if (status === 'partial' || status === 'unknown') return 'warn';
  return 'muted';
}

function runMetricText(run: CopyRunSummary): string {
  const detail = app.runDetails[run.runId];
  const stats = detail?.stats ?? run.stats;
  const live = metricByRunId.value[run.runId];
  if (ACTIVE_STATUSES.has(run.status)) {
    const speed = live?.payloadRateBps ?? stats?.speed ?? 0;
    if (speed > 0) return `${formatBytesCompact(speed)}/s`;
    if (stats && stats.bytes > 0) return formatBytesCompact(stats.bytes);
    return '准备中';
  }
  const parts: string[] = [];
  if (stats && stats.bytes > 0) {
    parts.push(formatBytesCompact(stats.bytes));
  }
  const dur = run.startedAt && run.finishedAt
    ? formatDurationCompact(Math.max(0, run.finishedAt - run.startedAt))
    : run.finishedAt
      ? formatDurationCompact(Math.max(0, run.finishedAt - run.acceptedAt))
      : '';
  if (dur) parts.push(dur);
  if (!parts.length) {
    return new Date(run.acceptedAt).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  }
  return parts.join(' · ');
}

function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

const detailSubtitle = computed(() => {
  const run = selectedRun.value;
  if (!run) return '';
  const detail = selectedDetail.value;
  const src = run.sourceEndpoint ?? detail?.spec.source;
  const dst = run.destinationEndpoint ?? detail?.spec.destination;
  const op = run.operation ?? detail?.spec.operation ?? 'copy';
  const verb = formatRunDirectionVerb(op, src?.type, dst?.type);
  const kind = run.selectionKind ?? detail?.spec.selection.kind;
  const scopeLabel = kind === 'file' ? `单文件${verb}` : kind === 'items' ? `多选文件${verb}` : `目录${verb}`;
  const chunks = [`${formatDateTime(run.acceptedAt)} 发起`, scopeLabel];
  if (run.origin === 'savedDefinition' && run.definitionName) {
    chunks.push(`常用模板`);
  }
  if (run.parentRunId) {
    chunks.push('续传未完成项');
  }
  if (run.finishedAt) {
    const dur = formatDurationCompact(Math.max(0, run.finishedAt - (run.startedAt ?? run.acceptedAt)));
    if (dur) chunks.push(`耗时 ${dur}`);
  }
  return chunks.join(' · ');
});

const selectedDirectionVerb = computed(() => {
  const run = selectedRun.value;
  if (!run) return '复制';
  const detail = selectedDetail.value;
  const src = run.sourceEndpoint ?? detail?.spec.source;
  const dst = run.destinationEndpoint ?? detail?.spec.destination;
  return formatRunDirectionVerb(run.operation ?? detail?.spec.operation, src?.type, dst?.type);
});

const selectedVerification = computed(() =>
  selectedDetail.value?.spec.verification ?? selectedRun.value?.verification ?? 'default'
);

const selectedConflictPolicy = computed(() =>
  selectedDetail.value?.spec.options?.conflictPolicy ?? selectedRun.value?.conflictPolicy ?? 'overwrite'
);

const kpiCompletedCount = computed(() => {
  const run = selectedRun.value;
  if (!run) return 0;
  const stats = selectedStats.value;
  if (ledgerPage.value && ledgerPage.value.storedCount > 0) {
    const okRows = ledgerPage.value.counts.all - ledgerPage.value.counts.failed - ledgerPage.value.counts.skipped;
    if (run.status === 'succeeded') return Math.max(stats?.transfers ?? 0, okRows);
    if (stats && stats.transfers > 0) return stats.transfers;
  }
  return stats?.transfers ?? (run.status === 'succeeded' && run.selectionKind === 'file' ? 1 : 0);
});

const kpiFailedCount = computed(() => {
  if (ledgerPage.value && ledgerPage.value.counts.failed > 0) return ledgerPage.value.counts.failed;
  return selectedStats.value?.errors ?? 0;
});

const kpiSkippedCount = computed(() => {
  if (ledgerPage.value && ledgerPage.value.counts.skipped > 0) return ledgerPage.value.counts.skipped;
  return 0;
});

const kpiTotalBytes = computed(() => {
  const stats = selectedStats.value;
  if (stats && stats.bytes > 0) return formatBytesCompact(stats.bytes);
  if (ledgerPage.value && ledgerPage.value.items.length > 0) {
    const sum = ledgerPage.value.items.reduce((acc, item) => acc + (item.bytesTransferred || item.size || 0), 0);
    if (sum > 0) return formatBytesCompact(sum);
  }
  return '0 B';
});

const kpiSpeedLabel = computed(() => {
  const run = selectedRun.value;
  if (!run) return '—';
  const live = metricByRunId.value[run.runId];
  const speed = live?.payloadRateBps ?? selectedStats.value?.speed ?? 0;
  if (speed > 0) return `${formatBytesCompact(speed)}/s`;
  return formatConflictPolicyHuman(selectedConflictPolicy.value);
});

const isPreV6SummaryOnly = computed(() =>
  Boolean(ledgerPage.value && ledgerPage.value.storedCount === 0 && ledgerPage.value.ledgerTotalCount === null)
);

async function refreshMetricsOverlay(): Promise<void> {
  try {
    const summary = await window.workbenchDiagnostics?.metrics?.();
    if (!summary) return;
    const map: Record<string, RunMetricView> = {};
    for (const row of summary.runs) map[row.runId] = row;
    metricByRunId.value = map;
  } catch {}
}

async function fetchLedger(runId: string): Promise<void> {
  if (!runId || !window.workbenchRuns?.listLedger) {
    ledgerPage.value = null;
    return;
  }
  ledgerLoading.value = true;
  try {
    const res = await window.workbenchRuns.listLedger({
      runId,
      filter: ledgerFilter.value,
      query: ledgerQuery.value.trim(),
      limit: 500,
      offset: 0,
    });
    if (selectedRun.value?.runId !== runId) return;
    if (res.success) {
      ledgerPage.value = res.value;
    }
  } catch {}
  finally {
    if (selectedRun.value?.runId === runId) ledgerLoading.value = false;
  }
}

function selectRun(runId: string): void {
  app.selectedRunId = runId;
  techDrawerOpen.value = false;
  ledgerFilter.value = 'all';
  ledgerQuery.value = '';
}

watch(
  () => selectedRun.value?.runId,
  id => {
    techDrawerOpen.value = false;
    if (id) {
      if (!app.selectedRunId) app.selectedRunId = id;
      void app.refreshRunDetail(id);
      void fetchLedger(id);
    } else {
      ledgerPage.value = null;
    }
  },
  { immediate: true },
);

watch(
  () => selectedRun.value?.status,
  () => {
    if (selectedRun.value) void fetchLedger(selectedRun.value.runId);
  },
);

watch(ledgerFilter, () => {
  if (selectedRun.value) void fetchLedger(selectedRun.value.runId);
});

watch(ledgerQuery, () => {
  if (ledgerQueryTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(ledgerQueryTimer);
  }
  ledgerQueryTimer = window.setTimeout(() => {
    ledgerQueryTimer = null;
    if (selectedRun.value) void fetchLedger(selectedRun.value.runId);
  }, 180);
});

function syncLivePolling(): void {
  if (typeof window === 'undefined') return;
  const shouldPoll = app.transferTab === 'runs' && activeRunsCount.value > 0;
  if (shouldPoll && pollTimer === null) {
    void refreshMetricsOverlay();
    pollTimer = window.setInterval(() => {
      void refreshMetricsOverlay();
      if (selectedRun.value && ACTIVE_STATUSES.has(selectedRun.value.status)) {
        void app.refreshRunDetail(selectedRun.value.runId);
        void fetchLedger(selectedRun.value.runId);
      }
    }, 1000);
  } else if (!shouldPoll && pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

watch(() => [app.transferTab, activeRunsCount.value], () => syncLivePolling(), { immediate: true });

onMounted(() => {
  void app.refreshRuns();
  void refreshMetricsOverlay();
  syncLivePolling();
});

onUnmounted(() => {
  if (pollTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (ledgerQueryTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(ledgerQueryTimer);
    ledgerQueryTimer = null;
  }
});

function canCancel(status: CopyRunStatus): boolean {
  return status === 'queued' || status === 'submitting' || status === 'running';
}

function isResumable(status: CopyRunStatus): boolean {
  return status === 'partial' || status === 'failed' || status === 'cancelled' || status === 'unknown';
}

function isDeletable(status: CopyRunStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

async function exportCsv(): Promise<void> {
  const run = selectedRun.value;
  if (!run || !window.workbenchRuns?.exportLedgerCsv) return;
  const res = await window.workbenchRuns.exportLedgerCsv({
    runId: run.runId,
    filter: ledgerFilter.value,
    query: ledgerQuery.value.trim(),
  });
  if (!res.success) {
    app.showToast('导出执行台账失败，请稍后重试。', 'error');
    return;
  }
  const blob = new Blob([res.value.csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = res.value.fileName;
  anchor.click();
  URL.revokeObjectURL(url);
  app.showToast(`已导出 ${res.value.rowCount} 条文件台账。`, 'success');
}

async function generateAndDownloadDiagnostic(runId: string): Promise<void> {
  const report = await app.exportRunDiagnostic(runId);
  if (!report) {
    app.showToast('生成诊断报告失败。', 'error');
    return;
  }
  const text = JSON.stringify(report, null, 2);
  diagnosticJson.value = { ...diagnosticJson.value, [runId]: text };
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `diagnostic-${runId.slice(0, 8)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  app.showToast('已导出脱敏诊断包。', 'success');
}

function taskOperationText(op: TaskDefinition['operation']): string {
  if (op === 'move') return '移动并清理';
  if (op === 'sync') return '镜像同步';
  return '复制文件';
}
</script>

<template>
  <section class="bv-transfer-center" data-testid="transfer-center" aria-label="传输中心">
    <header class="bv-tc-header">
      <div class="bv-tc-head-left">
        <h1 class="bv-tc-title">传输中心</h1>
        <div class="bv-tc-seg" role="tablist" aria-label="传输中心视图">
          <button
            type="button"
            role="tab"
            class="bv-tc-seg-btn"
            data-testid="transfer-tab-runs"
            :class="{ active: app.transferTab === 'runs' }"
            :aria-selected="app.transferTab === 'runs'"
            @click="app.transferTab = 'runs'; techDrawerOpen = false"
          >
            <span>运行与台账</span>
            <span v-if="activeRunsCount > 0" class="bv-tc-inline-count">{{ activeRunsCount }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="bv-tc-seg-btn"
            data-testid="transfer-tab-create"
            :class="{ active: app.transferTab === 'create' }"
            :aria-selected="app.transferTab === 'create'"
            @click="app.transferTab = 'create'; techDrawerOpen = false"
          >
            <span>新建传输</span>
          </button>
          <button
            type="button"
            role="tab"
            class="bv-tc-seg-btn"
            data-testid="transfer-tab-templates"
            :class="{ active: app.transferTab === 'templates' }"
            :aria-selected="app.transferTab === 'templates'"
            @click="app.transferTab = 'templates'; techDrawerOpen = false"
          >
            <span>常用模板 ({{ app.tasks.length }})</span>
          </button>
        </div>
      </div>

      <div class="bv-tc-head-right">
        <button
          v-if="app.transferTab === 'runs'"
          type="button"
          class="bv-icon-button"
          aria-label="刷新传输记录"
          title="刷新传输记录"
          @click="void app.refreshRuns(); void refreshMetricsOverlay(); selectedRun && void fetchLedger(selectedRun.runId)"
        >
          <RefreshCw :size="14" />
        </button>
        <button
          v-if="app.transferTab !== 'create'"
          type="button"
          class="bv-button primary"
          data-testid="transfer-new-cta"
          @click="app.openTransferCenter({ tab: 'create' })"
        >
          <Plus :size="14" />新建传输
        </button>
      </div>
    </header>

    <!-- VIEW 1: Master-Detail Run Queue + Per-File Execution Ledger -->
    <div v-if="app.transferTab === 'runs'" class="bv-tc-master-detail" data-testid="transfer-runs-stage">
      <aside class="bv-tc-queue" aria-label="传输任务队列">
        <div class="bv-tc-queue-toolbar">
          <div class="bv-tc-chips" role="group" aria-label="按状态筛选任务">
            <button
              type="button"
              class="bv-tc-chip"
              :class="{ active: queueFilter === 'all' }"
              @click="queueFilter = 'all'"
            >
              全部 ({{ app.runs.length }})
            </button>
            <button
              type="button"
              class="bv-tc-chip"
              :class="{ active: queueFilter === 'active' }"
              @click="queueFilter = 'active'"
            >
              进行中 ({{ activeRunsCount }})
            </button>
            <button
              type="button"
              class="bv-tc-chip"
              :class="{ active: queueFilter === 'attention' }"
              @click="queueFilter = 'attention'"
            >
              需关注 ({{ attentionRunsCount }})
            </button>
            <button
              type="button"
              class="bv-tc-chip"
              :class="{ active: queueFilter === 'done' }"
              @click="queueFilter = 'done'"
            >
              已完成 ({{ doneRunsCount }})
            </button>
          </div>

          <div class="bv-tc-queue-search-row">
            <label class="bv-tc-search">
              <Search :size="13" />
              <input
                v-model="queueSearch"
                type="search"
                aria-label="搜索传输记录"
                placeholder="搜索文件名、目录或存储名称…"
              />
            </label>
            <button
              v-if="terminalRunsCount > 0"
              type="button"
              class="bv-text-button bv-tc-clear-btn"
              data-testid="clear-finished-runs-btn"
              title="移除所有已结束记录（不影响进行中与中断待续任务）"
              @click="app.confirmAction(
                '清理已结束的传输记录？',
                '将清理所有已完成、失败或已取消的历史记录；正在进行中或中断待续的任务会完整保留。',
                () => app.clearFinishedRunRecords(),
              )"
            >
              清理已完成记录
            </button>
          </div>
        </div>

        <div class="bv-tc-run-list">
          <div v-if="!filteredRuns.length" class="bv-tc-queue-empty">
            <p>{{ app.runs.length ? '没有符合筛选条件的传输记录' : '暂无传输记录' }}</p>
            <button
              v-if="!app.runs.length"
              type="button"
              class="bv-button primary"
              @click="app.openTransferCenter({ tab: 'create' })"
            >
              <Plus :size="13" />创建传输任务
            </button>
          </div>

          <div
            v-for="run in filteredRuns"
            :key="run.runId"
            class="bv-tc-run-card"
            data-testid="transfer-run-card"
            :class="{ active: selectedRun?.runId === run.runId }"
            role="button"
            tabindex="0"
            :aria-label="'查看任务 ' + runTitle(run)"
            @click="selectRun(run.runId)"
            @keydown.enter.prevent="selectRun(run.runId)"
            @keydown.space.prevent="selectRun(run.runId)"
          >
            <div class="bv-tc-run-row1">
              <div class="bv-tc-run-name-wrap">
                <span class="bv-tc-fmt-badge" :data-fmt-cat="resolveRunFormatBadge(run, app.runDetails[run.runId]).category">
                  {{ resolveRunFormatBadge(run, app.runDetails[run.runId]).label }}
                </span>
                <strong class="bv-tc-run-title" :title="runTitle(run)">{{ runTitle(run) }}</strong>
              </div>
              <span class="bv-tc-status-pill" :data-tone="statusTone(run.status)">
                <Loader2 v-if="ACTIVE_STATUSES.has(run.status)" :size="11" class="spinning" />
                {{ formatRunStatusLabel(run.status, runProgressPercent(run)) }}
              </span>
            </div>

            <div class="bv-tc-run-row2">
              <span class="bv-tc-run-route" :title="runRouteShort(run)">{{ runRouteShort(run) }}</span>
              <span class="bv-tc-run-right">
                <span class="bv-tc-run-meta bv-numeric">{{ runMetricText(run) }}</span>
                <button
                  v-if="isDeletable(run.status)"
                  type="button"
                  class="bv-icon-button bv-tc-row-del"
                  data-testid="delete-run-btn"
                  :aria-label="'移除记录 ' + runTitle(run)"
                  title="移除此条记录"
                  @click.stop="void app.deleteRunRecord(run.runId)"
                >
                  <Trash2 :size="12" />
                </button>
              </span>
            </div>

            <div
              v-if="ACTIVE_STATUSES.has(run.status)"
              class="bv-tc-run-progress"
              aria-hidden="true"
            >
              <div
                class="bv-tc-run-progress-fill"
                :class="{ indeterminate: runProgressPercent(run) === null }"
                :style="runProgressPercent(run) !== null ? { width: runProgressPercent(run) + '%' } : undefined"
              />
            </div>
          </div>

          <div v-if="app.runsNextCursor" class="bv-tc-load-more">
            <button type="button" class="bv-button" :disabled="app.runsLoadingMore" @click="void app.loadMoreRuns()">
              {{ app.runsLoadingMore ? '加载中…' : '加载更多历史记录' }}
            </button>
          </div>
        </div>
      </aside>

      <div class="bv-tc-detail">
        <div v-if="!selectedRun" class="bv-empty-state bv-tc-detail-empty">
          <Folder :size="30" style="opacity: 0.45; margin-bottom: 8px;" />
          <p>从左侧选择一条任务查看执行详情与逐文件台账，或点击右上角新建传输。</p>
        </div>

        <template v-else>
          <div class="bv-tc-hero">
            <div class="bv-tc-hero-top">
              <div class="bv-tc-hero-titles">
                <h2 class="bv-tc-hero-title" data-testid="detail-run-title">
                  {{ formatRunHumanTitle(selectedRun, selectedDetail) }}
                </h2>
                <p class="bv-tc-hero-sub">{{ detailSubtitle }}</p>
              </div>

              <div class="bv-tc-hero-actions">
                <button
                  v-if="canCancel(selectedRun.status)"
                  type="button"
                  class="bv-button"
                  data-testid="cancel-run-btn"
                  @click="app.confirmAction(
                    '停止当前传输任务？',
                    '已传输完成的文件将保留在目标位置，未完成文件可在停止后随时继续补传。',
                    () => app.cancelRun(selectedRun!.runId),
                  )"
                >
                  <Square :size="12" />停止传输
                </button>
                <button
                  v-if="isResumable(selectedRun.status)"
                  type="button"
                  class="bv-button primary"
                  data-testid="resume-run-btn"
                  @click="void app.prepareResumeFromRun(selectedRun.runId, 'skipExisting')"
                >
                  <Play :size="12" />继续未完成文件
                </button>
                <button
                  v-if="!ACTIVE_STATUSES.has(selectedRun.status) && selectedDetail"
                  type="button"
                  class="bv-button"
                  data-testid="rerun-edit-btn"
                  @click="app.loadDraftFromRun(selectedDetail)"
                >
                  <RotateCcw :size="12" />再次传输
                </button>
                <button
                  type="button"
                  class="bv-button"
                  data-testid="open-run-destination"
                  @click="void app.openRunDestination(selectedRun.runId)"
                >
                  <ExternalLink :size="12" />打开目标位置
                </button>
                <button
                  type="button"
                  class="bv-icon-button bv-tc-more-btn"
                  data-testid="toggle-tech-drawer"
                  aria-label="技术参数与诊断"
                  title="查看技术参数与诊断"
                  :aria-expanded="techDrawerOpen"
                  @click="techDrawerOpen = !techDrawerOpen"
                >
                  <MoreHorizontal :size="15" />
                </button>
              </div>
            </div>

            <div
              v-if="['unknown', 'failed', 'partial', 'cancelled'].includes(selectedRun.status)"
              class="bv-tc-human-alert"
              role="status"
            >
              <AlertTriangle :size="15" />
              <span>{{ describeRunFailureHuman(selectedRun.errorCode, selectedRun.status) }}</span>
            </div>

            <div class="bv-tc-route-card">
              <div class="bv-tc-route-side">
                <span class="bv-tc-route-k">来源位置</span>
                <strong
                  class="bv-tc-route-v"
                  :title="formatEndpointFullLabel(selectedRun.sourceEndpoint ?? selectedDetail?.spec.source, workspace.connections)"
                >
                  {{ formatEndpointFullLabel(selectedRun.sourceEndpoint ?? selectedDetail?.spec.source, workspace.connections) }}
                </strong>
              </div>
              <div class="bv-tc-route-arrow">
                <span>{{ selectedDirectionVerb }}</span>
                <ArrowRight :size="12" />
              </div>
              <div class="bv-tc-route-side">
                <span class="bv-tc-route-k">目标位置</span>
                <strong
                  class="bv-tc-route-v"
                  :title="formatEndpointFullLabel(selectedRun.destinationEndpoint ?? selectedDetail?.spec.destination, workspace.connections)"
                >
                  {{ formatEndpointFullLabel(selectedRun.destinationEndpoint ?? selectedDetail?.spec.destination, workspace.connections) }}
                </strong>
              </div>
            </div>

            <div class="bv-tc-kpis">
              <article class="bv-tc-kpi">
                <span>已完成文件</span>
                <strong class="ok bv-numeric">{{ kpiCompletedCount }} 项</strong>
              </article>
              <article class="bv-tc-kpi">
                <span>失败 / 已跳过</span>
                <strong class="bv-numeric" :class="{ danger: kpiFailedCount > 0 }">
                  {{ kpiFailedCount }} / {{ kpiSkippedCount }}
                </strong>
              </article>
              <article class="bv-tc-kpi">
                <span>传输数据量</span>
                <strong class="bv-numeric">{{ kpiTotalBytes }}</strong>
              </article>
              <article class="bv-tc-kpi">
                <span>{{ (metricByRunId[selectedRun.runId]?.payloadRateBps || selectedStats?.speed) ? '传输速率' : '同名策略' }}</span>
                <strong class="bv-numeric">{{ kpiSpeedLabel }}</strong>
              </article>
            </div>
          </div>

          <!-- Per-File Execution Ledger -->
          <div class="bv-tc-ledger" data-testid="run-ledger-section">
            <div class="bv-tc-ledger-bar">
              <div class="bv-tc-ledger-left">
                <strong>逐文件执行台账</strong>
                <div class="bv-tc-chips" role="group" aria-label="筛选台账结果">
                  <button
                    type="button"
                    class="bv-tc-chip"
                    :class="{ active: ledgerFilter === 'all' }"
                    @click="ledgerFilter = 'all'"
                  >
                    全部 ({{ ledgerPage?.counts.all ?? 0 }})
                  </button>
                  <button
                    type="button"
                    class="bv-tc-chip"
                    :class="{ active: ledgerFilter === 'failed' }"
                    @click="ledgerFilter = 'failed'"
                  >
                    仅看失败 ({{ ledgerPage?.counts.failed ?? 0 }})
                  </button>
                  <button
                    type="button"
                    class="bv-tc-chip"
                    :class="{ active: ledgerFilter === 'changed' }"
                    @click="ledgerFilter = 'changed'"
                  >
                    覆盖与删除 ({{ ledgerPage?.counts.changed ?? 0 }})
                  </button>
                  <button
                    type="button"
                    class="bv-tc-chip"
                    :class="{ active: ledgerFilter === 'skipped' }"
                    @click="ledgerFilter = 'skipped'"
                  >
                    已跳过 ({{ ledgerPage?.counts.skipped ?? 0 }})
                  </button>
                </div>
              </div>

              <div class="bv-tc-ledger-right">
                <label class="bv-tc-search compact">
                  <Search :size="12" />
                  <input
                    v-model="ledgerQuery"
                    type="search"
                    aria-label="筛选台账文件名"
                    placeholder="按文件名筛选…"
                  />
                </label>
                <button
                  type="button"
                  class="bv-button"
                  data-testid="export-ledger-csv"
                  :disabled="!ledgerPage || ledgerPage.storedCount === 0"
                  @click="void exportCsv()"
                >
                  <Download :size="12" />导出台账 CSV
                </button>
              </div>
            </div>

            <div v-if="ledgerPage?.ledgerTruncated" class="bv-tc-ledger-note" role="status">
              本次传输共涉及 {{ ledgerPage.ledgerTotalCount ?? '超过 5000' }} 个文件，台账已优先完整保留全部失败文件及前 5,000 条明细。
            </div>

            <div v-if="isPreV6SummaryOnly" class="bv-tc-ledger-empty" data-testid="pre-v6-ledger-note">
              <CheckCircle2 :size="20" style="opacity: 0.5;" />
              <p>早期历史记录仅保存汇总统计，升级后的新传输任务将自动记录逐文件执行台账。</p>
            </div>

            <div v-else-if="ledgerLoading && !ledgerPage?.items.length" class="bv-tc-ledger-empty">
              <Loader2 :size="18" class="spinning" />
              <p>正在加载文件执行明细…</p>
            </div>

            <div v-else-if="!ledgerPage?.items.length" class="bv-tc-ledger-empty">
              <p>{{ ledgerFilter !== 'all' || ledgerQuery ? '当前筛选条件下没有匹配的文件记录。' : '暂无逐文件台账记录。' }}</p>
            </div>

            <div v-else class="bv-tc-ledger-table-wrap">
              <div class="bv-tc-ledger-head">
                <span>文件名称与相对路径</span>
                <span>动作</span>
                <span>大小</span>
                <span>执行结果</span>
              </div>
              <div class="bv-tc-ledger-rows">
                <div
                  v-for="item in ledgerPage.items"
                  :key="item.seq + ':' + item.relPath"
                  class="bv-tc-ledger-row"
                  data-testid="ledger-item-row"
                  :class="{ failed: item.outcome === 'failed' }"
                >
                  <span class="bv-tc-ledger-path" :title="item.relPath">{{ item.relPath }}</span>
                  <span class="bv-tc-ledger-act">
                    {{ formatPlannedActionHuman(
                      item.plannedAction,
                      (selectedRun.sourceEndpoint ?? selectedDetail?.spec.source)?.type,
                      (selectedRun.destinationEndpoint ?? selectedDetail?.spec.destination)?.type,
                    ) }}
                  </span>
                  <span class="bv-numeric bv-muted">{{ formatBytesCompact(item.size) }}</span>
                  <span
                    class="bv-tc-ledger-outcome"
                    :data-tone="formatLedgerOutcomeHuman(item, selectedVerification).tone"
                    :title="item.errorMessage || undefined"
                  >
                    {{ formatLedgerOutcomeHuman(item, selectedVerification).label }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>

      <!-- Secondary Technical & Diagnostic Drawer (Only mounted when user clicks ⋯) -->
      <aside
        v-if="techDrawerOpen && selectedRun"
        class="bv-tc-tech-drawer"
        data-testid="transfer-tech-drawer"
        role="dialog"
        aria-label="技术参数与诊断"
      >
        <header class="bv-tc-tech-head">
          <strong>技术参数与诊断</strong>
          <button type="button" class="bv-icon-button" aria-label="关闭技术面板" @click="techDrawerOpen = false">
            <X :size="15" />
          </button>
        </header>

        <dl class="bv-tc-tech-dl">
          <dt>任务编号</dt>
          <dd><code>{{ selectedRun.runId }}</code></dd>
          <template v-if="selectedRun.parentRunId">
            <dt>关联上次编号</dt>
            <dd><code>{{ selectedRun.parentRunId }}</code></dd>
          </template>
          <dt>并发与限速</dt>
          <dd>
            {{ selectedDetail?.spec.options?.transfers ?? 4 }} 路并发 ·
            {{ selectedDetail?.spec.options?.bwlimitKbps ? `${selectedDetail.spec.options.bwlimitKbps} KB/s` : '不限速' }}
          </dd>
          <dt>核对方式</dt>
          <dd>{{ formatVerificationHuman(selectedVerification) }}</dd>
          <dt>同名策略</dt>
          <dd>{{ formatConflictPolicyHuman(selectedConflictPolicy) }}</dd>
          <template v-if="selectedRun.errorCode">
            <dt>诊断状态码</dt>
            <dd><code>{{ selectedRun.errorCode }}</code></dd>
          </template>
        </dl>

        <div class="bv-tc-tech-code-label">执行规格记录</div>
        <pre class="wb-code bv-tc-tech-pre">{{ JSON.stringify(selectedDetail?.spec || selectedRun, null, 2) }}</pre>

        <pre v-if="diagnosticJson[selectedRun.runId]" class="wb-code bv-tc-tech-pre">{{ diagnosticJson[selectedRun.runId] }}</pre>

        <div class="bv-tc-tech-foot">
          <button
            type="button"
            class="bv-button primary"
            data-testid="export-diagnostic-btn"
            @click="void generateAndDownloadDiagnostic(selectedRun.runId)"
          >
            <Download :size="13" />导出脱敏诊断报告
          </button>
        </div>
      </aside>
    </div>

    <!-- VIEW 2: Visual Transfer Pipeline Creator -->
    <TransferPipelineCreator v-else-if="app.transferTab === 'create'" />

    <!-- VIEW 3: Reusable Templates -->
    <div v-else class="bv-tc-templates" data-testid="transfer-templates-stage">
      <div v-if="!app.tasks.length" class="bv-empty-state bv-tc-detail-empty">
        <Bookmark :size="28" style="opacity: 0.45; margin-bottom: 8px;" />
        <p>还没有保存常用传输模板。在「新建传输」配置好源与目标目录后，点击「存为常用模板」即可随时一键复用。</p>
        <button
          type="button"
          class="bv-button primary"
          style="margin-top: 12px;"
          @click="app.openTransferCenter({ tab: 'create' })"
        >
          <Plus :size="13" />去配置新传输
        </button>
      </div>

      <div v-else class="bv-tc-tpl-list">
        <article
          v-for="task in app.tasks"
          :key="task.taskId"
          class="bv-tc-tpl-card"
          data-testid="saved-template-card"
        >
          <div class="bv-tc-tpl-main">
            <div class="bv-tc-tpl-title-row">
              <strong>{{ task.name }}</strong>
              <span class="wb-status">{{ taskOperationText(task.operation) }}</span>
              <span class="bv-muted" style="font-size: 11px;">
                {{ formatConflictPolicyHuman(task.options.conflictPolicy) }} · {{ task.options.transfers }} 路并发
              </span>
            </div>
            <p class="bv-tc-tpl-route">
              {{ formatEndpointFullLabel(task.source, workspace.connections) }}
              <ArrowRight :size="12" style="vertical-align: middle; margin: 0 4px;" />
              {{ formatEndpointFullLabel(task.destination, workspace.connections) }}
            </p>
          </div>

          <div class="bv-tc-tpl-actions">
            <button
              type="button"
              class="bv-button"
              :aria-label="'载入模板 ' + task.name"
              @click="app.loadTaskIntoDraft(task)"
            >
              载入编辑
            </button>
            <button
              type="button"
              class="bv-button primary"
              :aria-label="'运行模板 ' + task.name"
              @click="void app.prepareSavedTaskPreview(task)"
            >
              <Play :size="12" />立即运行
            </button>
            <button
              type="button"
              class="bv-icon-button"
              :aria-label="'删除模板 ' + task.name"
              title="删除此模板"
              @click="app.confirmAction(
                `删除常用模板「${task.name}」？`,
                '删除模板不会影响已经执行过的历史传输记录。',
                () => app.deleteSavedTask(task.taskId),
              )"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>
