import type {
  CopyRunDetail,
  CopyRunStatus,
  CopyRunSummary,
  RunEndpointSummary,
  RunLedgerItem,
  TaskEndpoint,
} from '../../electron/common/storage-workbench/durable-copy';
import type { LocalRootView } from '../../electron/common/storage-workbench/local-root-ipc';
import type { S3StorageConnection } from '../common/storage-connection';
import { resolveFileFormat, type FileFormatCategory } from '../common/file-format';
import type { TransferConflictPolicy, TransferOperation } from './types';

export function formatBytesCompact(bytes: number | null | undefined): string {
  const safe = typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1048576) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1073741824) return `${(safe / 1048576).toFixed(1)} MB`;
  return `${(safe / 1073741824).toFixed(2)} GB`;
}

export function formatDurationCompact(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} 秒`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec > 0 ? `${min} 分 ${sec} 秒` : `${min} 分钟`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr} 小时 ${remMin} 分` : `${hr} 小时`;
}

export function formatRunDirectionVerb(
  operation: TransferOperation | undefined,
  sourceType?: 's3' | 'local',
  destinationType?: 's3' | 'local',
): string {
  if (operation === 'move') return '移动';
  if (operation === 'sync') return '同步';
  if (sourceType === 'local' && destinationType === 's3') return '上传';
  if (sourceType === 's3' && destinationType === 'local') return '下载';
  return '复制';
}

function leafFolderFromPath(rawPath: string): string {
  const trimmed = (rawPath || '').replace(/[\\/]+$/, '');
  if (!trimmed) return '本地目录';
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || trimmed;
}

function normalizeEndpoint(
  ep: RunEndpointSummary | CopyRunDetail['spec']['source'] | TaskEndpoint | undefined,
): RunEndpointSummary | undefined {
  if (!ep) return undefined;
  if (ep.type === 's3') {
    return {
      type: 's3',
      connectionId: ep.connectionId,
      bucket: ep.bucket,
      prefix: ep.prefix,
    };
  }
  return {
    type: 'local',
    nodeId: ep.nodeId,
    path: ep.path,
  };
}

export function formatEndpointShortName(
  rawEndpoint: RunEndpointSummary | CopyRunDetail['spec']['source'] | TaskEndpoint | undefined,
  connections: readonly S3StorageConnection[],
  localRoots: readonly LocalRootView[],
): string {
  const ep = normalizeEndpoint(rawEndpoint);
  if (!ep) return '未指定位置';
  if (ep.type === 's3') {
    const conn = connections.find(item => item.id === ep.connectionId);
    return conn?.displayName || ep.bucket || '对象存储';
  }
  const normPath = ep.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const matchedRoot = localRoots.find(root => {
    const normRoot = root.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return normPath === normRoot || normPath.startsWith(normRoot + '/');
  });
  const leaf = leafFolderFromPath(ep.path);
  if (matchedRoot && matchedRoot.label && matchedRoot.label !== leaf) {
    return `本地 ${leaf}`;
  }
  return `本地 ${matchedRoot?.label || leaf}`;
}

export function formatEndpointFullLabel(
  rawEndpoint: RunEndpointSummary | CopyRunDetail['spec']['source'] | TaskEndpoint | undefined,
  connections: readonly S3StorageConnection[],
): string {
  const ep = normalizeEndpoint(rawEndpoint);
  if (!ep) return '未指定位置';
  if (ep.type === 's3') {
    const connName = connections.find(item => item.id === ep.connectionId)?.displayName || '对象存储';
    const cleanPrefix = ep.prefix.replace(/\/+$/, '');
    return [connName, ep.bucket, cleanPrefix].filter(Boolean).join(' / ');
  }
  return `本机 · ${ep.path}`;
}

export function formatRunHumanTitle(
  run: CopyRunSummary,
  detail?: CopyRunDetail,
): string {
  if (run.origin === 'savedDefinition' && run.definitionName) {
    return run.definitionName;
  }
  const src = normalizeEndpoint(run.sourceEndpoint ?? detail?.spec.source);
  const dst = normalizeEndpoint(run.destinationEndpoint ?? detail?.spec.destination);
  const op = run.operation ?? detail?.spec.operation ?? 'copy';
  const verb = formatRunDirectionVerb(op, src?.type, dst?.type);

  const selKind = run.selectionKind ?? detail?.spec.selection.kind;
  let primaryName = run.primaryItemName ?? null;
  let count = run.selectedItemCount ?? 0;

  if (!primaryName && detail) {
    if (detail.spec.selection.kind === 'file') {
      primaryName = detail.spec.selection.sourceName || detail.spec.selection.destinationName;
      count = 1;
    } else if (detail.spec.selection.kind === 'items') {
      primaryName = detail.spec.selection.items[0]?.name ?? null;
      count = detail.spec.selection.items.length;
    } else if (src) {
      primaryName = src.type === 's3'
        ? (src.prefix.replace(/\/+$/, '').split('/').filter(Boolean).pop() || src.bucket)
        : leafFolderFromPath(src.path);
    }
  }

  if (selKind === 'file' && primaryName) {
    return `${verb} ${primaryName}`;
  }
  if (selKind === 'items' && primaryName) {
    return count > 1 ? `${verb} ${primaryName} 等 ${count} 项` : `${verb} ${primaryName}`;
  }
  if (primaryName) {
    return `${verb} ${primaryName}/ 目录`;
  }
  return `${verb}目录文件`;
}

export function resolveRunFormatBadge(
  run: CopyRunSummary,
  detail?: CopyRunDetail,
): { readonly label: string; readonly category: FileFormatCategory } {
  const selKind = run.selectionKind ?? detail?.spec.selection.kind;
  const primaryName = run.primaryItemName
    ?? (detail?.spec.selection.kind === 'file'
      ? detail.spec.selection.sourceName
      : detail?.spec.selection.kind === 'items'
        ? detail.spec.selection.items[0]?.name
        : '');
  if (selKind === 'file' && primaryName) {
    const fmt = resolveFileFormat({ name: primaryName });
    const shortExt = fmt.rawExtension ? fmt.rawExtension.slice(0, 4).toUpperCase() : 'FILE';
    return { label: shortExt, category: fmt.category };
  }
  if (selKind === 'items' && (run.selectedItemCount ?? 0) > 1) {
    return { label: '多选', category: 'directory' };
  }
  return { label: '目录', category: 'directory' };
}

export function formatRunStatusLabel(status: CopyRunStatus, percent?: number | null): string {
  if (status === 'running' && typeof percent === 'number' && percent > 0 && percent < 100) {
    return `传输中 ${percent}%`;
  }
  const labels: Record<CopyRunStatus, string> = {
    queued: '等待开始',
    submitting: '准备中',
    running: '传输中',
    succeeded: '已完成',
    partial: '部分失败',
    failed: '传输失败',
    cancelling: '正在停止',
    cancelled: '已取消',
    reconciling: '收尾核对',
    unknown: '中断待续',
  };
  return labels[status] || '已完成';
}

export function formatConflictPolicyHuman(policy: TransferConflictPolicy | undefined): string {
  if (policy === 'skipExisting') return '跳过已存在文件';
  if (policy === 'updateNewer') return '仅更新较新文件';
  return '覆盖同名文件';
}

export function formatVerificationHuman(mode: 'default' | 'checksum' | 'readback' | undefined): string {
  if (mode === 'checksum') return '校验和比对';
  if (mode === 'readback') return '传输后读回校验';
  return '按文件大小与修改时间核对';
}

export function formatPlannedActionHuman(
  action: RunLedgerItem['plannedAction'],
  sourceType?: 's3' | 'local',
  destinationType?: 's3' | 'local',
): string {
  if (action === 'delete') return '同步清理';
  if (action === 'update') return '覆盖更新';
  if (action === 'skip') return '跳过同名';
  if (sourceType === 's3' && destinationType === 'local') return '下载写入';
  if (sourceType === 'local' && destinationType === 's3') return '上传写入';
  return '新增复制';
}

export function formatLedgerOutcomeHuman(
  item: RunLedgerItem,
  verification: 'default' | 'checksum' | 'readback' | undefined,
): { readonly label: string; readonly tone: 'ok' | 'warn' | 'danger' | 'accent' | 'muted' } {
  if (item.outcome === 'succeeded') {
    const verified = verification === 'checksum' || verification === 'readback';
    return { label: verified ? '✓ 校验通过' : '✓ 已完成', tone: 'ok' };
  }
  if (item.outcome === 'skipped') {
    return { label: '已跳过', tone: 'muted' };
  }
  if (item.outcome === 'failed') {
    return { label: item.errorMessage || '传输失败', tone: 'danger' };
  }
  if (item.outcome === 'unconfirmed') {
    return { label: '中断未确认', tone: 'warn' };
  }
  if (item.outcome === 'running') {
    return { label: '正在传输…', tone: 'accent' };
  }
  return { label: '等待传输', tone: 'muted' };
}

export function describeRunFailureHuman(errorCode: string | null | undefined, status: CopyRunStatus): string {
  if (status === 'unknown' || errorCode === 'INSTANCE_LOST') {
    return '上次传输在完成前意外中断。已写入目标端的文件保持安全，点击「继续未完成文件」即可扫描并补传剩余项。';
  }
  if (status === 'cancelled') {
    return '本次传输已手动停止。若需补传其余文件，可点击「继续未完成文件」。';
  }
  const map: Record<string, string> = {
    ACCESS_DENIED: '存储访问权限不足或连接处于只读状态，请检查连接凭据与权限。',
    BUCKET_NOT_FOUND: '源或目标存储桶不存在，请核对存储桶名称。',
    OBJECT_NOT_FOUND: '部分源文件在传输时已不存在或被移动。',
    DISK_FULL: '本地磁盘剩余空间不足，请清理空间后继续未完成文件。',
    CHECKSUM_MISMATCH: '文件完整性校验不一致，系统已自动拦截损坏文件写入。',
    NETWORK_INTERRUPTED: '网络连接波动或存储服务响应超时，可点击「继续未完成文件」补传。',
    PATH_DENIED: '本地文件夹缺少写入权限或目标文件正被其他程序占用。',
    SOURCE_CREDENTIAL_MISSING: '源连接密钥不可用，请在配置中心检查连接密钥。',
    DESTINATION_CREDENTIAL_MISSING: '目标连接密钥不可用，请在配置中心检查连接密钥。',
    SOURCE_ENDPOINT_MISSING: '源存储连接不存在或已停用。',
    DESTINATION_ENDPOINT_MISSING: '目标存储连接不存在或已停用。',
  };
  if (errorCode && map[errorCode]) return map[errorCode];
  if (status === 'partial') {
    return '部分文件未能完成传输，可在下方台账筛选「仅看失败」查看具体原因，或直接点击「继续未完成文件」。';
  }
  return '传输过程中遇到异常，可在下方台账查看具体失败文件，或点击「继续未完成文件」重试。';
}
