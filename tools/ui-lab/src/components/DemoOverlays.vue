<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { DialogRoot, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose } from 'reka-ui';
import { ArrowRight, Check, FileText, X } from '@lucide/vue';
import { clone, defaultTask, demoId, useDemo } from '../demo';
import type { RunStatus } from '../demo';
import { uploadMetadata } from '../upload';

const demo = useDemo();
const presetName = ref('');
const includeLocations = ref(false);
const error = ref('');
const files = ref<{ name: string; size: number }[]>([]);
const filePicker = ref<HTMLInputElement>();
const directoryPicker = ref<HTMLInputElement>();
const consent = ref(false);
const runTab = ref('详情');
const runFilter = ref('全部');
const shareUrl = ref('');
const expiry = ref('1');
const nodeName = ref('');
const nodeEndpoint = ref('');
const mountPath = ref('N:');
const mountConnection = ref('production');
const mountCache = ref('writes');
const downloadPath = ref('Downloads');
const titles = { preset: '保存预设模板', upload: '上传文件', download: '下载所选项目', delete: '删除所选项目', object: '对象详情', node: '登记执行节点', mount: '配置挂载', confirm: '操作确认' };
const modalOpen = computed({ get: () => !!demo.modal, set: open => { if (!open) demo.modal = ''; } });
const title = computed(() => demo.modal === 'confirm' ? demo.pendingConfirmation?.title || '操作确认' : demo.modal ? titles[demo.modal] : '操作');
const statusLabel: Record<RunStatus, string> = { running: '正在运行', paused: '已暂停', completed: '已完成', failed: '失败', cancelled: '已取消', unknown: '待核对' };
const visibleRuns = computed(() => demo.runs.filter(run => (!demo.historyTaskId || run.task.id === demo.historyTaskId) && (runFilter.value === '全部' || (runFilter.value === '进行中' ? ['running', 'paused'].includes(run.status) : runFilter.value === '待核对' ? run.status === 'unknown' : ['completed', 'failed', 'cancelled'].includes(run.status)))));

watch(() => demo.modal, () => { error.value = ''; consent.value = false; files.value = demo.modal === 'upload' ? clone(demo.actionSnapshot?.files || []) : []; shareUrl.value = ''; presetName.value = demo.draft.name ? demo.draft.name + '模板' : ''; includeLocations.value = false; if (demo.modal === 'download') downloadPath.value = demo.preferences.downloadDirectory; });
watch(() => demo.selectedRunId, () => runTab.value = '详情');
watch(() => demo.transfersOpen, () => runFilter.value = '全部');

function savePreset() {
  if (!presetName.value.trim()) { error.value = '请填写预设名称。'; return; }
  if (demo.presets.some(preset => preset.name === presetName.value.trim())) { error.value = '预设名称已存在。请使用另一个名称。'; return; }
  if (!demo.validate({ ...demo.draft, name: demo.draft.name || presetName.value }) && (includeLocations.value || demo.errors.some(item => /并发|重试|带宽/.test(item)))) { error.value = demo.errors.join(' '); return; }
  const task = clone(demo.draft); task.id = ''; task.entries = []; task.scope = 'directory';
  if (!includeLocations.value) { task.source = { connectionId: '', bucket: '', path: '' }; task.target = { connectionId: '', bucket: '', path: '' }; }
  demo.presets.push({ id: demoId('preset'), name: presetName.value.trim(), includeLocations: includeLocations.value, task });
  demo.log('保存预设', presetName.value); demo.errors = []; demo.modal = ''; demo.taskPage = 'presets';
}

function selectFiles(event: Event) {
  consent.value = false; error.value = '';
  const input = event.target as HTMLInputElement;
  const other = input === filePicker.value ? directoryPicker.value : filePicker.value;
  if (other) other.value = '';
  try { files.value = uploadMetadata(input.files || []); }
  catch (reason) { files.value = []; input.value = ''; error.value = (reason as Error).message; }
}

function submitFileAction() {
  const snapshot = demo.actionSnapshot;
  if (!snapshot || !consent.value) return;
  if (demo.modal === 'upload' && !files.value.length) { error.value = '请先选择本地文件。文件内容不会被读取或上传。'; return; }
  if (demo.modal !== 'upload' && !snapshot.entries.length) { error.value = '请先选择项目。'; return; }
  const task = defaultTask();
  const action = demo.modal === 'upload' ? '上传' : demo.modal === 'download' ? '下载' : '删除';
  task.name = action + ' · ' + (files.value[0]?.name || snapshot.entries.length + ' 项');
  task.source = clone(snapshot.location); task.target = clone(snapshot.location);
  if (demo.modal === 'upload') task.source = { connectionId: 'desktop-file-picker', connectionName: '本机桌面', bucket: '所选本地文件', path: '' };
  if (demo.modal === 'download') {
    if (!downloadPath.value.trim()) { error.value = '请填写本机目标目录（示例）。不会在磁盘创建此目录。'; return; }
    task.target = { connectionId: 'desktop-download', connectionName: '本机桌面', bucket: '本机目标目录（模拟）', path: downloadPath.value };
  }
  task.entries = demo.modal === 'upload' ? files.value.map(file => file.name) : [...snapshot.entries]; task.scope = 'explicit';
  const run = demo.addRun(task, action);
  run.logs.push('[模拟] 仅生成 UI 运行记录，不读取文件、不修改存储、不写入本地磁盘。');
  demo.modal = ''; demo.showTransfers(run.id);
}

function registerNode() {
  if (!nodeName.value.trim()) { error.value = '请填写节点名称。'; return; }
  try { const endpoint = new URL(nodeEndpoint.value); if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error(); }
  catch { error.value = '请输入不含凭据的 HTTP(S) 地址。不会发送网络请求。'; return; }
  demo.nodes.push({ id: demoId('node'), name: nodeName.value.trim(), location: '远程 · ' + nodeEndpoint.value, status: '待探测', mode: '远程裸 RC', identity: '尚未核对' });
  demo.log('登记节点', nodeName.value, '未连接 · 仅示例配置'); demo.modal = ''; nodeName.value = ''; nodeEndpoint.value = '';
}

function mount() {
  if (!mountPath.value.trim()) { error.value = '请填写挂载点。'; return; }
  if (demo.mounts.some(item => item.path === mountPath.value.trim())) { error.value = '此挂载点已存在。'; return; }
  demo.mounts.push({ id: demoId('mount'), name: '存储挂载', connectionId: mountConnection.value, path: mountPath.value.trim(), cache: mountCache.value, status: '已挂载（模拟）' });
  demo.log('挂载', mountPath.value); demo.modal = '';
}
</script>

<template>
  <DialogRoot v-model:open="demo.transfersOpen"><DialogPortal><DialogOverlay class="dialog-overlay" /><DialogContent class="demo-drawer" aria-describedby="transfer-description">
    <header class="demo-page-heading"><div><DialogTitle>传输列表</DialogTitle><DialogDescription id="transfer-description">沿用原有入口 · {{ demo.historyTaskId ? '当前任务运行历史' : '无需离开文件浏览' }} · 全部为模拟记录</DialogDescription></div><DialogClose class="icon-button" aria-label="关闭传输列表"><X :size="17" /></DialogClose></header>
    <div class="demo-page-body"><nav class="demo-tabs" aria-label="运行筛选"><button v-for="filter in ['全部', '进行中', '待核对', '已结束']" :key="filter" :class="{ active: runFilter === filter }" @click="runFilter = filter">{{ filter }}</button></nav>
      <p v-if="!visibleRuns.length" class="empty-state">暂无匹配运行。保存任务配置不会生成运行记录。</p>
      <article v-for="run in visibleRuns" :key="run.id" class="demo-run" :class="{ selected: demo.selectedRunId === run.id }">
        <button class="demo-run-summary" :aria-label="'查看运行 ' + run.id" @click="demo.selectedRunId = run.id"><span><strong>{{ run.task.name }}</strong><small>{{ run.kind }} · {{ run.id }}</small></span><span class="demo-status" :class="{ warning: run.status === 'unknown' || run.status === 'failed' }">{{ statusLabel[run.status] }}</span></button>
        <p class="muted">{{ demo.locationText(run.task.source) }} <template v-if="run.kind !== '删除'"><ArrowRight :size="12" /> {{ demo.locationText(run.task.target) }}</template><template v-else> · 删除位置快照</template></p><progress :value="run.progress" max="100" :aria-label="run.task.name + '进度'" /><small class="muted">示例进度 {{ run.progress }}% · 无真实速度或剩余时间估计</small>
        <div v-if="demo.selectedRunId === run.id" class="demo-run-details"><nav class="demo-tabs" aria-label="运行详情标签"><button v-for="tab in ['详情', '文件结果', '运行日志']" :key="tab" :class="{ active: runTab === tab }" @click="runTab = tab">{{ tab }}</button></nav>
          <dl v-if="runTab === '详情'" class="demo-definition"><dt>执行位置</dt><dd>{{ run.task.node }} · 示例实例</dd><dt>开始时间</dt><dd>{{ run.started }}</dd><dt>参数快照</dt><dd>并发 {{ run.task.options.transfers }} · {{ run.task.options.bandwidth || 0 }} MiB/s（0 不限速）</dd><dt>范围快照</dt><dd>{{ run.task.scope === 'explicit' ? run.task.entries.length + ' 个已选项目' : '目录及子目录' }}</dd></dl>
          <div v-else-if="runTab === '文件结果'"><p class="muted">示例文件结果，不是实际枚举或远程证据。</p><table class="demo-table"><thead><tr><th>文件</th><th>结果</th></tr></thead><tbody><tr v-for="name in (run.task.entries.length ? run.task.entries.slice(0, 20) : ['autumn-cover.png', 'brand-assets.zip', 'catalog-2026.pdf'])" :key="name"><td>{{ name }}</td><td>{{ run.status === 'completed' ? '模拟成功' : run.status === 'unknown' ? '未知 · 需核对' : statusLabel[run.status] }}</td></tr></tbody></table></div>
          <pre v-else class="demo-code">{{ run.logs.join('\n') }}</pre>
          <div v-if="run.status === 'unknown'" class="demo-warning">节点失联不代表任务失败。禁止自动重发。请核对同一实例及运行标识。</div>
          <div class="demo-actions">
            <button v-if="run.status === 'running'" class="button" @click="demo.transition(run, 'paused')">模拟暂停</button><button v-if="run.status === 'paused'" class="button" @click="demo.transition(run, 'running')">模拟继续</button>
            <template v-if="run.status === 'running'"><button class="button" @click="demo.transition(run, 'completed')">模拟完成</button><button class="button" @click="demo.transition(run, 'failed')">模拟失败</button><button class="button" @click="demo.transition(run, 'unknown')">模拟失联</button></template>
            <button v-if="['running', 'paused'].includes(run.status)" class="text-button" @click="demo.confirm('取消此运行？', '仅改变模拟运行状态。真实执行阶段需要请求取消并核对最终状态。', () => demo.transition(run, 'cancelled'))">请求取消</button>
            <template v-if="run.status === 'unknown'"><button class="button" @click="demo.confirm('核对为仍在运行？', '模拟已匹配同一节点实例和运行标识。不会新建或重发任务。', () => demo.transition(run, 'running'))">模拟核对：仍在运行</button><button class="button" @click="demo.confirm('核对为已完成？', '模拟已获得同一运行的最终结果。不会新建任务。', () => demo.transition(run, 'completed'))">模拟核对：已完成</button></template>
            <button v-if="['failed', 'cancelled', 'completed'].includes(run.status) && ['复制', '同步'].includes(run.kind)" class="button" @click="demo.editTask({ ...clone(run.task), id: '' }); demo.transfersOpen = false">基于快照新建草稿</button>
          </div>
        </div>
      </article>
    </div><footer class="demo-page-footer"><span class="muted">运行状态由演示按钮推进，不连接 rclone。</span><span class="spacer" /><DialogClose class="button">返回工作区</DialogClose></footer>
  </DialogContent></DialogPortal></DialogRoot>

  <DialogRoot v-model:open="modalOpen"><DialogPortal><DialogOverlay class="dialog-overlay demo-modal-overlay" /><DialogContent class="dialog-content demo-modal">
    <div class="dialog-heading"><DialogTitle>{{ title }}</DialogTitle><DialogClose class="icon-button" aria-label="关闭操作对话框"><X :size="17" /></DialogClose></div><DialogDescription class="muted">前端交互 Demo · 所有操作仅在当前会话模拟。请勿填写真实凭据。</DialogDescription>
    <div class="dialog-body demo-form">
      <template v-if="demo.modal === 'preset'"><label>预设名称<input v-model="presetName" aria-label="预设名称" maxlength="80" /></label><label class="demo-check"><input v-model="includeLocations" type="checkbox" aria-label="预设包含位置" />包含源、目标与执行节点</label><p>默认仅保存传输参数。预设不包含密钥、已选文件或运行批准；使用时创建独立草稿。</p></template>
      <template v-else-if="['upload', 'download', 'delete'].includes(demo.modal)"><article class="demo-card"><strong>位置快照</strong><p v-if="demo.actionSnapshot">{{ demo.locationText(demo.actionSnapshot.location) }}</p></article>
        <template v-if="demo.modal === 'upload'"><div class="demo-grid two"><label class="demo-upload"><FileText :size="25" /><span>选择本地文件 · 仅使用名称和大小</span><input ref="filePicker" type="file" multiple aria-label="选择上传文件" @change="selectFiles" /></label><label class="demo-upload"><FileText :size="25" /><span>选择本地目录 · 保留相对层级</span><input ref="directoryPicker" type="file" multiple webkitdirectory aria-label="选择上传目录" @change="selectFiles" /></label></div><p class="muted">已选 {{ files.length }} 个文件 · 上限 1000 · 不读取文件内容。目录清单保留相对层级；超限不提交部分清单。</p><ul><li v-for="file in files.slice(0, 20)" :key="file.name">{{ file.name }} · {{ (file.size / 1024).toFixed(1) }} KB</li></ul><p v-if="files.length > 20" class="muted">仅显示前 20 项；确认将使用全部 {{ files.length }} 项。</p></template>
        <template v-else><p>已选 {{ demo.actionSnapshot?.entries.length }} 项</p><pre class="demo-code">{{ demo.actionSnapshot?.entries.slice(0, 20).join('\n') }}</pre></template>
        <label v-if="demo.modal === 'download'">本机目标目录（示例）<input v-model="downloadPath" aria-label="本机下载目标目录" /></label><div class="demo-warning">{{ demo.modal === 'delete' ? '删除不可撤销。此 Demo 仅创建模拟删除记录，不移除存储文件或当前缓存。' : demo.modal === 'download' ? '生成模拟下载运行，不写入本机文件系统。' : '不读取文件内容，不向任何服务上传。' }}</div><label class="demo-check"><input v-model="consent" type="checkbox" aria-label="确认文件操作" />我已核对位置及所选项目，仅执行模拟操作</label>
      </template>
      <template v-else-if="demo.modal === 'object' && demo.object"><nav class="demo-tabs"><button v-for="tab in (['preview', 'properties', 'share'] as const)" :key="tab" :class="{ active: demo.object.tab === tab }" @click="demo.object.tab = tab">{{ { preview: '预览', properties: '属性', share: '对象分享' }[tab] }}</button></nav><h2>{{ demo.object.entry.name }}</h2><p class="muted">{{ demo.locationText(demo.object.location) }}</p>
        <div v-if="demo.object.tab === 'preview'"><div class="demo-warning">以下为固定示例文本，不是所选对象的真实内容。</div><pre class="demo-code">BucketView · 对象预览示例

文件内容读取将在 Electron 阶段按协议能力接入。
二进制和超大文件需要有界预览，不默认下载整个对象。</pre></div>
        <dl v-else-if="demo.object.tab === 'properties'" class="demo-definition"><dt>原始对象键</dt><dd>{{ demo.object.entry.objectName }}</dd><dt>大小</dt><dd>{{ demo.object.entry.size }} bytes</dd><dt>最后修改</dt><dd>{{ demo.object.entry.modified }}</dd><dt>ETag / 校验和</dt><dd>未读取 · 不推定内容相同</dd><dt>存储类型</dt><dd>Standard（示例）</dd></dl>
        <template v-else><p>对象分享与 Connection Share 不同。连接分享的创建与导入继续后置。</p><label>有效期<select v-model="expiry" aria-label="对象分享有效期"><option value="1">1 小时</option><option value="24">24 小时</option></select></label><button class="button" @click="shareUrl = 'https://share.example.invalid/demo/' + encodeURIComponent(demo.object.entry.objectName) + '?hours=' + expiry; demo.log('生成对象分享示例', demo.object.entry.name, '不可访问的占位链接')">生成示例链接</button><p v-if="shareUrl" class="demo-code">{{ shareUrl }}</p><p class="muted">.invalid 域名不可访问；不创建真实访问授权。</p></template>
      </template>
      <template v-else-if="demo.modal === 'node'"><label>节点名称<input v-model="nodeName" aria-label="节点名称" /></label><label>RC 地址<input v-model="nodeEndpoint" aria-label="RC 地址" placeholder="https://node.example.invalid:5572" /></label><div class="demo-warning">真实接入需核对 TLS / 隧道、实例指纹与凭据。此处不会连接或保存令牌。</div></template>
      <template v-else-if="demo.modal === 'mount'"><label>存储连接<select v-model="mountConnection" aria-label="挂载连接"><option v-for="connection in demo.configConnections.filter(item => item.provider === 'S3 兼容')" :key="connection.id" :value="connection.id">{{ connection.name }}</option></select></label><label>本机挂载点<input v-model="mountPath" aria-label="本机挂载点" /></label><label>VFS 缓存<select v-model="mountCache" aria-label="VFS 缓存"><option value="off">off</option><option value="writes">writes</option><option value="full">full</option></select></label><p class="muted">VFS 缓存不进入复制队列。本机挂载点不代表远程节点路径。</p></template>
      <template v-else-if="demo.modal === 'confirm'"><div class="demo-warning">{{ demo.pendingConfirmation?.detail }}</div></template>
      <p v-if="error" class="demo-warning" role="alert">{{ error }}</p>
    </div>
    <footer class="dialog-footer"><DialogClose class="button">{{ demo.modal === 'object' ? '关闭详情' : '取消' }}</DialogClose><button v-if="demo.modal === 'preset'" class="button primary" @click="savePreset">保存预设</button><button v-if="['upload', 'download', 'delete'].includes(demo.modal)" class="button primary" :disabled="!consent" @click="submitFileAction">确认模拟{{ demo.modal === 'upload' ? '上传' : demo.modal === 'delete' ? '删除' : '下载' }}</button><button v-if="demo.modal === 'node'" class="button primary" @click="registerNode">保存示例节点</button><button v-if="demo.modal === 'mount'" class="button primary" @click="mount">模拟挂载</button><button v-if="demo.modal === 'confirm'" class="button primary" @click="demo.pendingConfirmation?.run(); demo.modal = ''"><Check :size="14" />确认操作</button></footer>
  </DialogContent></DialogPortal></DialogRoot>
</template>
