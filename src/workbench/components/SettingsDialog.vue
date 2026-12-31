<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { DialogRoot, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose } from 'reka-ui';
import {
  Activity,
  ArrowLeft,
  Cloud,
  Copy,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  History,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Unlock,
  Wrench,
} from '@lucide/vue';
import { createS3StorageConnection } from '../../common/storage-connection';
import type { S3AdvancedConfig, S3ScopePolicy, S3StorageConnection } from '../../common/storage-connection';
import type {
  ConnectionEditAuthorization,
  ConnectionHistoryEntry,
  ConnectionTestResult,
  ConnectionTombstoneEntry,
  ConnectionUnlockPurpose,
  LegacyNameRepairPreviewItem,
  ListBucketsRequest,
} from '../../../electron/common/storage-workbench/connection-ipc';
import BucketComboInput from './BucketComboInput.vue';
import type {
  MountEntryView,
  VfsCacheMode,
} from '../../../electron/common/storage-workbench/mount-ipc';
import type {
  DiagnosticErrorEvent,
  DiagnosticRequestEvent,
  DiagnosticSettingsSnapshot,
  MetricsSummaryResponse,
  QuotaSnapshot,
} from '../../../electron/common/storage-workbench/diagnostics-ipc';
import {
  LOCKED_UNVERIFIED_S3_FIELDS,
  previewProviderTemplateApplication,
  S3_ALLOWLIST_CANNED_ACL,
  S3_ALLOWLIST_STORAGE_CLASS,
  S3_PROVIDER_CATALOG,
  type TemplateDiffField,
} from '../../common/s3-provider-catalog';
import { useSettingStore } from '../../store/setting';
import type { PreloadNative } from '../../../electron/preload/types';
import { useWorkbenchWorkspace } from '../workbench-workspace';
import { useWorkbenchApp } from '../workbench-app';

const router = useRouter();
const workspace = useWorkbenchWorkspace();
const app = useWorkbenchApp();
const settingStore = useSettingStore();
const native = (window as any).native as PreloadNative | undefined;

type SettingsNavSection = 'connections' | 'general' | 'environment';
type ConnectionSubView = 'connections' | 'credentials' | 'repair' | 'tombstones';

const navSection = ref<SettingsNavSection>('connections');
const connSubView = ref<ConnectionSubView>('connections');
const isMacHost = (() => {
  try {
    return native?.osType?.() === 'Darwin' || /Mac/i.test(navigator.platform || '');
  } catch {
    return false;
  }
})();

const VENDOR_QUICK_CARDS = [
  { id: 'Alibaba', title: '阿里云 OSS', hint: 'oss-cn-*.aliyuncs.com' },
  { id: 'TencentCOS', title: '腾讯云 COS', hint: 'cos.*.myqcloud.com' },
  { id: 'Cloudflare', title: 'Cloudflare R2', hint: '*.r2.cloudflarestorage.com' },
  { id: 'Minio', title: 'MinIO / 私有云', hint: '自建 S3 兼容服务' },
  { id: 'AWS', title: 'AWS S3', hint: 's3.*.amazonaws.com' },
] as const;

// Connection form state
const search = ref('');
const editingId = ref<string | null>(null);
const expectedRevision = ref<string | null>(null);
const displayName = ref('');
const group = ref('默认分组');
const endpoint = ref('https://');
const region = ref('us-east-1');
const pathStyle = ref(true);
const s3Provider = ref('Other');
const templateDiffs = ref<readonly TemplateDiffField[]>([]);
const pendingTemplateProvider = ref<string | null>(null);
const advChunkSize = ref('');
const advUploadCutoff = ref('');
const advCopyCutoff = ref('');
const advUploadConcurrency = ref<string>('');
const advListChunk = ref<string>('');
const advAcl = ref('');
const advStorageClass = ref('');
const advSse = ref<'' | 'AES256' | 'aws:kms'>('');
const advDisableChecksum = ref(false);
const advRequesterPays = ref(false);
const advNoCheckBucket = ref(false);
const enabled = ref(true);
const configLocked = ref(true);
const dataReadOnly = ref(false);
const activeAuth = ref<ConnectionEditAuthorization | null>(null);
const pendingChallenge = ref<{
  challengeId: string;
  connectionId: string;
  expectedRevision: string;
  purpose: ConnectionUnlockPurpose;
  targetDisplayName: string;
  expiresAt: number;
  title: string;
  historyId?: string;
  isTombstone?: boolean;
  credentialDeleted?: boolean;
  promoteWritable?: boolean;
  restoreAuthorizationToken?: string;
  rotatePayload?: {
    credId: string;
    credRevision: string;
    credentials: { accessKeyId: string; accessKeySecret: string };
    remainingLocked: S3StorageConnection[];
    collected: { id: string; expectedRevision: string; authorizationToken?: string }[];
  };
} | null>(null);
const challengeTypedName = ref('');
const challengeError = ref('');
const challengeSubmitting = ref(false);
const challengeReplacementCredId = ref('');
const confirmDataWritePromo = ref(false);
const authNowMs = ref(Date.now());
const connectionHistory = ref<readonly ConnectionHistoryEntry[]>([]);
const tombstones = ref<readonly ConnectionTombstoneEntry[]>([]);
const repairRows = ref<readonly LegacyNameRepairPreviewItem[]>([]);
const repairSelected = ref<Record<string, boolean>>({});
const repairDraftNames = ref<Record<string, string>>({});
const repairLoading = ref(false);
const repairMessage = ref('');
const repairError = ref(false);
const scopeKind = ref<'bucket' | 'prefix' | 'all'>('bucket');
const scopeBucket = ref('');
const scopePrefix = ref('');
const defaultPath = ref('');
const lifetime = ref<'persistent' | 'session'>('persistent');
const credentialMode = ref<'keep' | 'existing' | 'inline'>('inline');
const selectedCredForConn = ref('');
const inlineAccessKeyId = ref('');
const inlineAccessKeySecret = ref('');
const inlineSecretCommitted = ref(0);
const connMessage = ref('');
const connError = ref(false);
const dirty = ref(false);
const probeLoading = ref(false);
const probeResult = ref<ConnectionTestResult | null>(null);
const reviewClearing = ref(false);

const connBucketProbe = computed<{ req: ListBucketsRequest | null; key: string }>(() => {
  const saved = selectedConnection.value;
  if (saved && credentialMode.value === 'keep' && endpoint.value.trim() === saved.publicConfig.endpoint) {
    return {
      req: { connectionId: saved.id, expectedRevision: saved.revision },
      key: `saved:${saved.id}:${saved.revision}:${region.value.trim()}:${String(pathStyle.value)}:${s3Provider.value}`,
    };
  }
  const cleanEndpoint = endpoint.value.trim();
  if (!/^https?:\/\/\S+$/i.test(cleanEndpoint)) return { req: null, key: '' };
  const publicConfig = {
    endpoint: cleanEndpoint,
    region: region.value.trim() || 'us-east-1',
    useSSL: cleanEndpoint.toLowerCase().startsWith('https://'),
    pathStyle: pathStyle.value,
    s3Provider: s3Provider.value || 'Other',
  };
  if (credentialMode.value === 'existing' && selectedCredForConn.value) {
    const cred = app.credentials.find(c => c.id === selectedCredForConn.value);
    if (!cred) return { req: null, key: '' };
    return {
      req: { publicConfig, credentialSelection: { id: cred.id, revision: cred.revision } },
      key: `cred:${cleanEndpoint}:${publicConfig.region}:${String(publicConfig.pathStyle)}:${cred.id}:${cred.revision}`,
    };
  }
  if (credentialMode.value === 'inline' && inlineAccessKeyId.value.trim() && inlineAccessKeySecret.value) {
    return {
      req: {
        publicConfig,
        credentials: { accessKeyId: inlineAccessKeyId.value.trim(), accessKeySecret: inlineAccessKeySecret.value },
      },
      key: `inline:${cleanEndpoint}:${publicConfig.region}:${String(publicConfig.pathStyle)}:${inlineAccessKeyId.value.trim()}:${inlineSecretCommitted.value}`,
    };
  }
  if (saved) {
    return {
      req: { connectionId: saved.id, expectedRevision: saved.revision },
      key: `saved-fallback:${saved.id}:${saved.revision}`,
    };
  }
  return { req: null, key: '' };
});

// Credential form state
const selectedCredId = ref('');
const credLabel = ref('');
const credLifetime = ref<'persistent' | 'session'>('persistent');
const newCredKeyId = ref('');
const newCredKeySecret = ref('');
const rotateKeyId = ref('');
const rotateKeySecret = ref('');
const rotationSelection = ref<string[]>([]);
const credMessage = ref('');
const credError = ref(false);

// Local roots state
const manualRootPath = ref('');
const manualRootLabel = ref('');
const rootMessage = ref('');
const rootError = ref(false);

// System & Plugins state
const logPathInfo = ref<{ file: string; directory: string } | null>(null);
const recentLogs = ref<any[]>([]);
const showLogs = ref(false);
const plugins = ref<any[]>([]);
const sysMessage = ref('');
const quotaLoading = ref(false);
const quotaSnapshot = ref<QuotaSnapshot | null>(null);
const quotaError = ref('');
const diagPanelOpen = ref(false);
const diagSubTab = ref<'requests' | 'errors' | 'metrics'>('requests');
const diagStatusFilter = ref<'all' | 'failed' | 'succeeded'>('all');
const diagSettings = ref<DiagnosticSettingsSnapshot | null>(null);
const diagRequests = ref<DiagnosticRequestEvent[]>([]);
const diagErrors = ref<DiagnosticErrorEvent[]>([]);
const diagMetrics = ref<MetricsSummaryResponse | null>(null);
const diagGap = ref(false);
const diagCopiedId = ref('');
let stopDiagBatchListener: (() => void) | null = null;
const appVersion = computed(() => {
  try { return native?.appVersion?.() || '2.0.1'; } catch { return '2.0.1'; }
});

const selectedConnection = computed<S3StorageConnection | undefined>(() =>
  editingId.value ? workspace.connections.find(item => item.id === editingId.value) : undefined
);

const filteredConnections = computed(() =>
  workspace.connections.filter(item =>
    (item.displayName + item.group + item.publicConfig.endpoint).toLowerCase().includes(search.value.toLowerCase())
  )
);

const selectedCredential = computed(() =>
  app.credentials.find(item => item.id === selectedCredId.value)
);

const credentialUsers = computed(() =>
  workspace.connections.filter(item => item.credentialRef.id === selectedCredId.value)
);

const activeConnectionAuth = computed<ConnectionEditAuthorization | null>(() => {
  const auth = activeAuth.value;
  const conn = selectedConnection.value;
  if (!auth || !conn) return null;
  if (auth.connectionId !== conn.id || auth.expectedRevision !== conn.revision) return null;
  if (auth.expiresAt <= authNowMs.value) return null;
  if (auth.purpose !== 'edit' && auth.purpose !== 'data-permission') return null;
  return auth;
});

const authRemainingSeconds = computed(() =>
  activeConnectionAuth.value ? Math.max(0, Math.ceil((activeConnectionAuth.value.expiresAt - authNowMs.value) / 1000)) : 0
);

const isFormEditable = computed(() =>
  !selectedConnection.value || !selectedConnection.value.configLocked || !!activeConnectionAuth.value
);

const isLegacyReadonlyProtected = computed(() =>
  selectedConnection.value?.lockStateSource === 'legacyReadonly'
);

const selectedRepairUpdates = computed(() => {
  const out: { connectionId: string; expectedRevision: string; newDisplayName: string }[] = [];
  for (const row of repairRows.value) {
    if (!repairSelected.value[row.connectionId]) continue;
    const candidate = (repairDraftNames.value[row.connectionId] ?? row.proposedDisplayName ?? '').trim();
    if (!candidate) continue;
    out.push({
      connectionId: row.connectionId,
      expectedRevision: row.expectedRevision,
      newDisplayName: candidate,
    });
  }
  return out;
});

let authTimer: number | null = null;
function syncAuthTimer() {
  const shouldTick = app.settingsOpen && !!activeAuth.value;
  if (shouldTick && authTimer === null) {
    authTimer = window.setInterval(() => {
      authNowMs.value = Date.now();
      if (activeAuth.value && activeAuth.value.expiresAt <= authNowMs.value) {
        activeAuth.value = null;
      }
      if (!app.settingsOpen || !activeAuth.value) {
        syncAuthTimer();
      }
    }, 1000);
  } else if (!shouldTick && authTimer !== null) {
    window.clearInterval(authTimer);
    authTimer = null;
  }
}
watch(() => [app.settingsOpen, activeAuth.value] as const, () => syncAuthTimer(), { immediate: true });

onUnmounted(() => {
  if (authTimer !== null) {
    window.clearInterval(authTimer);
    authTimer = null;
  }
  void stopDiagnosticsStream();
  void releaseAuthAndChallenges();
});

async function refreshSelectedQuota(forceRefresh = false) {
  quotaError.value = '';
  if (!selectedConnection.value || !window.workbenchDiagnostics?.quota) {
    quotaSnapshot.value = null;
    return;
  }
  quotaLoading.value = true;
  try {
    quotaSnapshot.value = await window.workbenchDiagnostics.quota({
      connectionId: selectedConnection.value.id,
      scopeKey: 'default',
      refresh: forceRefresh,
    });
  } catch (err) {
    quotaError.value = err instanceof Error ? err.message : '读取配额状态失败';
  } finally {
    quotaLoading.value = false;
  }
}

async function stopDiagnosticsStream() {
  if (stopDiagBatchListener) {
    stopDiagBatchListener();
    stopDiagBatchListener = null;
  }
  try {
    await window.workbenchDiagnostics?.unsubscribe?.();
  } catch {}
}

async function refreshDiagnosticsSnapshot() {
  if (!window.workbenchDiagnostics) return;
  try {
    const [settings, reqRes, errRes, metricsRes] = await Promise.all([
      window.workbenchDiagnostics.getSettings(),
      window.workbenchDiagnostics.query({ kind: 'requests', limit: 200 }),
      window.workbenchDiagnostics.query({ kind: 'errors', limit: 200 }),
      window.workbenchDiagnostics.metrics(),
    ]);
    diagSettings.value = settings;
    diagRequests.value = reqRes.events.filter((e): e is DiagnosticRequestEvent => e.kind === 'request').slice(-200);
    diagErrors.value = errRes.events.filter((e): e is DiagnosticErrorEvent => e.kind === 'error').slice(-200);
    diagMetrics.value = metricsRes;
    diagGap.value = reqRes.gap || errRes.gap;
  } catch (err) {
    sysMessage.value = err instanceof Error ? err.message : '读取诊断信息失败';
  }
}

async function startDiagnosticsStream() {
  if (!window.workbenchDiagnostics) return;
  await stopDiagnosticsStream();
  await refreshDiagnosticsSnapshot();
  stopDiagBatchListener = window.workbenchDiagnostics.onBatch(batch => {
    if (batch.gap) diagGap.value = true;
    const reqs: DiagnosticRequestEvent[] = [];
    const errs: DiagnosticErrorEvent[] = [];
    for (const ev of batch.events) {
      if (ev.kind === 'request') reqs.push(ev);
      else if (ev.kind === 'error') errs.push(ev);
    }
    if (reqs.length) diagRequests.value = [...diagRequests.value, ...reqs].slice(-200);
    if (errs.length) diagErrors.value = [...diagErrors.value, ...errs].slice(-200);
  });
  await window.workbenchDiagnostics.subscribe();
}

async function toggleDiagnosticsPanel() {
  diagPanelOpen.value = !diagPanelOpen.value;
  if (diagPanelOpen.value && app.settingsOpen && navSection.value === 'environment') {
    await startDiagnosticsStream();
  } else {
    await stopDiagnosticsStream();
  }
}

async function toggleTimedDebug() {
  if (!window.workbenchDiagnostics) return;
  const next = !(diagSettings.value?.timedDebugEnabled);
  diagSettings.value = await window.workbenchDiagnostics.setTimedDebug({ enabled: next, durationMinutes: 15 });
}

async function exportDiagnosticsBundle() {
  if (!window.workbenchDiagnostics) return;
  try {
    const bundle = await window.workbenchDiagnostics.exportBundle({ limit: 200 });
    const text = JSON.stringify(bundle, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bucketview-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    sysMessage.value = err instanceof Error ? err.message : '导出诊断包失败';
  }
}

async function copyErrorId(errorId: string) {
  try {
    await navigator.clipboard.writeText(errorId);
    diagCopiedId.value = errorId;
  } catch {
    diagCopiedId.value = errorId;
  }
}

const filteredDiagRequests = computed(() => {
  const list = diagStatusFilter.value === 'all'
    ? diagRequests.value
    : diagRequests.value.filter(r => r.status === diagStatusFilter.value);
  return [...list].reverse();
});

const visibleDiagErrors = computed(() => [...diagErrors.value].reverse());

function formatBps(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return '—';
  if (bps < 1024) return `${bps} B/s`;
  if (bps < 1048576) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${(bps / 1048576).toFixed(2)} MB/s`;
}

async function releaseAuthAndChallenges() {
  const chId = pendingChallenge.value?.challengeId;
  const tok = activeAuth.value?.authorizationToken;
  pendingChallenge.value = null;
  activeAuth.value = null;
  challengeTypedName.value = '';
  challengeError.value = '';
  if ((chId || tok) && window.workbenchConnections?.cancelChallenge) {
    try {
      await window.workbenchConnections.cancelChallenge({ challengeId: chId, authorizationToken: tok });
    } catch {}
  }
}

async function refreshHistoryAndTombstones(connectionId?: string | null) {
  try {
    if (connectionId && window.workbenchConnections?.history) {
      connectionHistory.value = await window.workbenchConnections.history({ connectionId });
    } else {
      connectionHistory.value = [];
    }
    if (window.workbenchConnections?.tombstones) {
      tombstones.value = await window.workbenchConnections.tombstones();
    }
  } catch {
    connectionHistory.value = [];
  }
}

function resetAdvancedToDefaults() {
  advChunkSize.value = '';
  advUploadCutoff.value = '';
  advCopyCutoff.value = '';
  advUploadConcurrency.value = '';
  advListChunk.value = '';
  advAcl.value = '';
  advStorageClass.value = '';
  advSse.value = '';
  advDisableChecksum.value = false;
  advRequesterPays.value = false;
  advNoCheckBucket.value = false;
}

function selectS3Provider(nextProvider: string) {
  s3Provider.value = nextProvider;
  const isUntouchedNew =
    !editingId.value &&
    (!endpoint.value.trim() || endpoint.value.trim() === 'https://' || endpoint.value.trim() === 'http://');
  if (isUntouchedNew) {
    const template = S3_PROVIDER_CATALOG.find(item => item.id === nextProvider);
    if (template) {
      if (nextProvider !== 'Other') endpoint.value = template.endpointHint;
      region.value = template.defaultRegion;
      pathStyle.value = template.defaultPathStyle;
    }
    templateDiffs.value = [];
    pendingTemplateProvider.value = null;
    dirty.value = true;
    return;
  }
  const { template, conflicts } = previewProviderTemplateApplication(
    { endpoint: endpoint.value, region: region.value, pathStyle: pathStyle.value },
    nextProvider,
  );
  if ((!endpoint.value.trim() || endpoint.value.trim() === 'https://') && nextProvider !== 'Other') {
    endpoint.value = template.endpointHint;
  }
  if (!region.value.trim() || region.value.trim() === 'us-east-1') {
    region.value = template.defaultRegion;
  }
  if (conflicts.length > 0) {
    templateDiffs.value = conflicts;
    pendingTemplateProvider.value = nextProvider;
  } else {
    templateDiffs.value = [];
    pendingTemplateProvider.value = null;
    pathStyle.value = template.defaultPathStyle;
  }
  dirty.value = true;
}

function applyTemplateOverwrite() {
  const providerId = pendingTemplateProvider.value || s3Provider.value;
  const template = S3_PROVIDER_CATALOG.find(item => item.id === providerId);
  if (template) {
    if (providerId !== 'Other') endpoint.value = template.endpointHint;
    region.value = template.defaultRegion;
    pathStyle.value = template.defaultPathStyle;
  }
  templateDiffs.value = [];
  pendingTemplateProvider.value = null;
}

function dismissTemplateDiffs() {
  templateDiffs.value = [];
  pendingTemplateProvider.value = null;
}

function loadConnectionIntoForm(conn?: S3StorageConnection) {
  connMessage.value = '';
  connError.value = false;
  dirty.value = false;
  probeResult.value = null;
  probeLoading.value = false;
  templateDiffs.value = [];
  pendingTemplateProvider.value = null;
  confirmDataWritePromo.value = false;
  if (!conn || activeAuth.value?.connectionId !== conn.id || activeAuth.value?.expectedRevision !== conn.revision) {
    void releaseAuthAndChallenges();
  }
  if (!conn) {
    editingId.value = null;
    expectedRevision.value = null;
    displayName.value = '';
    group.value = '默认分组';
    s3Provider.value = 'Other';
    endpoint.value = 'https://';
    region.value = 'us-east-1';
    pathStyle.value = true;
    enabled.value = true;
    configLocked.value = true;
    dataReadOnly.value = false;
    scopeKind.value = 'bucket';
    scopeBucket.value = '';
    scopePrefix.value = '';
    defaultPath.value = '';
    lifetime.value = 'persistent';
    credentialMode.value = 'inline';
    selectedCredForConn.value = app.credentials[0]?.id || '';
    inlineAccessKeyId.value = '';
    inlineAccessKeySecret.value = '';
    resetAdvancedToDefaults();
    void refreshHistoryAndTombstones(null);
    return;
  }
  editingId.value = conn.id;
  expectedRevision.value = conn.revision;
  displayName.value = conn.displayName;
  group.value = conn.group || '默认分组';
  s3Provider.value = conn.publicConfig.s3Provider || 'Other';
  endpoint.value = conn.publicConfig.endpoint;
  region.value = conn.publicConfig.region;
  pathStyle.value = conn.publicConfig.pathStyle ?? true;
  const adv = conn.publicConfig.advancedConfig;
  advChunkSize.value = adv?.chunkSize || '';
  advUploadCutoff.value = adv?.uploadCutoff || '';
  advCopyCutoff.value = adv?.copyCutoff || '';
  advUploadConcurrency.value = adv?.uploadConcurrency !== undefined ? String(adv.uploadConcurrency) : '';
  advListChunk.value = adv?.listChunk !== undefined ? String(adv.listChunk) : '';
  advAcl.value = adv?.acl || '';
  advStorageClass.value = adv?.storageClass || '';
  advSse.value = adv?.serverSideEncryption || '';
  advDisableChecksum.value = !!adv?.disableChecksum;
  advRequesterPays.value = !!adv?.requesterPays;
  advNoCheckBucket.value = !!adv?.noCheckBucket;
  enabled.value = conn.enabled;
  configLocked.value = conn.configLocked;
  dataReadOnly.value = Boolean(conn.dataReadOnly);
  if (conn.scopePolicy.kind === 'allAuthorizedBuckets') {
    scopeKind.value = 'all';
    scopeBucket.value = conn.defaultLocation?.container || '';
    scopePrefix.value = '';
  } else if (conn.scopePolicy.kind === 'prefix') {
    scopeKind.value = 'prefix';
    scopeBucket.value = conn.scopePolicy.bucket;
    scopePrefix.value = conn.scopePolicy.prefix;
  } else {
    scopeKind.value = 'bucket';
    scopeBucket.value = conn.scopePolicy.bucket;
    scopePrefix.value = '';
  }
  defaultPath.value = conn.defaultLocation?.rawPath || '';
  lifetime.value = conn.credentialRef.lifetime;
  credentialMode.value = 'keep';
  selectedCredForConn.value = conn.credentialRef.id;
  inlineAccessKeyId.value = '';
  inlineAccessKeySecret.value = '';
  quotaSnapshot.value = null;
  quotaError.value = '';
  void refreshHistoryAndTombstones(conn.id);
  void refreshSelectedQuota(false);
}

watch(() => app.settingsOpen, async open => {
  if (!open) {
    diagPanelOpen.value = false;
    await stopDiagnosticsStream();
    await releaseAuthAndChallenges();
    return;
  }
  const requested = app.settingsManagerTab;
  app.settingsManagerTab = '';
  if (requested === '本地目录') {
    navSection.value = 'general';
    connSubView.value = 'connections';
  } else if (requested === '凭据') {
    navSection.value = 'connections';
    connSubView.value = 'credentials';
  } else if (requested === '迁移与修复') {
    navSection.value = 'connections';
    connSubView.value = 'repair';
  } else {
    navSection.value = 'connections';
    connSubView.value = 'connections';
  }
  const systemPromise = refreshSystemAndPlugins();
  await app.refreshAll();
  if (connSubView.value === 'repair' && !repairRows.value.length) {
    void scanNameRepair();
  }
  const targetId = app.settingsConnectionId
    || (workspace.source?.endpointRef.kind === 'connection' ? workspace.source.endpointRef.connectionId : '')
    || workspace.connections[0]?.id
    || '';
  app.settingsConnectionId = '';
  loadConnectionIntoForm(workspace.connections.find(item => item.id === targetId));
  if (!selectedCredId.value && app.credentials[0]) selectedCredId.value = app.credentials[0].id;
  await systemPromise;
}, { immediate: true });

watch(navSection, nextNav => {
  if (app.settingsOpen && nextNav === 'environment') {
    void refreshSystemAndPlugins();
  }
  if (!app.settingsOpen || nextNav !== 'environment' || !diagPanelOpen.value) {
    void stopDiagnosticsStream();
  } else if (diagPanelOpen.value) {
    void startDiagnosticsStream();
  }
});

watch(() => app.settingsConnectionId, id => {
  if (!id) return;
  if (!app.settingsOpen) {
    app.settingsOpen = true;
    return;
  }
  navSection.value = 'connections';
  connSubView.value = 'connections';
  loadConnectionIntoForm(workspace.connections.find(item => item.id === id));
  app.settingsConnectionId = '';
}, { immediate: true });

function setOpen(value: boolean) {
  if (!value && dirty.value) {
    app.confirmAction('放弃未保存连接草稿？', '关闭配置中心不会保存当前未提交修改，且将清除当前编辑授权。', () => {
      dirty.value = false;
      void releaseAuthAndChallenges();
      app.settingsOpen = false;
    });
    return;
  }
  if (!value) void releaseAuthAndChallenges();
  app.settingsOpen = value;
}

function describeLockError(code: string): string {
  const map: Record<string, string> = {
    CONNECTION_CONFIG_LOCKED: '连接配置已锁定，须先输入当前连接显示名解锁。',
    CHALLENGE_DISPLAY_NAME_MISMATCH: '输入的连接显示名与目标不一致，请核对后重试。',
    CHALLENGE_EXPIRED: '确认已超时失效，请重新发起。',
    CHALLENGE_UNAVAILABLE: '确认请求不存在或已被使用，请重新发起。',
    AUTHORIZATION_INVALID: '编辑或操作授权无效或已过期，请重新验证解锁。',
    UNLOCK_AUTHORIZATION_REQUIRED: '请先输入连接名称确认解锁。',
    LEGACY_READONLY_PROTECTED: '旧版只读导入连接受源规则保护，不可变更为可写。',
    CREDENTIAL_RESELECT_REQUIRED: '该历史版本原引用的凭据已删除，请在下方选择替代的持久化凭据。',
    CONNECTION_REVISION_CONFLICT: '连接版本已变更，已重新加载最新状态。',
    CREDENTIAL_REFERENCED_BY_HISTORY: '该凭据被历史或回收站版本引用，请确认强制删除选项。',
    CREDENTIAL_IN_USE: '该凭据仍被活跃连接或运行任务引用，禁止删除。',
  };
  for (const [key, label] of Object.entries(map)) {
    if (code.includes(key)) return label;
  }
  return '操作未能完成，请核对输入与状态后重试。';
}

async function runReadOnlyProbe() {
  const conn = selectedConnection.value;
  if (!conn || probeLoading.value) return;
  probeLoading.value = true;
  probeResult.value = null;
  try {
    probeResult.value = await app.testSavedConnection(conn.id, conn.revision);
  } catch (err) {
    probeResult.value = {
      ok: false,
      reachable: false,
      accessMode: 'readProbeOnly',
      scopeKind: conn.scopePolicy.kind,
      checkedAt: new Date().toISOString(),
      latencyMs: 0,
      summary: describeLockError(err instanceof Error ? err.message : 'ENDPOINT_UNREACHABLE'),
      errorCode: err instanceof Error ? err.message : 'ENDPOINT_UNREACHABLE',
    };
  } finally {
    probeLoading.value = false;
  }
}

async function acknowledgeLegacyLockReview() {
  const conn = selectedConnection.value;
  if (!conn || reviewClearing.value) return;
  reviewClearing.value = true;
  connMessage.value = '';
  try {
    const updated = await app.clearLegacyLockReview(conn.id, conn.revision);
    loadConnectionIntoForm(updated);
    await refreshHistoryAndTombstones(updated.id);
    connError.value = false;
    connMessage.value = '已确认保留只读保护并清除复核提醒。';
  } catch (err) {
    connError.value = true;
    connMessage.value = describeLockError(err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED');
  } finally {
    reviewClearing.value = false;
  }
}

async function startUnlockChallenge(purpose: ConnectionUnlockPurpose) {
  const conn = selectedConnection.value;
  if (!conn) return;
  connMessage.value = '';
  challengeError.value = '';
  challengeTypedName.value = '';
  try {
    const ch = await window.workbenchConnections.requestChallenge({
      connectionId: conn.id,
      expectedRevision: conn.revision,
      purpose,
    });
    pendingChallenge.value = {
      challengeId: ch.challengeId,
      connectionId: conn.id,
      expectedRevision: conn.revision,
      purpose,
      targetDisplayName: conn.displayName,
      expiresAt: ch.expiresAt,
      title: purpose === 'edit'
        ? '验证解锁编辑权限（保存后自动重锁）'
        : purpose === 'data-permission'
          ? '高风险确认：解除只读保护并允许写入'
          : '验证删除连接',
    };
  } catch (err) {
    connError.value = true;
    connMessage.value = describeLockError(err instanceof Error ? err.message : 'UNLOCK_AUTHORIZATION_REQUIRED');
  }
}

async function startHistoryRestore(entry: ConnectionHistoryEntry) {
  const conn = selectedConnection.value;
  if (!conn) return;
  const promoteWritable = Boolean(conn.dataReadOnly) && !entry.snapshot.dataReadOnly;
  if (promoteWritable && conn.lockStateSource === 'legacyReadonly') {
    connError.value = true;
    connMessage.value = describeLockError('LEGACY_READONLY_PROTECTED');
    return;
  }
  challengeError.value = '';
  challengeTypedName.value = '';
  challengeReplacementCredId.value = app.credentials.find(c => c.lifetime === 'persistent')?.id || '';
  try {
    const ch = await window.workbenchConnections.requestChallenge({
      connectionId: conn.id,
      expectedRevision: conn.revision,
      purpose: 'restore',
    });
    pendingChallenge.value = {
      challengeId: ch.challengeId,
      connectionId: conn.id,
      expectedRevision: conn.revision,
      purpose: 'restore',
      targetDisplayName: conn.displayName,
      expiresAt: ch.expiresAt,
      title: promoteWritable
        ? `恢复历史可写版本（将同时解除只读保护：${entry.snapshot.displayName}）`
        : `恢复历史版本（${entry.snapshot.displayName}）`,
      historyId: entry.historyId,
      isTombstone: false,
      credentialDeleted: entry.credentialStatus === 'deleted',
      promoteWritable,
    };
  } catch (err) {
    connError.value = true;
    connMessage.value = describeLockError(err instanceof Error ? err.message : 'CONNECTION_REVISION_CONFLICT');
  }
}

async function startTombstoneAction(tomb: ConnectionTombstoneEntry, purpose: 'restore' | 'delete') {
  challengeError.value = '';
  challengeTypedName.value = '';
  challengeReplacementCredId.value = app.credentials.find(c => c.lifetime === 'persistent')?.id || '';
  try {
    const ch = await window.workbenchConnections.requestChallenge({
      connectionId: tomb.connectionId,
      expectedRevision: tomb.finalRevision,
      purpose,
    });
    pendingChallenge.value = {
      challengeId: ch.challengeId,
      connectionId: tomb.connectionId,
      expectedRevision: tomb.finalRevision,
      purpose,
      targetDisplayName: tomb.displayName,
      expiresAt: ch.expiresAt,
      title: purpose === 'restore'
        ? `从回收站恢复连接「${tomb.displayName}」`
        : `彻底清除回收站连接「${tomb.displayName}」`,
      isTombstone: true,
      credentialDeleted: tomb.credentialStatus === 'deleted',
    };
  } catch (err) {
    connError.value = true;
    connMessage.value = describeLockError(err instanceof Error ? err.message : 'CONNECTION_REVISION_CONFLICT');
  }
}

async function submitPendingChallenge() {
  const ch = pendingChallenge.value;
  if (!ch || challengeSubmitting.value) return;
  challengeError.value = '';
  challengeSubmitting.value = true;
  try {
    const auth = await window.workbenchConnections.confirmChallenge({
      challengeId: ch.challengeId,
      typedDisplayName: challengeTypedName.value.trim(),
    });
    if (ch.purpose === 'edit' || ch.purpose === 'data-permission') {
      if (ch.historyId && ch.promoteWritable && ch.restoreAuthorizationToken) {
        const replacementCred = ch.credentialDeleted
          ? app.credentials.find(c => c.id === challengeReplacementCredId.value)
          : undefined;
        if (ch.credentialDeleted && !replacementCred) {
          challengeError.value = '请选择有效的持久化替换凭据。';
          return;
        }
        const restored = await app.restoreConnectionHistory({
          connectionId: ch.connectionId,
          expectedRevision: ch.expectedRevision,
          historyId: ch.historyId,
          authorizationToken: ch.restoreAuthorizationToken,
          dataPermissionAuthorizationToken: auth.authorizationToken,
          confirmDataWritePromotion: true,
          ...(replacementCred ? { replacementCredentialSelection: { id: replacementCred.id, revision: replacementCred.revision } } : {}),
        });
        pendingChallenge.value = null;
        challengeTypedName.value = '';
        loadConnectionIntoForm(restored);
        connError.value = false;
        connMessage.value = '已恢复为新建递增修订并自动锁定配置。';
        return;
      }
      activeAuth.value = auth;
      if (ch.purpose === 'data-permission') {
        dataReadOnly.value = false;
        confirmDataWritePromo.value = true;
      }
      pendingChallenge.value = null;
      challengeTypedName.value = '';
      connError.value = false;
      connMessage.value = ch.purpose === 'data-permission'
        ? '已取得写权限变更授权，请核对配置后点击「保存配置」生效并重锁。'
        : '配置已临时解锁（5 分钟内有效，保存后将自动重锁）。';
      return;
    }
    if (ch.purpose === 'delete') {
      if (ch.isTombstone) {
        await window.workbenchConnections.purgeTombstone({
          connectionId: ch.connectionId,
          finalRevision: ch.expectedRevision,
          authorizationToken: auth.authorizationToken,
        });
        pendingChallenge.value = null;
        await Promise.all([refreshHistoryAndTombstones(editingId.value), app.refreshBookmarks()]);
        connError.value = false;
        connMessage.value = '已永久清除回收站记录。';
      } else {
        await app.removeConnection(ch.connectionId, ch.expectedRevision, auth.authorizationToken);
        pendingChallenge.value = null;
        loadConnectionIntoForm(workspace.connections[0]);
        await refreshHistoryAndTombstones(workspace.connections[0]?.id ?? null);
        connError.value = false;
        connMessage.value = '连接已删除并归档至回收站，可按原身份恢复。';
      }
      return;
    }
    if (ch.purpose === 'restore') {
      if (ch.promoteWritable && !ch.isTombstone) {
        const promoCh = await window.workbenchConnections.requestChallenge({
          connectionId: ch.connectionId,
          expectedRevision: ch.expectedRevision,
          purpose: 'data-permission',
        });
        pendingChallenge.value = {
          ...ch,
          challengeId: promoCh.challengeId,
          purpose: 'data-permission',
          expiresAt: promoCh.expiresAt,
          title: `高风险二次确认：恢复历史可写版本并解除只读保护「${ch.targetDisplayName}」`,
          restoreAuthorizationToken: auth.authorizationToken,
        };
        challengeTypedName.value = '';
        return;
      }
      const replacementCred = ch.credentialDeleted
        ? app.credentials.find(c => c.id === challengeReplacementCredId.value)
        : undefined;
      if (ch.credentialDeleted && !replacementCred) {
        challengeError.value = '请选择有效的持久化替换凭据。';
        return;
      }
      const restored = ch.isTombstone
        ? await app.restoreConnectionTombstone({
            connectionId: ch.connectionId,
            finalRevision: ch.expectedRevision,
            authorizationToken: auth.authorizationToken,
            ...(replacementCred ? { replacementCredentialSelection: { id: replacementCred.id, revision: replacementCred.revision } } : {}),
          })
        : await app.restoreConnectionHistory({
            connectionId: ch.connectionId,
            expectedRevision: ch.expectedRevision,
            historyId: ch.historyId!,
            authorizationToken: auth.authorizationToken,
            ...(replacementCred ? { replacementCredentialSelection: { id: replacementCred.id, revision: replacementCred.revision } } : {}),
          });
      pendingChallenge.value = null;
      connSubView.value = 'connections';
      loadConnectionIntoForm(restored);
      connError.value = false;
      connMessage.value = '已恢复为新建递增修订并自动锁定配置。';
      return;
    }
    if (ch.purpose === 'credential-change' && ch.rotatePayload) {
      const rp = ch.rotatePayload;
      const nextCollected = [...rp.collected, { id: ch.connectionId, expectedRevision: ch.expectedRevision, authorizationToken: auth.authorizationToken }];
      if (rp.remainingLocked.length > 0) {
        const [nextConn, ...restLocked] = rp.remainingLocked;
        const nextCh = await window.workbenchConnections.requestChallenge({
          connectionId: nextConn.id,
          expectedRevision: nextConn.revision,
          purpose: 'credential-change',
        });
        pendingChallenge.value = {
          challengeId: nextCh.challengeId,
          connectionId: nextConn.id,
          expectedRevision: nextConn.revision,
          purpose: 'credential-change',
          targetDisplayName: nextConn.displayName,
          expiresAt: nextCh.expiresAt,
          title: `确认轮换已锁定连接凭据：${nextConn.displayName}`,
          rotatePayload: { ...rp, remainingLocked: restLocked, collected: nextCollected },
        };
        challengeTypedName.value = '';
        return;
      }
      await window.workbenchCredentials.rotate({
        id: rp.credId,
        expectedRevision: rp.credRevision,
        credentials: rp.credentials,
        connections: nextCollected,
      });
      pendingChallenge.value = null;
      challengeTypedName.value = '';
      await app.refreshAll();
      for (const item of nextCollected) workspace.resetConnection(item.id);
      rotationSelection.value = [];
      rotateKeyId.value = '';
      rotateKeySecret.value = '';
      credError.value = false;
      credMessage.value = '凭据修订已原子轮换并保留所有连接锁定状态。';
    }
  } catch (err) {
    challengeError.value = describeLockError(err instanceof Error ? err.message : 'AUTHORIZATION_INVALID');
  } finally {
    challengeSubmitting.value = false;
  }
}

async function relockNow() {
  const conn = selectedConnection.value;
  await releaseAuthAndChallenges();
  if (conn && !conn.configLocked) {
    try {
      const locked = await app.lockConnection(conn.id, conn.revision);
      loadConnectionIntoForm(locked);
    } catch {}
  } else if (conn) {
    loadConnectionIntoForm(conn);
  }
  connError.value = false;
  connMessage.value = '已清除临时编辑授权并重新锁定配置。';
}

async function scanNameRepair() {
  repairLoading.value = true;
  repairMessage.value = '';
  repairError.value = false;
  try {
    const rows = await app.previewLegacyNameRepair();
    repairRows.value = rows;
    const nextSel: Record<string, boolean> = {};
    const nextDrafts: Record<string, string> = {};
    for (const row of rows) {
      nextSel[row.connectionId] = row.defaultSelected;
      nextDrafts[row.connectionId] = row.proposedDisplayName || '';
    }
    repairSelected.value = nextSel;
    repairDraftNames.value = nextDrafts;
    const safeCount = rows.filter(r => r.status === 'autoSafe').length;
    repairMessage.value = `已扫描 ${rows.length} 条当前连接，其中 ${safeCount} 条可一对一安全自动回填。`;
  } catch {
    repairError.value = true;
    repairMessage.value = '扫描旧版配置失败，请重试。';
  } finally {
    repairLoading.value = false;
  }
}

function selectAllSafeRepairs() {
  const nextSel: Record<string, boolean> = { ...repairSelected.value };
  for (const row of repairRows.value) {
    nextSel[row.connectionId] = row.status === 'autoSafe';
  }
  repairSelected.value = nextSel;
}

async function commitNameRepairBatch() {
  const updates = selectedRepairUpdates.value;
  if (!updates.length) return;
  repairLoading.value = true;
  repairMessage.value = '';
  repairError.value = false;
  try {
    const res = await app.applyLegacyNameRepair(updates);
    await scanNameRepair();
    repairError.value = false;
    repairMessage.value = `已原子回填 ${res.updatedCount} 条连接名称并写入修改记录（加密凭据与锁定策略未改）。`;
  } catch (err) {
    repairError.value = true;
    repairMessage.value = `原子提交失败：${describeLockError(err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED')}`;
  } finally {
    repairLoading.value = false;
  }
}

async function saveConnection() {
  connMessage.value = '';
  connError.value = true;
  if (!isFormEditable.value) {
    connMessage.value = '连接配置已锁定，请先点击「验证解锁编辑」并输入连接名称确认。';
    return;
  }
  const existing = selectedConnection.value;
  const promotingWritable = Boolean(existing?.dataReadOnly) && !dataReadOnly.value;
  if (promotingWritable) {
    if (isLegacyReadonlyProtected.value) {
      connMessage.value = describeLockError('LEGACY_READONLY_PROTECTED');
      return;
    }
    if (activeConnectionAuth.value?.purpose !== 'data-permission' || !confirmDataWritePromo.value) {
      await startUnlockChallenge('data-permission');
      return;
    }
  }
  if (!displayName.value.trim()) {
    connMessage.value = '请填写连接名称。';
    return;
  }
  const ep = endpoint.value.trim();
  let useSSL = true;
  try {
    const parsed = new URL(ep);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error();
    }
    useSSL = parsed.protocol === 'https:';
  } catch {
    connMessage.value = 'Endpoint 须为有效 HTTP(S) URL，不得包含用户名、密码或查询参数。';
    return;
  }
  const scopePolicy: S3ScopePolicy = scopeKind.value === 'all'
    ? { kind: 'allAuthorizedBuckets' }
    : scopeKind.value === 'prefix'
      ? { kind: 'prefix', bucket: scopeBucket.value.trim(), prefix: scopePrefix.value }
      : { kind: 'bucket', bucket: scopeBucket.value.trim() };

  if (scopeKind.value === 'all' && !scopeBucket.value.trim() && defaultPath.value.trim()) {
    connMessage.value = '未指定默认 Bucket 时，默认打开路径必须留空。';
    return;
  }

  const defaultLocation = scopeKind.value === 'all' && !scopeBucket.value.trim()
    ? null
    : {
        container: scopeBucket.value.trim(),
        rawPath: scopeKind.value === 'prefix' && !defaultPath.value ? scopePrefix.value : defaultPath.value,
      };

  const advancedDraft: Record<string, unknown> = {};
  if (advChunkSize.value.trim()) advancedDraft.chunkSize = advChunkSize.value.trim();
  if (advUploadCutoff.value.trim()) advancedDraft.uploadCutoff = advUploadCutoff.value.trim();
  if (advCopyCutoff.value.trim()) advancedDraft.copyCutoff = advCopyCutoff.value.trim();
  if (advUploadConcurrency.value.trim()) advancedDraft.uploadConcurrency = Number(advUploadConcurrency.value.trim());
  if (advListChunk.value.trim()) advancedDraft.listChunk = Number(advListChunk.value.trim());
  if (advAcl.value) advancedDraft.acl = advAcl.value;
  if (advStorageClass.value) advancedDraft.storageClass = advStorageClass.value;
  if (advSse.value) advancedDraft.serverSideEncryption = advSse.value;
  if (advDisableChecksum.value) advancedDraft.disableChecksum = true;
  if (advRequesterPays.value) advancedDraft.requesterPays = true;
  if (advNoCheckBucket.value) advancedDraft.noCheckBucket = true;

  const payload: any = {
    connectionId: editingId.value,
    expectedRevision: expectedRevision.value,
    displayName: displayName.value.trim(),
    group: group.value.trim() || '默认分组',
    enabled: enabled.value,
    configLocked: true,
    dataReadOnly: dataReadOnly.value,
    ...(activeConnectionAuth.value ? { authorizationToken: activeConnectionAuth.value.authorizationToken } : {}),
    ...(confirmDataWritePromo.value ? { confirmDataWritePromotion: true } : {}),
    publicConfig: {
      endpoint: ep,
      region: region.value.trim() || 'us-east-1',
      useSSL,
      pathStyle: pathStyle.value,
      ...(s3Provider.value && s3Provider.value !== 'Other' ? { s3Provider: s3Provider.value } : {}),
      ...(Object.keys(advancedDraft).length ? { advancedConfig: advancedDraft as S3AdvancedConfig } : {}),
    },
    scopePolicy,
    defaultLocation,
    lifetime: lifetime.value,
  };

  if (credentialMode.value === 'existing') {
    const chosen = app.credentials.find(item => item.id === selectedCredForConn.value);
    if (!chosen) {
      connMessage.value = '请选择有效的共享凭据。';
      return;
    }
    if (chosen.lifetime !== lifetime.value) {
      connMessage.value = '所选凭据保存周期与连接不一致。';
      return;
    }
    payload.credentialSelection = { id: chosen.id, revision: chosen.revision };
  } else if (credentialMode.value === 'inline') {
    if (!inlineAccessKeyId.value.trim() || !inlineAccessKeySecret.value) {
      connMessage.value = '请填写 Access Key ID 与 Access Key Secret。';
      return;
    }
    payload.credentials = {
      accessKeyId: inlineAccessKeyId.value.trim(),
      accessKeySecret: inlineAccessKeySecret.value,
    };
  }

  try {
    createS3StorageConnection({
      schemaVersion: 1,
      provider: 's3',
      id: editingId.value || 'validate-preview',
      displayName: payload.displayName,
      group: payload.group,
      enabled: payload.enabled,
      configLocked: true,
      dataReadOnly: payload.dataReadOnly,
      revision: expectedRevision.value || 'r1',
      source: { kind: 'managed' },
      publicConfig: payload.publicConfig,
      credentialRef: { id: 'c1', revision: 'cr1', lifetime: payload.lifetime },
      scopePolicy,
      scopeRevision: 'sr1',
      defaultLocation: defaultLocation ? { ...defaultLocation, connectionId: editingId.value || 'validate-preview', scopeRevision: 'sr1' } : null,
    });
    const saved = await app.saveConnection(payload);
    activeAuth.value = null;
    confirmDataWritePromo.value = false;
    loadConnectionIntoForm(saved);
    connError.value = false;
    connMessage.value = saved.credentialRef.lifetime === 'persistent'
      ? '连接已加密持久化保存，相关浏览会话已重置并自动重锁配置。'
      : '仅会话连接已发布，配置保持默认锁定，退出应用后不会保存。';
  } catch (err) {
    const code = err instanceof Error ? err.message : 'CONNECTION_SAVE_FAILED';
    connMessage.value = `保存失败：${describeLockError(code)}`;
  }
}

function deleteSelectedConnection() {
  const conn = selectedConnection.value;
  if (!conn) return;
  if (conn.configLocked) {
    void startUnlockChallenge('delete');
    return;
  }
  app.confirmAction('删除此连接？', '将关闭该连接已打开的标签页并移入回收站，不会删除云端存储桶中的文件。', async () => {
    try {
      await app.removeConnection(conn.id, conn.revision);
      loadConnectionIntoForm(workspace.connections[0]);
      await refreshHistoryAndTombstones(workspace.connections[0]?.id ?? null);
      connError.value = false;
      connMessage.value = '连接已删除并归档至回收站。';
    } catch (err) {
      connError.value = true;
      connMessage.value = `删除失败：${describeLockError(err instanceof Error ? err.message : 'CONNECTION_DELETE_FAILED')}`;
    }
  });
}

async function createCredential() {
  credMessage.value = '';
  credError.value = true;
  if (!credLabel.value.trim() || !newCredKeyId.value.trim() || !newCredKeySecret.value) {
    credMessage.value = '请填写凭据名称、Access Key ID 与 Secret。';
    return;
  }
  try {
    const created = await window.workbenchCredentials.create({
      label: credLabel.value.trim(),
      lifetime: credLifetime.value,
      credentials: { accessKeyId: newCredKeyId.value.trim(), accessKeySecret: newCredKeySecret.value },
    });
    await app.refreshCredentials();
    selectedCredId.value = created.id;
    credLabel.value = '';
    newCredKeyId.value = '';
    newCredKeySecret.value = '';
    credError.value = false;
    credMessage.value = '共享凭据已创建（密钥由系统安全加密存储保护，不可明文回显）。';
  } catch {
    credMessage.value = '创建凭据失败，请检查输入参数。';
  }
}

async function renameCredential() {
  const cred = selectedCredential.value;
  if (!cred || !credLabel.value.trim()) return;
  credMessage.value = '';
  credError.value = true;
  try {
    await window.workbenchCredentials.rename({
      id: cred.id,
      expectedMetadataRevision: cred.metadataRevision,
      label: credLabel.value.trim(),
    });
    await app.refreshCredentials();
    credLabel.value = '';
    credError.value = false;
    credMessage.value = '凭据名称已更新。';
  } catch {
    credMessage.value = '更新凭据名称失败。';
  }
}

async function rotateCredential() {
  const cred = selectedCredential.value;
  if (!cred) return;
  credMessage.value = '';
  credError.value = true;
  if (!rotateKeyId.value.trim() || !rotateKeySecret.value) {
    credMessage.value = '请输入新的 Access Key ID 与 Secret 用于轮换。';
    return;
  }
  const selectedConns = rotationSelection.value
    .map(id => workspace.connections.find(item => item.id === id))
    .filter((item): item is S3StorageConnection => !!item);
  const lockedTargets = selectedConns.filter(item => item.configLocked);
  const unlockedTargets = selectedConns
    .filter(item => !item.configLocked)
    .map(item => ({ id: item.id, expectedRevision: item.revision }));
  if (lockedTargets.length > 0) {
    const [firstLocked, ...restLocked] = lockedTargets;
    try {
      const ch = await window.workbenchConnections.requestChallenge({
        connectionId: firstLocked.id,
        expectedRevision: firstLocked.revision,
        purpose: 'credential-change',
      });
      pendingChallenge.value = {
        challengeId: ch.challengeId,
        connectionId: firstLocked.id,
        expectedRevision: firstLocked.revision,
        purpose: 'credential-change',
        targetDisplayName: firstLocked.displayName,
        expiresAt: ch.expiresAt,
        title: `确认轮换已锁定连接凭据：${firstLocked.displayName}`,
        rotatePayload: {
          credId: cred.id,
          credRevision: cred.revision,
          credentials: { accessKeyId: rotateKeyId.value.trim(), accessKeySecret: rotateKeySecret.value },
          remainingLocked: restLocked,
          collected: unlockedTargets,
        },
      };
      challengeTypedName.value = '';
      challengeError.value = '';
      return;
    } catch (err) {
      credMessage.value = `无法发起解锁验证：${describeLockError(err instanceof Error ? err.message : 'CREDENTIAL_OPERATION_FAILED')}`;
      return;
    }
  }
  try {
    await window.workbenchCredentials.rotate({
      id: cred.id,
      expectedRevision: cred.revision,
      credentials: { accessKeyId: rotateKeyId.value.trim(), accessKeySecret: rotateKeySecret.value },
      connections: unlockedTargets,
    });
    await app.refreshAll();
    for (const item of selectedConns) workspace.resetConnection(item.id);
    rotationSelection.value = [];
    rotateKeyId.value = '';
    rotateKeySecret.value = '';
    credError.value = false;
    credMessage.value = '凭据修订已原子轮换，所选连接会话已重置。';
  } catch (err) {
    credMessage.value = `轮换失败：${describeLockError(err instanceof Error ? err.message : 'CREDENTIAL_OPERATION_FAILED')}`;
  }
}

function deleteCredential() {
  const cred = selectedCredential.value;
  if (!cred) return;
  const histRefs = cred.historyReferenceCount ?? 0;
  const tombRefs = cred.tombstoneReferenceCount ?? 0;
  const hasSecondary = histRefs > 0 || tombRefs > 0;
  const detail = hasSecondary
    ? `该凭据未被活跃连接使用，但仍被 ${histRefs} 条修改历史与 ${tombRefs} 条回收站连接引用。确认删除后，恢复这些历史版本时须重新指定有效凭据。`
    : '如仍被连接或运行中任务引用，系统将拒绝删除。';
  app.confirmAction(hasSecondary ? '确认删除历史引用凭据？' : '删除未引用凭据？', detail, async () => {
    credMessage.value = '';
    credError.value = true;
    try {
      await window.workbenchCredentials.remove({
        id: cred.id,
        expectedMetadataRevision: cred.metadataRevision,
        ...(hasSecondary ? { confirmHistoryRemoval: true } : {}),
      });
      await app.refreshCredentials();
      await refreshHistoryAndTombstones(editingId.value);
      selectedCredId.value = app.credentials[0]?.id || '';
      credError.value = false;
      credMessage.value = hasSecondary
        ? '凭据已删除，关联历史版本已标记为需重选凭据。'
        : '凭据已删除。';
    } catch (err) {
      credMessage.value = `删除失败：${describeLockError(err instanceof Error ? err.message : 'CREDENTIAL_OPERATION_FAILED')}`;
    }
  });
}

async function pickLocalRoot() {
  rootMessage.value = '';
  rootError.value = false;
  const res = await window.workbenchLocalRoots.pick();
  if (!res.success) {
    rootError.value = true;
    rootMessage.value = `登记失败：${app.describeS3OpsError(res.error)}`;
    return;
  }
  if (!res.value) return;
  await workspace.refreshCatalog();
  rootMessage.value = `已登记本地目录：${res.value.path}`;
}

async function addLocalRootManual() {
  rootMessage.value = '';
  rootError.value = false;
  if (!manualRootPath.value.trim()) {
    rootError.value = true;
    rootMessage.value = '请输入本机绝对路径。';
    return;
  }
  const res = await window.workbenchLocalRoots.add({
    path: manualRootPath.value.trim(),
    ...(manualRootLabel.value.trim() ? { label: manualRootLabel.value.trim() } : {}),
  });
  if (!res.success) {
    rootError.value = true;
    rootMessage.value = `添加失败：${app.describeS3OpsError(res.error)}`;
    return;
  }
  manualRootPath.value = '';
  manualRootLabel.value = '';
  await workspace.refreshCatalog();
  rootMessage.value = `已登记：${res.value.path}`;
}

async function verifyLocalRoot(id: string) {
  const res = await window.workbenchLocalRoots.verify({ id });
  await workspace.refreshCatalog();
  if (!res.success) {
    rootError.value = true;
    rootMessage.value = `复核失败：${app.describeS3OpsError(res.error)}`;
  } else {
    rootError.value = false;
    rootMessage.value = `已核对权限：可读=${res.value.readable ? '是' : '否'}，可写=${res.value.writable ? '是' : '否'}`;
  }
}

function removeLocalRoot(id: string) {
  app.confirmAction('移除此本地浏览目录？', '将关闭引用该目录的标签页并从授权列表移除，不会删除磁盘文件。', async () => {
    const res = await window.workbenchLocalRoots.remove({ id });
    if (res.success) {
      workspace.removeLocalRootPanes(id);
      await Promise.all([workspace.refreshCatalog(), app.refreshBookmarks()]);
      rootError.value = false;
      rootMessage.value = '已从授权目录列表移除。';
    } else {
      rootError.value = true;
      rootMessage.value = `移除失败：${app.describeS3OpsError(res.error)}`;
    }
  });
}

async function refreshSystemAndPlugins() {
  try {
    if (native?.getLogPath) logPathInfo.value = await native.getLogPath();
    if (native?.readRecentLogs) recentLogs.value = await native.readRecentLogs(30);
    if (native?.getPlugins) plugins.value = await native.getPlugins();
  } catch (err) {
    sysMessage.value = err instanceof Error ? err.message : '读取运行环境信息失败';
  }
}

async function chooseDownloadDirectory() {
  const chosen = await app.pickAndSaveDefaultDownloadDir();
  if (chosen) {
    settingStore.setDefaultDownloadDirectory(chosen);
    return;
  }
  if (!window.workbenchLocalRoots?.pickDefaultDownloadDir && native?.getLocalSaveFolder) {
    const selected = native.getLocalSaveFolder();
    if (selected && selected[0]) settingStore.setDefaultDownloadDirectory(selected[0]);
  }
}

function toggleTheme(mode: 'light' | 'dark') {
  settingStore.setThemeMode(mode);
  document.documentElement.setAttribute('data-theme', mode);
}

async function openLogFolder() {
  if (!native?.openLogDirectory) return;
  const res = await native.openLogDirectory();
  if (!res.success) sysMessage.value = res.message || '无法打开日志目录';
}

async function ensurePlugin(id: string) {
  sysMessage.value = '';
  try {
    if (id === 'rclone' && native?.ensurePluginRclone) await native.ensurePluginRclone();
    else if (id === 'winfsp' && native?.ensurePluginWinFsp) await native.ensurePluginWinFsp();
    else if (id === 'mpv' && native?.ensurePluginMpv) await native.ensurePluginMpv();
    await refreshSystemAndPlugins();
  } catch (err) {
    sysMessage.value = err instanceof Error ? err.message : '检测组件失败';
  }
}

function switchToLegacy() {
  app.settingsOpen = false;
  void router.push('/legacy');
}
</script>

<template>
  <DialogRoot :open="app.settingsOpen" @update:open="setOpen">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay" />
      <DialogContent class="workbench-settings">
        <header class="wb-settings-heading">
          <DialogClose class="bv-button"><ArrowLeft :size="14" />返回工作台</DialogClose>
          <span class="bv-muted">/</span>
          <DialogTitle>配置中心</DialogTitle>
          <span v-if="dirty" class="wb-status warning">有未保存修改</span>
          <span class="bv-spacer" />
          <DialogClose class="bv-button">完成</DialogClose>
        </header>
        <DialogDescription style="display: none">BucketView 配置中心</DialogDescription>

        <div class="wb-settings-workspace">
          <nav class="wb-flat-nav" aria-label="配置中心导航">
            <button
              type="button"
              class="wb-flat-nav-item"
              :class="{ active: navSection === 'connections' }"
              @click="navSection = 'connections'"
            >
              <Cloud :size="15" />
              <span>连接与凭据</span>
              <span class="wb-flat-nav-badge">{{ workspace.connections.length }}</span>
            </button>
            <button
              type="button"
              class="wb-flat-nav-item"
              :class="{ active: navSection === 'general' }"
              @click="navSection = 'general'"
            >
              <SlidersHorizontal :size="15" />
              <span>下载与通用设置</span>
            </button>
            <button
              type="button"
              class="wb-flat-nav-item"
              :class="{ active: navSection === 'environment' }"
              @click="navSection = 'environment'"
            >
              <Cpu :size="15" />
              <span>运行环境与组件</span>
            </button>
          </nav>

          <div class="wb-settings-main">
            <!-- 1. 连接与凭据 -->
            <template v-if="navSection === 'connections'">
              <aside class="wb-connection-list">
                <div class="wb-section-heading">
                  <h2>对象存储连接 {{ workspace.connections.length }}</h2>
                  <button
                    type="button"
                    class="bv-button primary"
                    @click="connSubView = 'connections'; loadConnectionIntoForm(undefined)"
                  >
                    <Plus :size="14" />新建
                  </button>
                </div>
                <input v-model="search" aria-label="搜索连接配置" placeholder="搜索连接名或端点" />
                <button
                  v-for="connection in filteredConnections"
                  :key="connection.id"
                  type="button"
                  class="wb-connection-card"
                  :class="{ active: connSubView === 'connections' && editingId === connection.id }"
                  @click="connSubView = 'connections'; loadConnectionIntoForm(connection)"
                >
                  <strong>{{ connection.displayName }}</strong>
                  <small>{{ connection.publicConfig.endpoint }}</small>
                  <small>
                    {{ connection.group || '默认分组' }} · {{ connection.enabled ? '已启用' : '已停用' }}{{ connection.dataReadOnly ? ' · 只读保护' : (connection.configLocked ? ' · 配置已保护' : '') }}
                  </small>
                </button>
                <p v-if="!filteredConnections.length" class="bv-muted">暂无已配置连接。</p>

                <div class="wb-subtool-list">
                  <button
                    type="button"
                    class="bv-button wb-subtool-btn"
                    :class="{ active: connSubView === 'credentials' }"
                    @click="connSubView = 'credentials'"
                  >
                    <KeyRound :size="13" />共享凭据库（{{ app.credentials.length }}）
                  </button>
                  <button
                    type="button"
                    class="bv-button wb-subtool-btn"
                    :class="{ active: connSubView === 'repair' }"
                    @click="connSubView = 'repair'; if (!repairRows.length) void scanNameRepair()"
                  >
                    <Wrench :size="13" />旧版命名回填
                  </button>
                  <button
                    type="button"
                    class="bv-button wb-subtool-btn"
                    @click="app.scanLegacyCandidates()"
                  >
                    <Download :size="13" />导入旧版配置…
                  </button>
                  <button
                    type="button"
                    class="bv-button wb-subtool-btn"
                    :class="{ active: connSubView === 'tombstones' }"
                    @click="connSubView = 'tombstones'; void refreshHistoryAndTombstones(editingId)"
                  >
                    <History :size="13" />已删除回收站（{{ tombstones.length }}）
                  </button>
                </div>
              </aside>

              <!-- 1A. 连接表单 -->
              <div v-if="connSubView === 'connections'" class="wb-connection-editor wb-form">
                <article v-if="pendingChallenge" class="wb-card wb-challenge-box" role="region" aria-label="操作名称确认">
                  <div class="wb-section-heading">
                    <h2><Lock :size="14" /> {{ pendingChallenge.title }}</h2>
                    <button type="button" class="bv-button" @click="void releaseAuthAndChallenges()">取消</button>
                  </div>
                  <p class="bv-muted">
                    请输入目标连接名称 <strong>「{{ pendingChallenge.targetDisplayName }}」</strong> 以确认操作（5 分钟内有效，保存后自动恢复锁定）。
                  </p>
                  <div class="wb-grid two">
                    <label>
                      确认连接名称
                      <input
                        v-model="challengeTypedName"
                        aria-label="确认连接名称"
                        :placeholder="pendingChallenge.targetDisplayName"
                        @keydown.enter.prevent="void submitPendingChallenge()"
                      />
                    </label>
                    <label v-if="pendingChallenge.credentialDeleted">
                      选择替代持久化凭据（原凭据已删除）
                      <select v-model="challengeReplacementCredId" aria-label="选择替代持久化凭据">
                        <option v-for="c in app.credentials.filter(x => x.lifetime === 'persistent')" :key="c.id" :value="c.id">
                          {{ c.label }}（{{ c.maskedIdentity }}）
                        </option>
                      </select>
                    </label>
                  </div>
                  <p v-if="challengeError" class="wb-warning">{{ challengeError }}</p>
                  <div class="wb-actions">
                    <button type="button" class="bv-button primary" :disabled="challengeSubmitting" @click="void submitPendingChallenge()">
                      确认授权并继续
                    </button>
                  </div>
                </article>

                <div class="wb-section-heading">
                  <div>
                    <h1>{{ editingId ? displayName || '编辑存储连接' : '新建对象存储连接' }}</h1>
                    <p class="bv-muted">连接保存后默认开启配置防误改锁（不影响正常上传下载）；如需限制文件修改，请勾选下方只读保护模式。</p>
                  </div>
                  <div class="wb-actions">
                    <button
                      v-if="selectedConnection?.configLocked && !activeConnectionAuth"
                      type="button"
                      class="bv-button"
                      @click="void startUnlockChallenge('edit')"
                    >
                      <Unlock :size="14" />验证解锁编辑
                    </button>
                    <button
                      v-if="activeConnectionAuth"
                      type="button"
                      class="bv-button"
                      @click="void relockNow()"
                    >
                      <Lock :size="14" />立即重锁（{{ authRemainingSeconds }}s）
                    </button>
                    <button
                      v-if="selectedConnection"
                      type="button"
                      class="bv-button"
                      :disabled="probeLoading || dirty"
                      :title="dirty ? '存在未保存修改，请先保存后再测连接' : '测试当前连接只读连通性'"
                      @click="void runReadOnlyProbe()"
                    >
                      {{ probeLoading ? '测试中…' : '只读测试连通' }}
                    </button>
                    <button
                      v-if="selectedConnection"
                      type="button"
                      class="bv-button"
                      @click="deleteSelectedConnection"
                    >
                      <Trash2 :size="14" />删除连接
                    </button>
                    <button type="button" class="bv-button primary" :disabled="!isFormEditable" @click="void saveConnection()">
                      保存配置
                    </button>
                  </div>
                </div>

                <div
                  v-if="probeResult"
                  :class="probeResult.ok ? 'wb-info' : 'wb-warning'"
                  role="status"
                >
                  <strong>{{ probeResult.ok ? '只读连通正常' : '只读连通失败' }}</strong>
                  <span>（{{ probeResult.latencyMs }}ms）：{{ probeResult.summary }}</span>
                </div>

                <p v-if="selectedConnection?.configLocked && !activeConnectionAuth" class="wb-info">
                  连接配置当前受防误改锁保护，正常文件浏览、上传与传输不受影响；修改参数请先点击右上角「验证解锁编辑」。
                </p>
                <div v-if="selectedConnection?.reviewFlags?.includes('legacyLockReview')" class="wb-warning" role="status">
                  <span>迁移权限复核：原锁定连接已按安全默认设为只读保护模式，如需允许写入请解锁编辑后调整。</span>
                  <button
                    type="button"
                    class="bv-button"
                    style="margin-left: 8px;"
                    :disabled="reviewClearing"
                    @click="void acknowledgeLegacyLockReview()"
                  >
                    {{ reviewClearing ? '处理中…' : '确认保留只读并清除提醒' }}
                  </button>
                </div>

                <fieldset class="connection-fields" :disabled="!isFormEditable" @input="dirty = true" @change="dirty = true">
                  <div class="wb-vendor-grid" role="group" aria-label="常用云服务商预设">
                    <button
                      v-for="card in VENDOR_QUICK_CARDS"
                      :key="card.id"
                      type="button"
                      class="wb-vendor-card"
                      :class="{ active: s3Provider === card.id }"
                      :disabled="!isFormEditable"
                      @click="selectS3Provider(card.id)"
                    >
                      <strong>{{ card.title }}</strong>
                      <small>{{ card.hint }}</small>
                    </button>
                  </div>

                  <div v-if="templateDiffs.length" class="wb-warning" role="status">
                    <strong>提供商模板存在已自定义字段差异（未自动覆盖）：</strong>
                    <ul>
                      <li v-for="diff in templateDiffs" :key="diff.field">
                        {{ diff.label }}：当前「{{ diff.current }}」 vs 模板建议「{{ diff.suggested }}」
                      </li>
                    </ul>
                    <div class="wb-actions" style="margin-top: 6px;">
                      <button type="button" class="bv-button" @click="applyTemplateOverwrite">按模板覆盖以上冲突项</button>
                      <button type="button" class="bv-button" @click="dismissTemplateDiffs">保留当前值</button>
                    </div>
                  </div>

                  <div class="wb-grid two">
                    <label>连接名称<input v-model="displayName" aria-label="连接名称" maxlength="80" placeholder="例如 生产媒资桶" /></label>
                    <label>
                      所属分组
                      <input v-model="group" list="wb-known-connection-groups" aria-label="连接分组" maxlength="60" />
                      <datalist id="wb-known-connection-groups">
                        <option v-for="g in app.connectionGroups" :key="g.name" :value="g.name" />
                      </datalist>
                    </label>
                    <label>
                      Endpoint（含 http:// 或 https://）
                      <input v-model="endpoint" aria-label="连接 Endpoint" placeholder="https://oss-cn-hangzhou.aliyuncs.com" />
                    </label>
                    <label>区域（Region）<input v-model="region" aria-label="连接区域" placeholder="us-east-1" /></label>
                    <label>
                      S3 服务提供商（完整目录）
                      <select
                        :value="s3Provider"
                        aria-label="S3 服务提供商"
                        @change="selectS3Provider(($event.target as HTMLSelectElement).value)"
                      >
                        <option v-for="entry in S3_PROVIDER_CATALOG" :key="entry.id" :value="entry.id">
                          {{ entry.label }} ({{ entry.id }})
                        </option>
                      </select>
                    </label>
                    <label>
                      S3 寻址模式
                      <select v-model="pathStyle" aria-label="S3 寻址模式">
                        <option :value="true">Path-style（路径寻址，MinIO / 私有云常用）</option>
                        <option :value="false">Virtual-hosted（虚拟主机寻址，公有云常用）</option>
                      </select>
                    </label>
                  </div>

                  <div class="wb-card">
                    <h2>访问范围与默认位置</h2>
                    <div class="wb-grid two">
                      <label>
                        访问范围
                        <select v-model="scopeKind" aria-label="访问范围">
                          <option value="bucket">限定单个 Bucket</option>
                          <option value="prefix">限定指定目录前缀</option>
                          <option value="all">全部已授权 Bucket</option>
                        </select>
                      </label>
                      <div class="wb-field-group">
                        <span>{{ scopeKind === 'all' ? '默认打开 Bucket（可选）' : 'Bucket' }}</span>
                        <BucketComboInput
                          v-model="scopeBucket"
                          input-label="配置 Bucket"
                          placeholder="输入或选择 Bucket"
                          :disabled="!isFormEditable"
                          :probe-request="connBucketProbe.req"
                          :probe-cache-key="connBucketProbe.key"
                          :fallback-buckets="selectedConnection ? (workspace.knownBuckets[selectedConnection.id] || []) : []"
                        />
                      </div>
                      <label v-if="scopeKind === 'prefix'">
                        允许前缀
                        <input v-model="scopePrefix" aria-label="允许前缀" placeholder="例如 archive/" />
                      </label>
                      <label>
                        默认打开子路径（根目录留空）
                        <input v-model="defaultPath" aria-label="默认打开路径" />
                      </label>
                    </div>
                  </div>

                  <div class="wb-card">
                    <h2>访问密钥与保存方式</h2>
                    <div class="wb-grid two">
                      <label>
                        凭据绑定方式
                        <select v-model="credentialMode" aria-label="凭据绑定方式">
                          <option v-if="selectedConnection" value="keep">保持当前已保存密钥</option>
                          <option value="inline">直接输入 Access Key / Secret</option>
                          <option value="existing">复用共享凭据库中的密钥</option>
                        </select>
                      </label>
                      <label>
                        保存周期
                        <select v-model="lifetime" aria-label="连接生命周期">
                          <option value="persistent">系统安全加密长期保存</option>
                          <option value="session">仅本次运行有效（退出即销毁）</option>
                        </select>
                      </label>
                    </div>
                    <div v-if="credentialMode === 'existing'" style="margin-top: 10px;">
                      <label>
                        选择共享凭据
                        <select v-model="selectedCredForConn" aria-label="选择已有凭据">
                          <option v-for="c in app.credentials" :key="c.id" :value="c.id">
                            {{ c.label }} ({{ c.maskedIdentity }} · {{ c.lifetime === 'session' ? '仅会话' : '长期加密' }})
                          </option>
                        </select>
                      </label>
                    </div>
                    <div v-if="credentialMode === 'inline'" class="wb-grid two" style="margin-top: 10px;">
                      <label>Access Key ID<input v-model="inlineAccessKeyId" aria-label="Access Key ID" autocomplete="off" /></label>
                      <label>
                        Access Key Secret
                        <input
                          v-model="inlineAccessKeySecret"
                          type="password"
                          aria-label="Access Key Secret"
                          autocomplete="off"
                          @blur="inlineSecretCommitted += 1"
                        />
                      </label>
                    </div>
                  </div>

                  <div class="wb-grid two">
                    <label class="wb-check"><input v-model="enabled" type="checkbox" />启用此连接</label>
                    <label class="wb-check">
                      <input
                        v-model="dataReadOnly"
                        type="checkbox"
                        aria-label="数据只读保护"
                        :disabled="isLegacyReadonlyProtected"
                        @change="if (selectedConnection?.dataReadOnly && !dataReadOnly && activeConnectionAuth?.purpose !== 'data-permission') { dataReadOnly = true; void startUnlockChallenge('data-permission'); }"
                      />
                      只读保护模式（禁止上传、重命名或删除文件{{ isLegacyReadonlyProtected ? ' · 源规则锁定' : '' }}）
                    </label>
                  </div>

                  <details class="wb-card">
                    <summary class="wb-fold-summary">高级传输与 S3 兼容参数（11 项可选覆盖）</summary>
                    <div class="wb-actions" style="justify-content: flex-end; margin: 8px 0;">
                      <button type="button" class="bv-button" @click="resetAdvancedToDefaults">恢复默认值</button>
                    </div>
                    <div class="wb-grid two">
                      <label>
                        分片大小（如 5Mi / 64Mi）
                        <input v-model="advChunkSize" aria-label="S3 chunk_size" placeholder="默认 5Mi（5Mi - 5Gi）" />
                      </label>
                      <label>
                        分片上传阈值（如 200Mi）
                        <input v-model="advUploadCutoff" aria-label="S3 upload_cutoff" placeholder="默认 200Mi" />
                      </label>
                      <label>
                        服务端复制阈值（如 5Gi）
                        <input v-model="advCopyCutoff" aria-label="S3 copy_cutoff" placeholder="默认 4.65Gi" />
                      </label>
                      <label>
                        分片并发数（1 - 32）
                        <input v-model="advUploadConcurrency" type="number" min="1" max="32" aria-label="S3 upload_concurrency" placeholder="默认 4" />
                      </label>
                      <label>
                        单页列举上限（1 - 1000）
                        <input v-model="advListChunk" type="number" min="1" max="1000" aria-label="S3 list_chunk" placeholder="默认 1000" />
                      </label>
                      <label>
                        默认对象访问权限（ACL）
                        <select v-model="advAcl" aria-label="S3 acl">
                          <option v-for="item in S3_ALLOWLIST_CANNED_ACL" :key="item || 'default'" :value="item">
                            {{ item || '使用存储桶默认策略' }}
                          </option>
                        </select>
                      </label>
                      <label>
                        默认存储类型（Storage Class）
                        <select v-model="advStorageClass" aria-label="S3 storage_class">
                          <option v-for="item in S3_ALLOWLIST_STORAGE_CLASS" :key="item || 'default'" :value="item">
                            {{ item || '使用存储桶默认类型' }}
                          </option>
                        </select>
                      </label>
                      <label>
                        服务端加密方式
                        <select v-model="advSse" aria-label="S3 server_side_encryption">
                          <option value="">不额外指定</option>
                          <option value="AES256">AES256</option>
                          <option value="aws:kms">aws:kms</option>
                        </select>
                      </label>
                    </div>
                    <div class="wb-grid three" style="margin-top: 8px;">
                      <label class="wb-check"><input v-model="advDisableChecksum" type="checkbox" />跳过上传校验和计算</label>
                      <label class="wb-check"><input v-model="advRequesterPays" type="checkbox" />请求者付费模式</label>
                      <label class="wb-check"><input v-model="advNoCheckBucket" type="checkbox" />写入前跳过存储桶存在性检查</label>
                    </div>

                    <fieldset disabled style="margin-top: 12px; opacity: 0.72;">
                      <legend>暂未开放的高风险兼容项</legend>
                      <div v-for="locked in LOCKED_UNVERIFIED_S3_FIELDS" :key="locked.key" style="font-size: 12px; margin: 4px 0;">
                        <strong>{{ locked.key }}</strong>：{{ locked.reason }}
                      </div>
                    </fieldset>
                  </details>
                </fieldset>

                <details v-if="selectedConnection" class="wb-card">
                  <summary class="wb-fold-summary">存储空间配额查询</summary>
                  <div class="wb-actions" style="justify-content: space-between; margin-top: 8px;">
                    <span class="bv-muted">
                      {{ quotaSnapshot ? `支持状态：${quotaSnapshot.capability === 'supported' ? '已支持' : '服务端未提供配额接口'} · 范围：${quotaSnapshot.scopeLabel}` : '点击刷新查询服务端配额信息（不会全桶扫描计费）。' }}
                    </span>
                    <button type="button" class="bv-button" :disabled="quotaLoading" @click="void refreshSelectedQuota(true)">
                      <RefreshCw :size="12" />{{ quotaLoading ? '查询中…' : '刷新配额' }}
                    </button>
                  </div>
                  <p v-if="quotaSnapshot" class="bv-muted" style="margin-top: 6px;">
                    <template v-if="quotaSnapshot.capability === 'supported'">
                      已用：{{ quotaSnapshot.usedBytes ?? '—' }} / 上限：{{ quotaSnapshot.limitBytes ?? '—' }} / 剩余：{{ quotaSnapshot.availableBytes ?? '—' }}
                    </template>
                    <template v-else>{{ quotaSnapshot.note }}</template>
                  </p>
                  <p v-if="quotaError" class="wb-warning">{{ quotaError }}</p>
                </details>

                <details v-if="selectedConnection" class="wb-card" data-testid="connection-history-fold">
                  <summary class="wb-fold-summary">
                    最近 20 条配置修改记录与恢复（{{ connectionHistory.length }}/20）
                  </summary>
                  <table v-if="connectionHistory.length" class="wb-table" style="margin-top: 10px;">
                    <thead>
                      <tr><th>时间</th><th>变更摘要</th><th>名称与权限快照</th><th>恢复</th></tr>
                    </thead>
                    <tbody>
                      <tr v-for="entry in connectionHistory" :key="entry.historyId">
                        <td><small>{{ entry.timestamp }}</small></td>
                        <td>
                          <small>{{ entry.summary }}</small>
                          <small v-if="entry.credentialStatus === 'deleted'" class="wb-warning">{{ entry.unrecoverableReason || '原凭据已删除，恢复时须重选' }}</small>
                        </td>
                        <td>
                          <small>{{ entry.snapshot.displayName }}</small>
                          <small>{{ entry.snapshot.dataReadOnly ? '只读保护' : '允许读写' }} · {{ entry.snapshot.enabled ? '已启用' : '已停用' }}</small>
                        </td>
                        <td>
                          <button type="button" class="bv-button" @click="void startHistoryRestore(entry)">
                            <RotateCcw :size="12" />恢复此版本
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  <p v-else class="bv-muted" style="margin-top: 8px;">暂无历史修改记录。</p>
                </details>

                <p v-if="connMessage" :class="connError ? 'wb-warning' : 'wb-info'" role="status">{{ connMessage }}</p>
              </div>

              <!-- 1B. 共享凭据库 -->
              <div v-else-if="connSubView === 'credentials'" class="wb-connection-editor wb-form">
                <div class="wb-section-heading">
                  <div>
                    <h1>共享凭据库（多连接复用与原子轮换）</h1>
                    <p class="bv-muted">管理可被多个连接复用的访问密钥，支持一次轮换同时更新多个连接引用。</p>
                  </div>
                  <button type="button" class="bv-button" @click="connSubView = 'connections'">返回连接编辑</button>
                </div>

                <article v-if="pendingChallenge && pendingChallenge.purpose === 'credential-change'" class="wb-card wb-challenge-box" role="region" aria-label="轮换解锁确认">
                  <div class="wb-section-heading">
                    <h2><Lock :size="14" /> {{ pendingChallenge.title }}</h2>
                    <button type="button" class="bv-button" @click="void releaseAuthAndChallenges()">取消</button>
                  </div>
                  <p class="bv-muted">请输入目标连接名称 <strong>「{{ pendingChallenge.targetDisplayName }}」</strong> 以确认更新其绑定密钥：</p>
                  <div class="wb-actions">
                    <input v-model="challengeTypedName" aria-label="轮换确认连接名称" :placeholder="pendingChallenge.targetDisplayName" @keydown.enter.prevent="void submitPendingChallenge()" />
                    <button type="button" class="bv-button primary" :disabled="challengeSubmitting" @click="void submitPendingChallenge()">确认轮换授权</button>
                  </div>
                  <p v-if="challengeError" class="wb-warning">{{ challengeError }}</p>
                </article>

                <div class="wb-card">
                  <h2>新建或改名共享凭据</h2>
                  <div class="wb-grid two">
                    <label>凭据名称<input v-model="credLabel" aria-label="凭据名称" placeholder="例如 阿里云生产只读密钥" /></label>
                    <label>
                      保存周期
                      <select v-model="credLifetime" aria-label="凭据生命周期">
                        <option value="persistent">系统安全加密长期保存</option>
                        <option value="session">仅本次运行有效</option>
                      </select>
                    </label>
                    <label>Access Key ID<input v-model="newCredKeyId" aria-label="新凭据 Access Key ID" /></label>
                    <label>Access Key Secret<input v-model="newCredKeySecret" type="password" aria-label="新凭据 Access Key Secret" /></label>
                  </div>
                  <div class="wb-actions" style="margin-top: 8px;">
                    <button type="button" class="bv-button primary" @click="void createCredential()">新建凭据</button>
                    <button type="button" class="bv-button" :disabled="!selectedCredential" @click="void renameCredential()">用上方名称改名选中凭据</button>
                  </div>
                </div>

                <div v-if="app.credentials.length" class="wb-chip-row" style="margin-bottom: 12px;">
                  <button
                    v-for="item in app.credentials"
                    :key="item.id"
                    type="button"
                    class="bv-button"
                    :class="{ primary: selectedCredId === item.id }"
                    @click="selectedCredId = item.id; rotationSelection = []"
                  >
                    {{ item.label }}（{{ item.maskedIdentity }} · {{ item.connectionIds.length }} 连接）
                  </button>
                </div>

                <article v-if="selectedCredential" class="wb-card">
                  <h2>{{ selectedCredential.label }}（{{ selectedCredential.maskedIdentity }}）</h2>
                  <p class="bv-muted">
                    当前使用连接：{{ credentialUsers.length }} 个 · 历史记录引用：{{ selectedCredential.historyReferenceCount || 0 }} 条 · 回收站引用：{{ selectedCredential.tombstoneReferenceCount || 0 }} 条
                  </p>
                  <div class="wb-grid two">
                    <label>轮换新 Access Key ID<input v-model="rotateKeyId" aria-label="轮换 Access Key ID" /></label>
                    <label>轮换新 Access Key Secret<input v-model="rotateKeySecret" type="password" aria-label="轮换 Access Key Secret" /></label>
                  </div>
                  <div v-if="credentialUsers.length" class="wb-form" style="margin-top: 8px;">
                    <label v-for="conn in credentialUsers" :key="conn.id" class="wb-check">
                      <input v-model="rotationSelection" type="checkbox" :value="conn.id" />
                      {{ conn.displayName }}{{ conn.configLocked ? '（配置已保护）' : '' }}
                    </label>
                  </div>
                  <div class="wb-actions" style="margin-top: 10px;">
                    <button type="button" class="bv-button" @click="void rotateCredential()">原子轮换选中连接</button>
                    <button type="button" class="bv-button" :disabled="credentialUsers.length > 0" @click="deleteCredential">删除未引用凭据</button>
                  </div>
                </article>
                <p v-if="credMessage" :class="credError ? 'wb-warning' : 'wb-info'" role="status">{{ credMessage }}</p>
              </div>

              <!-- 1C. 旧版命名回填 -->
              <div v-else-if="connSubView === 'repair'" class="wb-connection-editor wb-form">
                <div class="wb-section-heading">
                  <div>
                    <h1>旧版连接命名回填</h1>
                    <p class="bv-muted">对照本机旧版 BucketView 配置，按端点、访问范围与密钥身份一对一匹配并恢复原有连接名称。</p>
                  </div>
                  <div class="wb-actions">
                    <button type="button" class="bv-button" :disabled="repairLoading" @click="void scanNameRepair()">
                      <RefreshCw :size="13" />重新扫描候选
                    </button>
                    <button type="button" class="bv-button" :disabled="repairLoading || !repairRows.length" @click="selectAllSafeRepairs">仅选安全可自动项</button>
                    <button type="button" class="bv-button primary" :disabled="repairLoading || !selectedRepairUpdates.length" @click="void commitNameRepairBatch()">
                      原子确认回填（{{ selectedRepairUpdates.length }}）
                    </button>
                    <button type="button" class="bv-button" @click="connSubView = 'connections'">返回连接编辑</button>
                  </div>
                </div>
                <p v-if="repairMessage" :class="repairError ? 'wb-warning' : 'wb-info'" role="status">{{ repairMessage }}</p>
                <table v-if="repairRows.length" class="wb-table">
                  <thead>
                    <tr><th>回填</th><th>当前名称</th><th>拟写入名称</th><th>端点与范围</th><th>匹配判定</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in repairRows" :key="row.connectionId">
                      <td>
                        <input
                          v-model="repairSelected[row.connectionId]"
                          type="checkbox"
                          :disabled="!row.proposedDisplayName || row.status === 'alreadyNamed' || row.status === 'unmatched'"
                          :aria-label="'选择回填 ' + row.currentDisplayName"
                        />
                      </td>
                      <td>
                        <strong>{{ row.currentDisplayName }}</strong>
                        <small>{{ row.dataReadOnly ? '只读保护' : '允许读写' }}</small>
                      </td>
                      <td>
                        <input :value="repairDraftNames[row.connectionId] || ''" readonly :aria-label="'目标名称 ' + row.currentDisplayName" />
                      </td>
                      <td><small>{{ row.endpointLabel }}</small><small>{{ row.scopeLabel }}</small></td>
                      <td>
                        <span class="wb-status" :class="row.status === 'autoSafe' ? 'ok' : (row.status === 'ambiguous' ? 'warning' : '')">
                          {{ row.status === 'autoSafe' ? '安全匹配' : row.status === 'alreadyNamed' ? '已一致' : row.status === 'ambiguous' ? '存在歧义' : row.status === 'userRenamed' ? '保留改名' : '未匹配' }}
                        </span>
                        <small>{{ row.reason }}</small>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p v-else class="bv-empty-state">点击上方「重新扫描候选」以检查可回填的旧版连接名称。</p>
              </div>

              <!-- 1D. 已删除回收站 -->
              <div v-else class="wb-connection-editor wb-form">
                <article v-if="pendingChallenge" class="wb-card wb-challenge-box" role="region" aria-label="回收站操作确认">
                  <div class="wb-section-heading">
                    <h2><Lock :size="14" /> {{ pendingChallenge.title }}</h2>
                    <button type="button" class="bv-button" @click="void releaseAuthAndChallenges()">取消</button>
                  </div>
                  <div class="wb-grid two">
                    <label>
                      确认连接名称
                      <input
                        v-model="challengeTypedName"
                        aria-label="确认连接名称"
                        :placeholder="pendingChallenge.targetDisplayName"
                        @keydown.enter.prevent="void submitPendingChallenge()"
                      />
                    </label>
                    <label v-if="pendingChallenge.credentialDeleted">
                      选择替代持久化凭据
                      <select v-model="challengeReplacementCredId" aria-label="选择替代持久化凭据">
                        <option v-for="c in app.credentials.filter(x => x.lifetime === 'persistent')" :key="c.id" :value="c.id">
                          {{ c.label }}（{{ c.maskedIdentity }}）
                        </option>
                      </select>
                    </label>
                  </div>
                  <p v-if="challengeError" class="wb-warning">{{ challengeError }}</p>
                  <div class="wb-actions">
                    <button type="button" class="bv-button primary" :disabled="challengeSubmitting" @click="void submitPendingChallenge()">
                      确认授权并继续
                    </button>
                  </div>
                </article>

                <div class="wb-section-heading">
                  <div>
                    <h1>已删除连接回收站（{{ tombstones.length }}/20）</h1>
                    <p class="bv-muted">可按原连接身份一键恢复（恢复后默认保持配置防误改锁定）。</p>
                  </div>
                  <button type="button" class="bv-button" @click="connSubView = 'connections'">返回连接编辑</button>
                </div>
                <p v-if="connMessage" :class="connError ? 'wb-warning' : 'wb-info'" role="status">{{ connMessage }}</p>
                <table v-if="tombstones.length" class="wb-table">
                  <thead>
                    <tr><th>连接名 / 分组</th><th>端点</th><th>删除时间 / 凭据状态</th><th>操作</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="tomb in tombstones" :key="tomb.connectionId">
                      <td><strong>{{ tomb.displayName }}</strong><small>{{ tomb.group || '默认分组' }} · 历史 {{ tomb.history.length }} 条</small></td>
                      <td><small>{{ tomb.snapshot.publicConfig.endpoint }}</small></td>
                      <td>
                        <small>{{ tomb.deletedAt }}</small>
                        <small :class="tomb.credentialStatus === 'deleted' ? 'wb-warning' : ''">
                          {{ tomb.credentialStatus === 'deleted' ? '原凭据已删除（恢复须重选）' : '原凭据有效' }}
                        </small>
                      </td>
                      <td>
                        <div class="wb-actions">
                          <button type="button" class="bv-button primary" @click="void startTombstoneAction(tomb, 'restore')"><RotateCcw :size="12" />恢复连接</button>
                          <button type="button" class="bv-button" @click="void startTombstoneAction(tomb, 'delete')"><Trash2 :size="12" />彻底清除</button>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p v-else class="bv-empty-state">回收站为空。</p>
              </div>
            </template>

            <!-- 2. 下载与通用设置 -->
            <div v-else-if="navSection === 'general'" class="wb-settings-content wb-form">
              <h1>下载与通用设置</h1>

              <article class="wb-card">
                <h2>默认下载位置与关闭窗口行为</h2>
                <div class="wb-grid two">
                  <label>
                    默认下载目录（点击文件「下载」时直接保存至此）
                    <div class="wb-actions">
                      <input
                        :value="app.defaultDownloadDir || settingStore.defaultDownloadDirectory || ''"
                        placeholder="未设置（首次一键下载时选择）"
                        aria-label="默认下载目录"
                        readonly
                      />
                      <button class="bv-button" type="button" @click="void chooseDownloadDirectory()">浏览…</button>
                      <button
                        v-if="app.defaultDownloadDir"
                        class="bv-button"
                        type="button"
                        @click="void app.setDefaultDownloadDirPath(null)"
                      >
                        清除
                      </button>
                    </div>
                  </label>
                  <label>
                    关闭主窗口行为
                    <select
                      :value="settingStore.closeBehavior"
                      aria-label="关闭主窗口行为"
                      @change="settingStore.setCloseBehavior(($event.target as HTMLSelectElement).value as 'hide' | 'exit')"
                    >
                      <option value="hide">{{ isMacHost ? '隐藏主窗口（可从 Dock 或菜单栏重新打开）' : '最小化隐藏到系统托盘' }}</option>
                      <option value="exit">直接退出应用</option>
                    </select>
                  </label>
                </div>
                <label class="wb-check" style="margin-top: 8px;">
                  <input
                    type="checkbox"
                    :checked="settingStore.confirmBeforeExit"
                    @change="settingStore.setConfirmBeforeExit(($event.target as HTMLInputElement).checked)"
                  />
                  退出应用前弹出确认提示
                </label>
              </article>

              <article class="wb-card">
                <h2>外观主题与文件列表</h2>
                <div class="wb-grid two">
                  <label>
                    界面主题
                    <select
                      :value="settingStore.themeMode"
                      aria-label="界面主题"
                      @change="toggleTheme(($event.target as HTMLSelectElement).value as 'light' | 'dark')"
                    >
                      <option value="light">浅色外观</option>
                      <option value="dark">深色外观</option>
                    </select>
                  </label>
                  <label>
                    列表滚动模式
                    <select v-model="workspace.renderer" aria-label="列表渲染窗口">
                      <option value="existing">标准分页视图</option>
                      <option value="tanstack">高性能虚拟滚动</option>
                    </select>
                  </label>
                </div>
              </article>

              <article class="wb-card">
                <div class="wb-section-heading">
                  <div>
                    <h2>已授权本地浏览目录（{{ workspace.localRoots.length }}）</h2>
                    <p class="bv-muted">添加常用本机文件夹后，可直接在左侧边栏打开并与对象存储双栏对比或互传。</p>
                  </div>
                  <button type="button" class="bv-button" @click="void pickLocalRoot()">通过系统文件夹选择…</button>
                </div>
                <div class="wb-grid two">
                  <label>本机文件夹路径<input v-model="manualRootPath" aria-label="本地目录绝对路径" :placeholder="isMacHost ? '例如 /Users/Shared/MediaExports' : '例如 D:\\MediaExports'" /></label>
                  <label>显示别名（可选）<input v-model="manualRootLabel" aria-label="本地目录别名" placeholder="例如 导出目录" /></label>
                </div>
                <div class="wb-actions" style="margin: 8px 0 12px;">
                  <button type="button" class="bv-button primary" @click="void addLocalRootManual()">添加目录</button>
                </div>

                <table v-if="workspace.localRoots.length" class="wb-table">
                  <thead>
                    <tr><th>别名 / 路径</th><th>访问权限</th><th>操作</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="root in workspace.localRoots" :key="root.id">
                      <td><strong>{{ root.label }}</strong><small>{{ root.path }}</small></td>
                      <td>
                        <span class="wb-status" :class="{ ok: root.readable && root.writable, warning: !root.readable }">
                          {{ root.readable && root.writable ? '可读写' : root.readable ? '仅只读' : '不可访问' }}
                        </span>
                      </td>
                      <td>
                        <div class="wb-actions">
                          <button type="button" class="bv-button" @click="void verifyLocalRoot(root.id)"><RefreshCw :size="12" />复核</button>
                          <button type="button" class="bv-button" @click="removeLocalRoot(root.id)"><Trash2 :size="12" />移除</button>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p v-else class="bv-empty-state" style="padding: 16px;">尚未添加常用本地浏览目录。</p>
                <p v-if="rootMessage" :class="rootError ? 'wb-warning' : 'wb-info'" role="status" style="margin-top: 8px;">{{ rootMessage }}</p>
              </article>
            </div>

            <!-- 4. 运行环境与组件 -->
            <div v-else class="wb-settings-content wb-form">
              <h1>运行环境与组件</h1>

              <article class="wb-card">
                <h2>传输引擎与系统驱动组件</h2>
                <div v-if="plugins.length" class="wb-grid two" style="margin-top: 10px;">
                  <div v-for="plugin in plugins" :key="plugin.id" class="wb-card" style="margin: 0;">
                    <div class="wb-section-heading" style="margin-top: 0;">
                      <h2>{{ plugin.name || plugin.id }}</h2>
                      <span class="wb-status" :class="plugin.status === 'ready' ? 'ok' : plugin.status === 'error' ? 'warning' : ''">
                        {{ plugin.status === 'ready' ? '已就绪' : plugin.status === 'downloading' ? '准备中' : plugin.status === 'error' ? '异常' : '未安装' }}
                      </span>
                    </div>
                    <p class="bv-muted">{{ plugin.executablePath || plugin.customPath || '未检测到组件路径' }}{{ plugin.version ? ` · v${plugin.version}` : '' }}</p>
                    <p v-if="plugin.errorMessage" class="wb-warning">{{ plugin.errorMessage }}</p>
                    <button class="bv-button" type="button" @click="void ensurePlugin(plugin.id)">检测并刷新状态</button>
                  </div>
                </div>
                <p v-else class="bv-muted">正在读取本地组件状态…</p>
              </article>

              <article class="wb-card">
                <h2>应用运行日志</h2>
                <p v-if="logPathInfo" class="bv-muted">日志文件：<code>{{ logPathInfo.file }}</code></p>
                <div class="wb-actions">
                  <button class="bv-button" type="button" @click="showLogs = !showLogs; if (showLogs) void refreshSystemAndPlugins()">
                    {{ showLogs ? '收起最近日志' : '查看最近日志' }}
                  </button>
                  <button class="bv-button" type="button" @click="void openLogFolder()"><FolderOpen :size="14" />打开日志目录</button>
                </div>
                <pre v-if="showLogs" class="wb-code" style="margin-top: 10px;">{{ recentLogs.map(item => `[${item.timestamp || ''}] ${item.level || ''} ${item.scope || ''}: ${item.message || ''}`).join('\n') || '暂无日志' }}</pre>
              </article>

              <article class="wb-card" data-testid="diagnostics-panel">
                <div class="wb-section-heading">
                  <h2><Activity :size="14" style="vertical-align: -2px;" /> 运行诊断与传输速率监控</h2>
                  <div class="wb-actions">
                    <button type="button" class="bv-button" @click="void toggleDiagnosticsPanel()">
                      {{ diagPanelOpen ? '关闭实时诊断流' : '打开诊断与指标' }}
                    </button>
                  </div>
                </div>
                <p class="bv-muted">
                  用于排查网络连接缓慢或接口报错，导出报告时会自动隐藏所有密钥与敏感路径。
                </p>
                <template v-if="diagPanelOpen">
                  <div class="wb-actions" style="flex-wrap: wrap; margin-top: 8px;">
                    <button type="button" class="bv-button" @click="void toggleTimedDebug()">
                      {{ diagSettings?.timedDebugEnabled ? '关闭限时详细采样（15 分钟）' : '开启限时详细采样（15 分钟）' }}
                    </button>
                    <button type="button" class="bv-button" @click="void refreshDiagnosticsSnapshot()">
                      <RefreshCw :size="12" />刷新快照
                    </button>
                    <button type="button" class="bv-button primary" @click="void exportDiagnosticsBundle()">
                      <Download :size="12" />导出诊断报告包
                    </button>
                    <span v-if="diagGap" class="wb-status warning">较早记录已自动滚动清理</span>
                  </div>

                  <nav class="wb-tabs" aria-label="诊断子视图" style="margin-top: 8px;">
                    <button :class="{ active: diagSubTab === 'requests' }" @click="diagSubTab = 'requests'">请求记录 ({{ filteredDiagRequests.length }})</button>
                    <button :class="{ active: diagSubTab === 'errors' }" @click="diagSubTab = 'errors'">异常汇总 ({{ visibleDiagErrors.length }})</button>
                    <button :class="{ active: diagSubTab === 'metrics' }" @click="diagSubTab = 'metrics'; void refreshDiagnosticsSnapshot()">传输指标与速率</button>
                  </nav>

                  <div v-if="diagSubTab === 'requests'" style="margin-top: 8px;">
                    <div class="wb-actions" style="margin-bottom: 6px;">
                      <label style="flex-direction: row; align-items: center; gap: 6px;">
                        状态筛选
                        <select v-model="diagStatusFilter" aria-label="诊断请求状态筛选">
                          <option value="all">全部</option>
                          <option value="succeeded">成功</option>
                          <option value="failed">失败</option>
                        </select>
                      </label>
                    </div>
                    <table v-if="filteredDiagRequests.length" class="wb-table">
                      <thead>
                        <tr><th>操作</th><th>状态</th><th>耗时 / 状态码</th><th>位置摘要</th></tr>
                      </thead>
                      <tbody>
                        <tr v-for="req in filteredDiagRequests.slice(0, 100)" :key="req.sequence">
                          <td><strong>#{{ req.sequence }} {{ req.operation }}</strong></td>
                          <td>
                            <span class="wb-status" :class="{ warning: req.status === 'failed', ok: req.status === 'succeeded' }">{{ req.status }}</span>
                            <small v-if="req.errorCode">{{ req.errorCode }}</small>
                          </td>
                          <td>{{ req.durationMs ?? '—' }}ms · {{ req.httpStatus ?? '—' }}</td>
                          <td><small>{{ req.locationAlias || '—' }}</small></td>
                        </tr>
                      </tbody>
                    </table>
                    <p v-else class="bv-empty-state">暂无请求记录。</p>
                  </div>

                  <div v-else-if="diagSubTab === 'errors'" style="margin-top: 8px;">
                    <table v-if="visibleDiagErrors.length" class="wb-table">
                      <thead>
                        <tr><th>类型</th><th>说明摘要</th><th>问题编号</th></tr>
                      </thead>
                      <tbody>
                        <tr v-for="err in visibleDiagErrors.slice(0, 100)" :key="err.errorId">
                          <td><strong>{{ err.code }}</strong><small>{{ err.origin }} · #{{ err.sequence }}</small></td>
                          <td><span>{{ err.safeMessage }}</span></td>
                          <td>
                            <button type="button" class="bv-button" @click="void copyErrorId(err.errorId)">
                              <Copy :size="12" />{{ diagCopiedId === err.errorId ? '已复制编号' : '复制问题编号' }}
                            </button>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    <p v-else class="bv-empty-state">暂无异常记录。</p>
                  </div>

                  <div v-else style="margin-top: 8px;">
                    <p v-if="diagMetrics" class="bv-muted">
                      节点载荷速率：<strong>{{ formatBps(diagMetrics.nodeRateBps) }}</strong> ·
                      累计请求 {{ diagMetrics.requestCount }} · 重试 {{ diagMetrics.retryCount }} · 失败 {{ diagMetrics.failureCount }}
                    </p>
                    <table v-if="diagMetrics?.runs.length" class="wb-table">
                      <thead>
                        <tr><th>任务号</th><th>状态</th><th>实时速率</th><th>已完成字节</th></tr>
                      </thead>
                      <tbody>
                        <tr v-for="m in diagMetrics.runs" :key="m.runId">
                          <td><code>{{ m.runId.slice(0, 12) }}</code></td>
                          <td>{{ m.status }}</td>
                          <td>{{ formatBps(m.payloadRateBps) }}</td>
                          <td>{{ m.completedBytes }} B · 重试 {{ m.retries }} · 失败 {{ m.failures }}</td>
                        </tr>
                      </tbody>
                    </table>
                    <p v-else class="bv-empty-state">暂无活跃速率样本。</p>
                  </div>
                </template>
              </article>

              <article class="wb-card">
                <h2>关于 BucketView 与旧版兼容模式</h2>
                <p class="bv-muted">当前版本：v{{ appVersion }} · 支持本地与云端对象存储浏览、跨端同步及本地磁盘映射。</p>
                <div class="wb-actions" style="margin-top: 8px;">
                  <button class="bv-button" type="button" @click="switchToLegacy">打开旧版兼容界面（/legacy）</button>
                </div>
              </article>

              <p v-if="sysMessage" class="wb-warning">{{ sysMessage }}</p>
            </div>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.connection-fields { border: 0; padding: 0; margin: 0; min-width: 0; display: grid; gap: 12px; }
.connection-fields:disabled { opacity: .7; }
.wb-challenge-box { border: 1.5px solid var(--bv-accent, #2563eb); }
</style>
