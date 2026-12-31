<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { DialogRoot, DialogTrigger, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose } from 'reka-ui';
import { ArrowLeft, Plus, Settings } from '@lucide/vue';
import { useLabWorkspace } from '../workspace';
import { clone, demoId, useDemo } from '../demo';
import type { DemoConnection } from '../demo';
import { connections } from '../fixtures';
import { createS3StorageConnection } from '../../../../src/common/storage-connection';
import ConnectionProfileSummary from './ConnectionProfileSummary.vue';
import DemoEnvironmentSettings from './DemoEnvironmentSettings.vue';
import DemoS3Advanced from './DemoS3Advanced.vue';
import { providerLabels, providerSuggestions, s3Providers } from '../s3-catalog';
import { validateS3Advanced } from '../s3-form';

interface DemoCredential { id: string; label: string; lifetime: 'session' | 'persistent'; revision: string }

const demo = useDemo();
const workspace = useLabWorkspace();
const open = ref(false);
const tab = ref('连接管理');
const detailTab = ref('基本信息');
const search = ref('');
const editing = ref<DemoConnection>(clone(demo.configConnections[0]));
const message = ref('');
const failed = ref(false);
const dirty = ref(false);
const advancedValidationAttempt = ref(0);
const manager = ref<'连接' | '凭据'>('连接');
const credentials = ref<DemoCredential[]>([
  { id: '仅会话 · 示例引用', label: '仅会话 · 示例引用', lifetime: 'session', revision: 'example-session' },
  { id: '系统凭据库 · 示例引用', label: '系统凭据库 · 示例引用', lifetime: 'persistent', revision: 'example-persistent' },
]);
const selectedCredentialId = ref('仅会话 · 示例引用');
const credentialLabel = ref('');
const credentialLifetime = ref<'session' | 'persistent'>('session');
const rotationSelection = ref<string[]>([]);
const selectedCredential = computed(() => credentials.value.find(item => item.id === selectedCredentialId.value));
const credentialUsers = computed(() => demo.configConnections.filter(item => item.credential === selectedCredentialId.value));
const selectedProfile = computed(() => connections.find(item => item.id === editing.value.id)?.profile);
const configLocked = computed(() => demo.configConnections.find(item => item.id === editing.value.id)?.configLocked ?? false);
const filtered = computed(() => demo.configConnections.filter(item => (item.name + item.group + item.node).includes(search.value)));

function setOpen(value: boolean) {
  if (!value && dirty.value) { demo.confirm('放弃未保存连接草稿？', '关闭配置中心不会自动保存当前修改。', () => { dirty.value = false; open.value = false; }); return; }
  open.value = value;
}
watch(open, value => {
  if (!value) return;
  const id = demo.settingsConnectionId || (workspace.source ? workspace.connection(workspace.source).id : demo.configConnections[0].id);
  select(demo.configConnections.find(item => item.id === id) || demo.configConnections[0]); tab.value = '连接管理';
  manager.value = '连接';
  demo.settingsConnectionId = '';
});
watch(() => demo.settingsConnectionId, id => {
  if (!id) return;
  if (!open.value) { open.value = true; return; }
  const connection = demo.configConnections.find(item => item.id === id);
  if (connection) requestSelect(connection);
  demo.settingsConnectionId = '';
});

function select(connection: DemoConnection) {
  editing.value = clone(connection); detailTab.value = '基本信息'; message.value = ''; failed.value = false; dirty.value = false;
  advancedValidationAttempt.value = 0;
}

function requestSelect(connection: DemoConnection) {
  if (!dirty.value) { select(connection); return; }
  demo.confirm('放弃未保存连接草稿？', '切换连接不会自动保存当前修改。', () => select(connection));
}

function newConnection() {
  const create = () => { editing.value = { id: demoId('connection'), name: '', provider: 'S3 兼容', s3Provider: 'Other', group: '开发环境', endpoint: 'https://s3.example.invalid', region: 'us-east-1', scope: 'bucket', bucket: 'demo-bucket', prefix: '', defaultPath: '', credential: '仅会话 · 示例引用', node: '本机桌面', pathStyle: true, enabled: true, configLocked: false }; dirty.value = true; detailTab.value = '基本信息'; message.value = ''; advancedValidationAttempt.value = 0; };
  if (dirty.value) demo.confirm('放弃未保存连接草稿？', '新建连接将替换当前未保存表单。', create); else create();
}

function changeProvider() {
  editing.value.endpoint = editing.value.provider === 'SFTP' ? 'sftp://server.example.invalid:22' : editing.value.provider === '本机文件' ? '' : 'https://storage.example.invalid';
  editing.value.rootPath = editing.value.provider === '本机文件' ? 'C:\\Demo' : '/';
  editing.value.defaultPath = '';
}

function changeS3Provider() {
  const defaults = providerSuggestions[editing.value.s3Provider || 'Other'];
  if (!editing.value.region && defaults?.region) editing.value.region = defaults.region;
  if (!editing.value.endpoint && defaults?.endpoint) editing.value.endpoint = defaults.endpoint;
  message.value = '供应商模板仅给空字段建议；已填写的端点、区域及寻址模式不会被覆盖。当前仅为 Demo 模板。';
}

function createCredential() {
  if (!credentialLabel.value.trim()) { message.value = '请填写示例凭据名称。'; failed.value = true; return; }
  const item = { id: demoId('credential'), label: credentialLabel.value.trim(), lifetime: credentialLifetime.value, revision: demoId('credential-revision') };
  credentials.value.push(item);
  selectedCredentialId.value = item.id;
  credentialLabel.value = '';
  message.value = '已新建 Demo 引用元数据；没有接收、加密或保存真实密钥。'; failed.value = false;
}

function renameCredential() {
  if (!selectedCredential.value || !credentialLabel.value.trim()) return;
  selectedCredential.value.label = credentialLabel.value.trim(); credentialLabel.value = '';
  message.value = '已在 Demo 会话改名；秘密修订不变。'; failed.value = false;
}

function rotateCredential() {
  const selected = selectedCredential.value;
  if (!selected) return;
  if (rotationSelection.value.some(id => credentialUsers.value.find(item => item.id === id)?.configLocked)) {
    message.value = '存在配置锁定的连接，不能轮换其引用。'; failed.value = true; return;
  }
  if (!rotationSelection.value.length) { message.value = '请先明确选择需要更新的连接。'; failed.value = true; return; }
  selected.revision = demoId('credential-revision');
  for (const connection of credentialUsers.value) if (rotationSelection.value.includes(connection.id)) {
    connection.credentialRevision = selected.revision;
    if (editing.value.id === connection.id) editing.value.credentialRevision = selected.revision;
    const fixture = connections.find(item => item.id === connection.id);
    if (fixture) fixture.profile = createS3StorageConnection({ ...fixture.profile, revision: demoId('revision'),
      credentialRef: { ...fixture.profile.credentialRef, revision: selected.revision } });
    workspace.resetConnection(connection.id);
  }
  rotationSelection.value = []; demo.review = undefined; demo.reviewConfirmed = false;
  message.value = '仅模拟引用修订更新；未生成、保存或轮换真实秘密。'; failed.value = false;
}

function deleteCredential() {
  const selected = selectedCredential.value;
  if (!selected) return;
  if (credentialUsers.value.length) { message.value = '该凭据仍被连接引用，不能删除。'; failed.value = true; return; }
  demo.confirm('删除未使用的示例凭据？', '仅删除当前 Demo 会话中的引用元数据，不会撤销云端凭据。', () => {
    credentials.value = credentials.value.filter(item => item.id !== selected.id);
    selectedCredentialId.value = credentials.value[0]?.id || '';
    message.value = '已删除未使用的 Demo 引用。'; failed.value = false;
  });
}

function save() {
  failed.value = true; message.value = '';
  if (configLocked.value) { message.value = '配置已锁定。请先明确解除锁定，再修改或保存。'; return; }
  if (!editing.value.name.trim()) { message.value = '请填写连接名称。'; return; }
  const credential = credentials.value.find(item => item.id === editing.value.credential);
  if (!credential) { message.value = '请选择存在的示例凭据引用。'; return; }
  if (editing.value.provider === 'S3 兼容' && Object.keys(validateS3Advanced(editing.value.advanced || {})).length) {
    detailTab.value = '高级配置'; advancedValidationAttempt.value += 1;
    message.value = '高级字段校验未通过，已展开错误分组；请修正标注字段。'; return;
  }
  const previous = demo.configConnections.find(item => item.id === editing.value.id);
  editing.value.credentialRevision = previous?.credential === editing.value.credential
    ? previous.credentialRevision || credential.revision : credential.revision;
  if (editing.value.provider !== '本机文件') {
    try {
      const endpoint = new URL(editing.value.endpoint);
      const protocols = editing.value.provider === 'SFTP' ? ['sftp:'] : ['https:', 'http:'];
      if (!protocols.includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error();
    } catch { message.value = '配置无效：存储入口须使用协议对应的 URL，不得包含账号、密码或查询参数。'; return; }
  }
  if (editing.value.provider === 'S3 兼容') {
    const connection = editing.value;
    if (connection.scope === 'all' && !connection.bucket && connection.defaultPath) { message.value = '未选择默认 Bucket 时，默认打开路径必须留空。'; return; }
    const revision = demoId('revision');
    try {
      const profile = createS3StorageConnection({ schemaVersion: 1, provider: 's3', id: connection.id, displayName: connection.name.trim(), group: connection.group, enabled: connection.enabled, configLocked: connection.configLocked,
        revision, source: { kind: 'managed' }, publicConfig: { endpoint: connection.endpoint, region: connection.region, useSSL: connection.endpoint.startsWith('https:'), pathStyle: connection.pathStyle },
        credentialRef: { id: connection.credential, revision: connection.credentialRevision, lifetime: credential.lifetime },
        scopePolicy: connection.scope === 'all' ? { kind: 'allAuthorizedBuckets' } : connection.scope === 'prefix' ? { kind: 'prefix', bucket: connection.bucket, prefix: connection.prefix } : { kind: 'bucket', bucket: connection.bucket },
        scopeRevision: revision, defaultLocation: connection.scope === 'all' && !connection.bucket ? null : { connectionId: connection.id, container: connection.bucket, rawPath: connection.scope === 'prefix' && !connection.defaultPath ? connection.prefix : connection.defaultPath, scopeRevision: revision } });
      const fixture = connections.find(item => item.id === connection.id);
      if (fixture) {
        Object.assign(fixture, { displayName: connection.name.trim(), group: connection.group, bucket: connection.bucket, profile });
        if (connection.enabled) workspace.resetConnection(connection.id);
        else {
          for (const tab of [...workspace.session.sourceTabs]) if (tab.endpointRef.kind === 'connection' && tab.endpointRef.connectionId === connection.id) workspace.closeTab(tab.tabId);
          if (workspace.target?.endpointRef.kind === 'connection' && workspace.target.endpointRef.connectionId === connection.id) workspace.closeTarget();
        }
      }
      else connections.push({ id: connection.id, label: connection.name.trim(), displayName: connection.name.trim(), group: connection.group, bucket: connection.bucket, badge: connection.name.trim().slice(0, 1), profile });
    } catch { message.value = 'S3 配置无效：检查端点（不得包含凭据或查询参数）、Bucket、范围和默认位置。默认位置必须位于访问范围内。'; return; }
  }
  const index = demo.configConnections.findIndex(item => item.id === editing.value.id);
  if (index < 0) demo.configConnections.push(clone(editing.value)); else demo.configConnections[index] = clone(editing.value);
  demo.review = undefined; demo.reviewConfirmed = false; demo.scopeConfirmed = false;
  demo.log('保存连接', editing.value.name, '会话配置 · 未测试真实连接'); dirty.value = false; failed.value = false;
  message.value = '已保存到当前 Demo 会话；' + (editing.value.provider === 'S3 兼容' ? '相关文件视图已重置。' : '此协议仅展示配置模型。') + '未保存凭据或执行真实连接测试。';
}

function deleteConnection() {
  if (configLocked.value) return;
  if (demo.configConnections.length < 2 || !demo.configConnections.some(item => item.id === editing.value.id)) return;
  const id = editing.value.id;
  demo.confirm('删除此连接配置？', '将关闭该连接的源标签和目标视图。任务配置与运行快照保留，但引用此连接的草稿需重新选择位置。不会删除存储数据。', () => {
    for (const tab of [...workspace.session.sourceTabs]) if (tab.endpointRef.kind === 'connection' && tab.endpointRef.connectionId === id) workspace.closeTab(tab.tabId);
    if (workspace.target?.endpointRef.kind === 'connection' && workspace.target.endpointRef.connectionId === id) workspace.closeTarget();
    const index = connections.findIndex(item => item.id === id); if (index >= 0) connections.splice(index, 1);
    demo.configConnections = demo.configConnections.filter(item => item.id !== id);
    demo.review = undefined; demo.reviewConfirmed = false; demo.scopeConfirmed = false;
    demo.log('删除连接配置', editing.value.name, '未删除存储数据'); select(demo.configConnections[0]);
  });
}

function unlock() {
  demo.confirm('解除配置锁定？', '只解除当前 Demo 配置的编辑保护，不改变存储权限、访问范围或已提交运行。', () => {
    const fixture = connections.find(item => item.id === editing.value.id);
    const config = demo.configConnections.find(item => item.id === editing.value.id);
    if (!config) return;
    if (fixture) fixture.profile = createS3StorageConnection({ ...fixture.profile, configLocked: false, revision: demoId('revision') });
    config.configLocked = false; select(config);
    demo.review = undefined; demo.reviewConfirmed = false;
    demo.log('解除配置锁定', config.name, '仅 Demo 会话');
  });
}
</script>

<template>
  <DialogRoot :open="open" @update:open="setOpen"><DialogTrigger as-child><button class="icon-button" aria-label="配置中心" title="配置中心"><Settings :size="15" /></button></DialogTrigger><DialogPortal><DialogOverlay class="dialog-overlay" /><DialogContent class="demo-settings">
    <header class="demo-settings-heading"><DialogClose class="button"><ArrowLeft :size="14" />返回</DialogClose><span class="muted">/</span><DialogTitle>配置中心</DialogTitle><span v-if="dirty" class="demo-status warning">有未保存修改</span><span class="spacer" /><nav class="demo-segment" aria-label="配置分类"><button v-for="name in ['连接管理', '扩展插件', '系统设置', '关于']" :key="name" :class="{ active: tab === name }" @click="tab = name">{{ name }}</button></nav><DialogClose class="button">完成</DialogClose></header>
    <DialogDescription class="demo-settings-description">配置只在当前预览会话生效。重载后恢复示例，不迁移旧连接、不保存真实密钥。</DialogDescription>
    <div v-if="tab === '连接管理'" class="demo-settings-workspace"><aside class="demo-connection-list"><nav class="demo-tabs" aria-label="连接管理分类"><button :class="{ active: manager === '连接' }" @click="manager = '连接'">连接</button><button :class="{ active: manager === '凭据' }" @click="manager = '凭据'">凭据</button></nav><template v-if="manager === '连接'"><div class="demo-section-heading"><h2>存储连接 {{ demo.configConnections.length }}</h2><button class="button primary" @click="newConnection"><Plus :size="14" />新建</button></div><input v-model="search" aria-label="搜索连接配置" placeholder="搜索连接名、节点或分组" /><button v-for="connection in filtered" :key="connection.id" class="demo-connection-card" :class="{ active: editing.id === connection.id }" @click="requestSelect(connection)"><strong>{{ connection.name }}</strong><small>{{ connection.endpoint || connection.provider }}</small><small>{{ connection.group }} · {{ connection.provider }}</small></button><p v-if="!filtered.length" class="muted">没有匹配的连接。</p><p class="muted demo-bottom-note">Connection Share 创建与导入后置。对象分享不属于连接分享。</p></template><template v-else><h2>示例凭据引用 {{ credentials.length }}</h2><button v-for="item in credentials" :key="item.id" class="demo-connection-card" :class="{ active: selectedCredentialId === item.id }" @click="selectedCredentialId = item.id; rotationSelection = []"><strong>{{ item.label }}</strong><small>{{ item.lifetime === 'session' ? '仅会话' : '持久' }} · {{ demo.configConnections.filter(connection => connection.credential === item.id).length }} 个连接引用</small></button></template></aside>
      <div v-if="manager === '连接'" class="demo-connection-editor demo-form" @input="dirty = true" @change="dirty = true"><div class="demo-section-heading"><div><h1>{{ editing.name || '新建存储连接' }}</h1><p class="muted">入口、凭据引用、访问范围和默认位置分开配置</p></div><div class="demo-actions"><button class="button" @click="message = '模拟探测完成：示例节点可用。这不证明 IAM、读写权限或真实网络可达。'; failed = false">模拟测试连接</button><button class="button primary" @click="save">保存配置</button></div></div>
        <nav class="demo-tabs"><button v-for="name in ['基本信息', '挂载设置', '高级配置']" :key="name" :class="{ active: detailTab === name }" @click="detailTab = name">{{ name }}</button></nav>
        <template v-if="detailTab === '基本信息'">
          <p v-if="configLocked" class="demo-warning">配置已锁定。浏览与运行不受影响。<button class="button" @click="unlock">解除配置锁定</button></p>
          <fieldset class="connection-fields" :disabled="!!configLocked">
          <div class="demo-grid two"><label v-if="editing.provider === 'S3 兼容'">S3 寻址模式<select v-model="editing.pathStyle" aria-label="S3 寻址模式"><option :value="true">Path-style</option><option :value="false">Virtual-hosted style</option></select></label><label class="demo-check"><input v-model="editing.enabled" type="checkbox" aria-label="启用连接" />启用连接（停用将关闭相关视图）</label><label class="demo-check"><input v-model="editing.configLocked" type="checkbox" aria-label="锁定连接配置" />保存后锁定配置</label></div><div class="demo-grid two"><label>连接名称<input v-model="editing.name" aria-label="连接名称" maxlength="80" /></label><label>分组<select v-model="editing.group" aria-label="连接分组"><option>生产环境</option><option>开发环境</option></select></label><label>存储协议<select v-model="editing.provider" aria-label="存储协议" :disabled="!!selectedProfile" @change="changeProvider"><option>S3 兼容</option><option>SFTP</option><option>WebDAV</option><option>本机文件</option></select></label><label v-if="editing.provider === 'S3 兼容'">区域<input v-model="editing.region" aria-label="连接区域" /></label><label v-else>根路径 / 允许目录<input v-model="editing.rootPath" aria-label="协议根路径" /></label></div><label v-if="editing.provider !== '本机文件'">存储入口 / Endpoint<input v-model="editing.endpoint" aria-label="连接 Endpoint" placeholder="请勿在 URL 中填写账号或密码" /></label>
          <div v-if="editing.provider !== 'S3 兼容'" class="demo-warning">此协议仅用于配置模型展示，尚不支持此 Demo 的文件浏览或复制。不生成虚假的授权结果。</div>
          <div v-if="editing.provider === 'S3 兼容'" class="demo-grid two"><label>S3 供应商模板<select v-model="editing.s3Provider" aria-label="S3 供应商模板" @change="changeS3Provider"><option v-for="provider in s3Providers" :key="provider" :value="provider">{{ providerLabels[provider] || provider }} · {{ provider }}</option></select></label><p class="muted">模板仅建议空字段；不覆盖已填值。未经过真实供应商验证。</p></div>
          <div class="demo-grid two"><label>凭据引用<select v-model="editing.credential" aria-label="凭据引用"><option v-for="item in credentials" :key="item.id" :value="item.id">{{ item.label }} · {{ item.lifetime === 'session' ? '仅会话' : '持久' }}</option></select></label><label>执行位置<select v-model="editing.node" aria-label="连接执行位置"><option>本机桌面</option><option>shanghai-edge-01</option></select></label></div><button class="button" type="button" @click="manager = '凭据'; selectedCredentialId = editing.credential">管理凭据引用</button><p class="muted">不在表单接收真实 Access Key / Secret。执行节点与存储连接独立，本机路径不能解释为远程路径。</p>
          <div class="demo-grid two"><template v-if="editing.provider === 'S3 兼容'"><label>访问范围<select v-model="editing.scope" aria-label="访问范围"><option value="bucket">指定 Bucket</option><option value="prefix">指定前缀</option><option value="all">全部后端已授权 Bucket</option></select></label><label>Bucket / 默认容器<input v-model="editing.bucket" aria-label="配置 Bucket" /></label><label v-if="editing.scope === 'prefix'">允许前缀（原始键）<input v-model="editing.prefix" aria-label="允许前缀" /></label></template><label>默认打开路径<input v-model="editing.defaultPath" aria-label="默认打开路径" placeholder="根目录留空" /></label></div>
          <ConnectionProfileSummary v-if="selectedProfile" :profile="selectedProfile" />
          </fieldset>
        </template>
        <template v-else-if="detailTab === '挂载设置'"><article class="demo-card"><h2>挂载为本地磁盘</h2><p>沿用独立挂载入口。VFS 缓存不混入传输队列；真实驱动与权限检查留到 Electron 阶段。</p><button class="button" @click="demo.modal = 'mount'">设置挂载</button></article></template>
        <template v-else><DemoS3Advanced v-if="editing.provider === 'S3 兼容'" :values="editing.advanced || {}" :locked="configLocked" :validation-attempt="advancedValidationAttempt" @change="editing.advanced = $event; dirty = true" /><article class="demo-card"><h2>配置与能力边界</h2><p>访问范围是应用约束，不是 IAM 授权。高级字段仅是当前 Demo 会话草稿，保存不会将其传给现有 SDK、Electron 或 rclone。</p><p>保存 S3 配置会重置该连接已有视图，失效草稿预演；已经提交的运行保留原快照。</p><p>连接分享后置。仅会话凭据与持久凭据引用不混合；不从旧分享数据静默迁移凭据。</p><button class="button" :disabled="demo.configConnections.length < 2 || configLocked" @click="deleteConnection">删除连接配置</button></article></template>
        <p v-if="message" :class="failed ? 'demo-warning' : 'demo-info'" role="status">{{ message }}</p>
      </div>
      <div v-else class="demo-connection-editor demo-form"><h1>凭据管理 · 交互原型</h1><p class="demo-warning">这里只管理示例引用与修订，不输入真实 AK、Secret 或 Token；持久选项也只在当前预览会话有效。Electron 凭据仓库尚未接到此界面。</p>
        <div class="demo-grid two"><label>新凭据名称 / 改名<input v-model="credentialLabel" aria-label="示例凭据名称" maxlength="80" /></label><label>生命周期<select v-model="credentialLifetime" aria-label="示例凭据生命周期"><option value="session">仅会话</option><option value="persistent">持久引用（仅模拟）</option></select></label></div><div class="demo-actions"><button class="button primary" @click="createCredential">新建示例引用</button><button class="button" :disabled="!selectedCredential" @click="renameCredential">修改名称</button></div>
        <article v-if="selectedCredential" class="demo-card"><h2>{{ selectedCredential.label }}</h2><p>类型：静态 S3 凭据示意 · {{ selectedCredential.lifetime === 'session' ? '仅会话' : '持久引用（模拟）' }} · 已保存秘密不可回显（此 Demo 不保存秘密）</p><p>引用连接：{{ credentialUsers.length }} · 当前修订：{{ selectedCredential.revision }}</p><fieldset class="connection-fields"><legend>模拟轮换：选择需要更新引用的连接</legend><label v-for="connection in credentialUsers" :key="connection.id" class="demo-check"><input v-model="rotationSelection" type="checkbox" :value="connection.id" :aria-label="`轮换引用 ${connection.name}`" />{{ connection.name }}{{ connection.configLocked ? ' · 已锁定' : '' }}{{ connection.credentialRevision === selectedCredential.revision ? ' · 当前修订' : ' · 旧修订' }}</label></fieldset><div class="demo-actions"><button class="button" @click="rotateCredential">模拟轮换所选连接</button><button class="button" :disabled="credentialUsers.length > 0" @click="deleteCredential">删除未引用凭据</button></div><p class="muted">真实轮换需要秘密输入、固定运行引用核验和原子写入；此处只演示选择与影响范围。</p></article>
        <p v-if="message" :class="failed ? 'demo-warning' : 'demo-info'" role="status">{{ message }}</p>
      </div>
    </div>
    <div v-else class="demo-settings-content demo-form">
      <DemoEnvironmentSettings v-if="tab === '系统设置' || tab === '扩展插件'" :category="tab" />
      <template v-else><h1>关于 BucketView</h1><article class="demo-card"><h2>文件与任务工作台 · 前端 Demo</h2><p>Vue 3 · Reka UI · TanStack Virtual · Pinia</p><p>设计基线：Ardot 存储工作台 v2、文件浏览器 v0.2、导航与任务管理 v0.3、双存储独立导航 v0.4。</p><p>此阶段只完成可评审的界面和模拟交互，不等同于真实存储、rclone、挂载或远程节点集成。</p></article></template>
    </div>
  </DialogContent></DialogPortal></DialogRoot>
</template>

<style scoped>
.connection-fields { border: 0; padding: 0; margin: 0; min-width: 0; display: grid; gap: 14px; }
.connection-fields:disabled { opacity: .7; }
</style>
