import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { connections } from './fixtures';
import { useLabWorkspace } from './workspace';
import type { LabPane } from './workspace';
import type { LabEntry } from './fixtures';
import type { UploadMetadata } from './upload';

export type DemoSection = 'files' | 'tasks' | 'nodes' | 'mounts' | 'audit' | 'automation' | 'states' | 'platform';
export interface DemoLocation { connectionId: string; bucket: string; path: string; connectionName?: string }
export interface DemoTask {
  id: string; name: string; operation: 'copy' | 'sync'; node: string;
  source: DemoLocation; target: DemoLocation; scope: 'directory' | 'explicit'; entries: string[];
  options: { transfers: number; checkers: number; bandwidth: number; retries: number; overwrite: string; verify: string; include: string; exclude: string };
}
export interface DemoPreset { id: string; name: string; includeLocations: boolean; task: DemoTask }
export type RunStatus = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'unknown';
export interface DemoRun { id: string; task: DemoTask; status: RunStatus; progress: number; started: string; logs: string[]; kind: string }
export interface DemoConnection { id: string; name: string; provider: string; s3Provider?: string; advanced?: Record<string, string | boolean | number>; group: string; endpoint: string; region: string; scope: string; bucket: string; prefix: string; defaultPath: string; credential: string; credentialRevision?: string; node: string; rootPath?: string; pathStyle: boolean; enabled: boolean; configLocked: boolean }
export const clone = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value));
let sequence = 0;
export const demoId = (prefix: string) => `${prefix}-${++sequence}`;
const within = (path: string, prefix: string) => !prefix || path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : prefix + '/');

export function defaultTask(): DemoTask {
  return { id: '', name: '', operation: 'copy', node: '本机桌面',
    source: { connectionId: 'production', bucket: 'assets-production', path: '' },
    target: { connectionId: 'backup', bucket: 'assets-backup', path: '' }, scope: 'directory', entries: [],
    options: { transfers: 4, checkers: 8, bandwidth: 0, retries: 3, overwrite: 'different', verify: 'metadata', include: '', exclude: '*.tmp;*.part' } };
}

function seedSnapshot(task: DemoTask): DemoTask {
  const snapshot = clone(task);
  for (const side of ['source', 'target'] as const) snapshot[side].connectionName = connections.find(connection => connection.id === snapshot[side].connectionId)?.displayName;
  return snapshot;
}

export const useDemo = defineStore('workbench-demo', () => {
  const workspace = useLabWorkspace();
  const section = ref<DemoSection>('files');
  const taskPage = ref<'list' | 'edit' | 'presets' | 'review'>('list');
  const draft = ref<DemoTask>(defaultTask());
  const draftBaseline = ref(JSON.stringify(draft.value));
  const hasDraft = computed(() => JSON.stringify(draft.value) !== draftBaseline.value || (!draft.value.id && !!draft.value.name.trim()));
  const tasks = ref<DemoTask[]>([
    { ...defaultTask(), id: 'task-media', name: '媒体资源备份' },
    { ...defaultTask(), id: 'task-catalog', name: '产品资料归档', source: { connectionId: 'sandbox', bucket: 'assets-sandbox', path: 'catalog/' } },
  ]);
  const presets = ref<DemoPreset[]>([{ id: 'preset-backup', name: '标准备份 · 不限速', includeLocations: false, task: defaultTask() }]);
  const runs = ref<DemoRun[]>([
    { id: 'run-demo-0142', task: seedSnapshot(tasks.value[0]), status: 'running', progress: 56, started: '示例 · 16:42:08', kind: '复制', logs: ['[示例] 读取范围快照', '[示例] 正在传输 brand-assets.zip'] },
    { id: 'run-demo-0141', task: seedSnapshot(tasks.value[1]), status: 'unknown', progress: 32, started: '示例 · 15:30:00', kind: '复制', logs: ['[示例] 节点连接中断；任务可能仍在运行。禁止自动重发。'] },
  ]);
  const configConnections = ref<DemoConnection[]>(connections.map(item => ({ id: item.id, name: item.displayName, provider: 'S3 兼容', group: item.group,
    endpoint: item.profile.publicConfig.endpoint, s3Provider: 'Other', region: 'us-east-1', scope: 'bucket', bucket: item.bucket, prefix: '', defaultPath: '', credential: '仅会话 · 示例引用', credentialRevision: 'example-session', node: '本机桌面', pathStyle: item.profile.publicConfig.pathStyle ?? true, enabled: item.profile.enabled, configLocked: item.profile.configLocked })));
  const preferences = ref({ logLevel: 'info', downloadDirectory: 'C:\\Users\\Demo\\Downloads', closeBehavior: 'hide', confirmExit: true });
  const plugins = ref(['rclone', 'WinFsp', 'mpv'].map(name => ({ name, path: '', checkedPath: '', status: '未配置' })));
  const settingsConnectionId = ref('');
  const audit = ref([{ id: demoId('event'), time: '示例 · 16:42', action: '启动复制', detail: '媒体资源备份 · run-demo-0142', result: '模拟运行' }]);
  const nodes = ref([{ id: 'desktop', name: '本机桌面', location: 'Windows · 本机文件系统', status: '就绪', mode: '本机 RC', identity: 'desktop-demo-a12f' },
    { id: 'edge', name: 'shanghai-edge-01', location: 'Linux · 上海机房 · TLS', status: '就绪', mode: '远程裸 RC', identity: 'instance-demo-8ad2' },
    { id: 'archive', name: 'archive-edge-02', location: 'Linux · 归档机房', status: '不可用', mode: '远程裸 RC', identity: '尚未核对' }]);
  const mounts = ref([{ id: 'mount-media', name: '生产素材盘', connectionId: 'production', path: 'M:', cache: 'writes', status: '已挂载（模拟）' }]);
  const modal = ref<'' | 'preset' | 'upload' | 'download' | 'delete' | 'object' | 'node' | 'mount' | 'confirm'>('');
  const transfersOpen = ref(false);
  const selectedRunId = ref('run-demo-0142');
  const historyTaskId = ref('');
  const object = ref<{ entry: LabEntry; location: DemoLocation; tab: 'preview' | 'properties' | 'share' }>();
  const actionSnapshot = ref<{ location: DemoLocation; entries: string[]; files: UploadMetadata[] }>();
  const errors = ref<string[]>([]);
  const scopeConfirmed = ref(true);
  const review = ref<DemoTask>();
  const reviewConfirmed = ref(false);
  const simulation = ref<'success' | 'failure'>('success');
  const compareResult = ref(false);
  const compareFilter = ref('all');
  const compareStatus = (entry: LabEntry) => entry.type === 'directory' ? 'directory' : entry.size % 3 === 0 ? 'same' : 'different';
  const pendingConfirmation = ref<{ title: string; detail: string; run: () => void }>();
  const selectedRun = computed(() => runs.value.find(run => run.id === selectedRunId.value));
  const activeCount = computed(() => runs.value.filter(run => run.status === 'running' || run.status === 'paused').length);
  const locationText = (location: DemoLocation) => `${location.connectionName || configConnections.value.find(item => item.id === location.connectionId)?.name || '未选择'} / ${location.bucket || '未选择容器'} / ${location.path || '根目录'}`;

  function log(action: string, detail: string, result = '模拟完成') {
    audit.value.unshift({ id: demoId('event'), time: new Date().toLocaleTimeString('zh-CN'), action, detail, result });
  }

  function paneLocation(pane: LabPane): DemoLocation {
    return { connectionId: workspace.connection(pane).id, bucket: pane.browserState!.location.bucket, path: pane.browserState!.location.prefix };
  }

  function selectedNames(pane: LabPane): string[] {
    return pane.browserState!.selected.map(key => (JSON.parse(key) as [string, string])[1]);
  }

  function newTask(fromBrowser = false, discard = false, previewAfter = false,
    context = fromBrowser && workspace.source ? { source: paneLocation(workspace.source), entries: selectedNames(workspace.source), target: workspace.target ? paneLocation(workspace.target) : undefined } : undefined) {
    if (hasDraft.value && !discard) { confirm('放弃当前任务草稿？', '新建任务不会保存当前未提交修改。已保存任务和已提交运行不受影响。', () => newTask(fromBrowser, true, previewAfter, context)); return; }
    draft.value = defaultTask();
    draft.value.name = fromBrowser ? '文件工作区复制' : '';
    if (context) {
      draft.value.source = clone(context.source);
      draft.value.entries = [...context.entries];
      draft.value.scope = draft.value.entries.length ? 'explicit' : 'directory';
      if (context.target) draft.value.target = clone(context.target);
    }
    scopeConfirmed.value = true;
    errors.value = [];
    review.value = undefined;
    draftBaseline.value = JSON.stringify(draft.value);
    section.value = 'tasks'; taskPage.value = 'edit';
    if (previewAfter) preflight();
  }

  function taskFromPane(pane: LabPane, path = pane.browserState!.location.prefix, entries = selectedNames(pane), bucket = pane.browserState!.location.bucket) {
    if (!bucket) { workspace.notice = '请先打开一个 Bucket，再创建任务。'; return; }
    const other = pane.paneId === workspace.target?.paneId ? workspace.source : workspace.target;
    newTask(true, false, false, { source: { ...paneLocation(pane), bucket, path }, entries: [...entries], target: other ? paneLocation(other) : undefined });
  }

  function editTask(task: DemoTask, previewAfter = false, discard = false) {
    if (hasDraft.value && !discard && JSON.stringify(task) !== JSON.stringify(draft.value)) {
      confirm('放弃当前任务草稿？', '打开另一任务不会保存当前修改。已保存配置和运行不受影响。', () => editTask(task, previewAfter, true)); return;
    }
    draft.value = clone(task); scopeConfirmed.value = true; errors.value = [];
    for (const side of ['source', 'target'] as const) delete draft.value[side].connectionName;
    draftBaseline.value = JSON.stringify(draft.value);
    section.value = 'tasks'; taskPage.value = 'edit';
    if (previewAfter) preflight();
  }

  function validate(task = draft.value) {
    const problems: string[] = [];
    if (!task.name.trim()) problems.push('请填写任务名称。');
    if (!scopeConfirmed.value) problems.push('位置或范围已变化，请重新确认复制范围。');
    for (const side of ['source', 'target'] as const) {
      const location = task[side];
      const label = side === 'source' ? '源' : '目标';
      const connection = configConnections.value.find(item => item.id === location.connectionId);
      if (!connection || !location.bucket.trim()) problems.push(`请选择${label}存储及容器。`);
      else if (connection.provider !== 'S3 兼容') problems.push(`${label}位置协议尚未接入此复制 Demo，请选择 S3 示例连接。`);
      else if (!connection.enabled) problems.push(`${label}连接已停用。`);
      else if (connection.scope !== 'all' && (location.bucket !== connection.bucket || (connection.scope === 'prefix' && !within(location.path, connection.prefix)))) problems.push(`${label}位置超出示例连接范围。`);
    }
    if (task.source.connectionId === task.target.connectionId && task.source.bucket === task.target.bucket) {
      const source = task.source.path; const target = task.target.path;
      if (within(source, target) || within(target, source)) problems.push('同一容器的源和目标范围不能相同或相互包含。');
    }
    if (task.node !== '本机桌面') problems.push('远程执行只展示能力与风险；当前复制 Demo 请使用本机桌面。');
    for (const [key, minimum, maximum, label] of [['transfers', 1, 64, '并发传输数'], ['checkers', 1, 128, '并发检查数'], ['retries', 0, 20, '重试次数']] as const) {
      const value = task.options[key];
      if (!Number.isInteger(value) || value < minimum || value > maximum) problems.push(`${label}须为 ${minimum}–${maximum} 的整数。`);
    }
    if (!Number.isFinite(task.options.bandwidth) || task.options.bandwidth < 0) problems.push('带宽上限须为非负数。');
    if (task.scope === 'explicit' && !task.entries.length) problems.push('显式范围至少需要一个已选项目。');
    errors.value = problems;
    return !problems.length;
  }

  function saveTask() {
    if (!validate()) return;
    draft.value.id ||= demoId('task');
    const index = tasks.value.findIndex(task => task.id === draft.value.id);
    if (index < 0) tasks.value.push(clone(draft.value)); else tasks.value[index] = clone(draft.value);
    draftBaseline.value = JSON.stringify(draft.value);
    log('保存任务配置', draft.value.name, '未启动传输'); taskPage.value = 'list';
  }

  function preflight() {
    if (!validate()) return;
    if (simulation.value === 'failure') { errors.value = ['模拟预演失败：示例目标暂不可达。未生成执行批准；请重试。']; return; }
    review.value = clone(draft.value); reviewConfirmed.value = false; taskPage.value = 'review';
  }

  function submitReview() {
    if (!reviewConfirmed.value || !review.value || JSON.stringify(review.value) !== JSON.stringify(draft.value)) {
      errors.value = ['配置已变化或尚未确认，请重新预演。']; return;
    }
    const run = addRun(review.value, review.value.operation === 'sync' ? '同步' : '复制');
    review.value = undefined; reviewConfirmed.value = false; taskPage.value = 'list';
    draft.value = defaultTask(); draftBaseline.value = JSON.stringify(draft.value);
    showTransfers(run.id);
  }

  function addRun(task: DemoTask, kind: string) {
    const run: DemoRun = { id: demoId('run-demo'), task: clone(task), status: 'running', progress: 0, started: new Date().toLocaleTimeString('zh-CN'), kind, logs: ['[模拟] 已接受当前范围与参数快照；未向真实存储发送请求。'] };
    for (const side of ['source', 'target'] as const) run.task[side].connectionName ||= configConnections.value.find(connection => connection.id === run.task[side].connectionId)?.name;
    runs.value.unshift(run); log('提交' + kind, run.id + ' · ' + task.name, '模拟运行'); return run;
  }

  function showTransfers(runId?: string, taskId = '') {
    historyTaskId.value = taskId;
    selectedRunId.value = runId || runs.value.find(run => !taskId || run.task.id === taskId)?.id || '';
    transfersOpen.value = true;
  }

  function transition(run: DemoRun, status: RunStatus) {
    const allowed: Record<RunStatus, RunStatus[]> = { running: ['paused', 'completed', 'failed', 'unknown', 'cancelled'], paused: ['running', 'cancelled'], unknown: ['running', 'completed', 'failed'], completed: [], failed: [], cancelled: [] };
    if (!allowed[run.status].includes(status)) return;
    run.status = status;
    if (status === 'completed') run.progress = 100;
    run.logs.push(`[模拟] ${new Date().toLocaleTimeString('zh-CN')} 状态 → ${status}`);
    log('运行状态变化', run.id + ' → ' + status);
  }

  function confirm(title: string, detail: string, run: () => void) {
    pendingConfirmation.value = { title, detail, run }; modal.value = 'confirm';
  }

  function usePreset(preset: DemoPreset, discard = false) {
    if (hasDraft.value && !discard) { confirm('放弃当前任务草稿？', '使用预设会创建新草稿，不保存当前修改。', () => usePreset(preset, true)); return; }
    draft.value = clone(preset.task); draft.value.id = ''; draft.value.name = preset.name + ' · 新任务';
    draft.value.entries = []; draft.value.scope = 'directory';
    if (!preset.includeLocations) { draft.value.source = { connectionId: '', bucket: '', path: '' }; draft.value.target = { connectionId: '', bucket: '', path: '' }; }
    scopeConfirmed.value = false; errors.value = []; section.value = 'tasks'; taskPage.value = 'edit';
  }

  function fileAction(action: 'upload' | 'download' | 'delete', entry?: LabEntry, pane = workspace.source, files: UploadMetadata[] = []) {
    if (!pane || !pane.browserState!.location.bucket) { workspace.notice = '请先打开一个 Bucket，再执行文件操作。'; return; }
    const location = paneLocation(pane);
    if (action === 'upload' && entry?.type === 'directory') location.path = entry.objectName;
    actionSnapshot.value = { location, entries: entry ? [entry.objectName] : selectedNames(pane), files: clone(files) };
    modal.value = action;
  }

  function openObject(entry: LabEntry, pane: LabPane, tab: 'preview' | 'properties' | 'share' = 'preview') {
    object.value = { entry: clone(entry), location: paneLocation(pane), tab }; modal.value = 'object';
  }

  watch(() => JSON.stringify(draft.value), () => {
    review.value = undefined; reviewConfirmed.value = false; errors.value = [];
  }, { flush: 'sync' });
  watch(() => JSON.stringify([workspace.session.activeSourceTabId, workspace.target?.paneId, workspace.source && paneLocation(workspace.source), workspace.target && paneLocation(workspace.target)]), () => { compareResult.value = false; });

  return { section, taskPage, draft, hasDraft, tasks, presets, runs, configConnections, preferences, plugins, settingsConnectionId, audit, nodes, mounts, modal, transfersOpen, selectedRunId, historyTaskId,
    selectedRun, activeCount, object, actionSnapshot, errors, scopeConfirmed, review, reviewConfirmed, simulation, compareResult, compareFilter, compareStatus, pendingConfirmation,
    locationText, paneLocation, log, newTask, taskFromPane, editTask, validate, saveTask, preflight, submitReview, addRun, showTransfers, transition, confirm, usePreset, fileAction, openObject };
});
