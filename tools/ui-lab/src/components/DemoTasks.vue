<script setup lang="ts">
import { computed, ref } from 'vue';
import { ArrowLeft, ArrowRight, Folder, ListTodo, Plus, Search } from '@lucide/vue';
import { useDemo } from '../demo';
import type { DemoTask } from '../demo';

const demo = useDemo();
const search = ref('');
const advanced = ref(false);
const filteredTasks = computed(() => demo.tasks.filter(task => (task.name + demo.locationText(task.source) + demo.locationText(task.target)).toLowerCase().includes(search.value.toLowerCase())));
const filteredPresets = computed(() => demo.presets.filter(preset => preset.name.toLowerCase().includes(search.value.toLowerCase())));
const title = computed(() => ({ list: '任务管理器', presets: '预设模板库', edit: demo.draft.id ? '编辑传输任务' : '新建传输任务', review: '任务预演与确认' })[demo.taskPage]);
const policy = (task: DemoTask) => ({ different: '大小或时间不同时覆盖', skip: '跳过同名文件', always: '总是覆盖' })[task.options.overwrite as 'different'];

function changeLocation(side: 'source' | 'target', connectionChanged = false) {
  if (connectionChanged) {
    const connection = demo.configConnections.find(item => item.id === demo.draft[side].connectionId);
    demo.draft[side].bucket = connection?.bucket || '';
    demo.draft[side].path = connection?.defaultPath || '';
  }
  demo.scopeConfirmed = false;
  demo.draft.entries = [];
  demo.draft.scope = 'directory';
}

function removeTask(task: DemoTask) {
  demo.confirm('删除任务配置？', '仅移除配置，不删除文件，也不影响已经提交的运行快照。', () => {
    demo.tasks = demo.tasks.filter(item => item.id !== task.id); demo.log('删除任务配置', task.name);
  });
}
</script>

<template>
  <section class="demo-page" aria-label="任务管理器页面">
    <header class="demo-page-heading">
      <div><h1>{{ title }}</h1><p>{{ demo.taskPage === 'edit' ? '选择位置 → 配置参数 → 保存任务或存为预设 → 预演运行' : '管理可复用的任务配置；每次运行独立预演、确认和记录。' }}</p></div>
      <button v-if="demo.taskPage === 'list' || demo.taskPage === 'presets'" class="button primary" @click="demo.newTask()"><Plus :size="15" />新建任务</button>
      <button v-else class="button" @click="demo.taskPage = 'list'"><ArrowLeft :size="14" />返回任务列表</button>
    </header>
    <div v-if="demo.taskPage === 'list' || demo.taskPage === 'presets'" class="demo-page-body">
      <div v-if="demo.hasDraft" class="demo-info">有一个未完成的任务草稿。<button class="text-button" @click="demo.taskPage = 'edit'">继续编辑草稿</button></div>
      <nav class="demo-tabs" aria-label="任务视图"><button :class="{ active: demo.taskPage === 'list' }" @click="demo.taskPage = 'list'; search = ''"><ListTodo :size="14" />任务列表</button><button :class="{ active: demo.taskPage === 'presets' }" @click="demo.taskPage = 'presets'; search = ''"><Folder :size="14" />预设模板</button></nav>
      <div class="demo-filter"><label class="demo-search"><Search :size="14" /><input v-model="search" aria-label="搜索任务或预设" placeholder="搜索任务名称、源或目标" /></label><span class="muted">{{ demo.taskPage === 'list' ? demo.tasks.length + ' 个任务 · 保存配置不会启动传输' : '预设不包含凭据、已选文件或执行批准' }}</span></div>
      <div v-if="demo.taskPage === 'list'" class="demo-table-wrap"><table class="demo-table"><thead><tr><th>任务名称</th><th>源 / 目标</th><th>传输参数</th><th>操作</th></tr></thead><tbody>
        <tr v-for="task in filteredTasks" :key="task.id"><td><strong>{{ task.name }}</strong><small>{{ task.operation === 'copy' ? '复制 · 不删除目标' : '同步 · 可能删除目标' }} · {{ task.node }}</small></td><td><span>{{ demo.locationText(task.source) }}</span><small>→ {{ demo.locationText(task.target) }}</small></td><td>并发 {{ task.options.transfers }} · {{ task.options.bandwidth ? task.options.bandwidth + ' MiB/s' : '不限速' }}<small>{{ policy(task) }}</small></td><td><div class="demo-actions"><button class="button" :aria-label="'编辑 ' + task.name" @click="demo.editTask(task)">编辑</button><button class="button soft" :aria-label="'预演 ' + task.name" @click="demo.editTask(task, true)">预演运行</button><button class="text-button" :aria-label="'历史 ' + task.name" @click="demo.showTransfers(undefined, task.id)">运行历史</button><button class="text-button" :aria-label="'删除任务 ' + task.name" @click="removeTask(task)">删除</button></div></td></tr>
      </tbody></table><p v-if="!filteredTasks.length" class="empty-state">没有匹配任务。可创建任务或调整搜索。</p></div>
      <div v-else class="demo-card-grid"><article v-for="preset in filteredPresets" :key="preset.id" class="demo-card"><Folder :size="22" class="muted" /><h2>{{ preset.name }}</h2><p class="muted">并发 {{ preset.task.options.transfers }} · {{ preset.task.options.bandwidth ? preset.task.options.bandwidth + ' MiB/s' : '不限速' }}</p><p>{{ preset.includeLocations ? '包含位置 · 使用时须重新确认范围' : '仅参数 · 使用时需选择源和目标' }}</p><div class="demo-actions"><button class="button primary" @click="demo.usePreset(preset)">使用预设</button><button class="button" @click="demo.presets.push({ ...JSON.parse(JSON.stringify(preset)), id: 'preset-copy-' + Date.now(), name: preset.name + ' · 副本' })">复制</button><button class="text-button" @click="demo.confirm('删除预设？', '已经从此预设创建的任务不受影响。', () => demo.presets = demo.presets.filter(item => item.id !== preset.id))">删除</button></div></article><p v-if="!filteredPresets.length" class="empty-state">暂无匹配预设。在任务编辑页中存为预设。</p></div>
    </div>
    <form v-else-if="demo.taskPage === 'edit'" id="task-editor" class="demo-page-body demo-form" @submit.prevent="demo.preflight()">
      <div class="demo-grid three"><label>任务名称<input v-model="demo.draft.name" aria-label="任务名称" maxlength="80" placeholder="例如：媒体资源备份" /></label><label>操作类型<select v-model="demo.draft.operation" aria-label="操作类型"><option value="copy">复制 · 不删除目标文件</option><option value="sync">同步 · 可能删除目标文件</option></select></label><label>执行节点<select v-model="demo.draft.node" aria-label="执行节点"><option>本机桌面</option><option>shanghai-edge-01</option></select></label></div>
      <div class="demo-location-grid">
        <fieldset v-for="side in (['source', 'target'] as const)" :key="side" class="demo-card"><legend>{{ side === 'source' ? 'A　源位置' : 'B　目标位置' }}</legend>
          <label>{{ side === 'source' ? '源' : '目标' }}存储<select v-model="demo.draft[side].connectionId" :aria-label="side === 'source' ? '源存储' : '目标存储'" @change="changeLocation(side, true)"><option value="">请选择连接</option><option v-for="connection in demo.configConnections" :key="connection.id" :value="connection.id">{{ connection.name }}</option></select></label>
          <label>{{ side === 'source' ? '源' : '目标' }}容器 / Bucket<input v-model="demo.draft[side].bucket" :aria-label="side === 'source' ? '源 Bucket' : '目标 Bucket'" @input="changeLocation(side)" /></label>
          <label>{{ side === 'source' ? '源' : '目标' }}原始路径 / 前缀<input v-model="demo.draft[side].path" :aria-label="side === 'source' ? '源路径' : '目标路径'" placeholder="留空表示根目录；保留原始对象键" @input="changeLocation(side)" /></label>
        </fieldset>
      </div>
      <div class="demo-scope"><Folder :size="15" /><span>复制范围：{{ demo.draft.scope === 'explicit' ? '已选 ' + demo.draft.entries.length + ' 项（独立快照）' : '所选目录及其子目录' }}</span><label class="demo-check"><input v-model="demo.scopeConfirmed" type="checkbox" aria-label="确认复制范围" />我已核对当前源、目标和范围</label></div>
      <details v-if="demo.draft.entries.length" class="demo-card"><summary>查看已选项目快照（不跟随源 Tab）</summary><pre>{{ demo.draft.entries.join('\n') }}</pre></details>
      <div class="demo-section-heading"><h2>传输参数</h2><button type="button" class="text-button" @click="advanced = !advanced">{{ advanced ? '收起过滤规则' : '展开过滤规则' }}</button></div>
      <div class="demo-grid three"><label>并发传输数<input v-model.number="demo.draft.options.transfers" type="number" min="1" max="64" aria-label="并发传输数" /></label><label>并发检查数<input v-model.number="demo.draft.options.checkers" type="number" min="1" max="128" aria-label="并发检查数" /></label><label>带宽上限 · MiB/s（0 不限速）<input v-model.number="demo.draft.options.bandwidth" type="number" min="0" step="any" aria-label="带宽上限" /></label><label>失败重试次数<input v-model.number="demo.draft.options.retries" type="number" min="0" max="20" aria-label="失败重试次数" /></label><label>同名文件策略<select v-model="demo.draft.options.overwrite" aria-label="同名文件策略"><option value="different">大小或时间不同则覆盖</option><option value="skip">跳过同名文件</option><option value="always">总是覆盖</option></select></label><label>传后校验<select v-model="demo.draft.options.verify" aria-label="传后校验"><option value="metadata">基本元信息核对</option><option value="checksum">可用校验和核对</option></select></label></div>
      <div v-if="advanced" class="demo-grid two"><label>包含规则（分号分隔）<input v-model="demo.draft.options.include" aria-label="包含规则" placeholder="例如 *.png;*.jpg" /></label><label>排除规则（分号分隔）<input v-model="demo.draft.options.exclude" aria-label="排除规则" /></label></div>
      <p class="muted">不接受任意命令行参数。校验和可用性由协议能力决定，示例结果不代表真实校验。</p>
      <div v-if="demo.draft.operation === 'sync'" class="demo-warning">同步可能删除目标中源端不存在的文件。预演后需要再次明确批准删除；不会默认为复制。</div>
      <div v-if="demo.errors.length" class="demo-warning" role="alert"><p v-for="error in demo.errors" :key="error">{{ error }}</p></div>
    </form>
    <div v-else class="demo-page-body">
      <div v-if="!demo.review" class="demo-warning" role="alert">配置已变化，旧预演已经失效。<button class="text-button" @click="demo.taskPage = 'edit'">返回编辑并重新预演</button></div>
      <template v-else>
        <div class="demo-warning">模拟预演 · 以下是固定示例清单，不是实际枚举结果，不证明权限或节点可达。</div>
        <div class="demo-location-grid"><article class="demo-card"><h2>源位置</h2><p>{{ demo.locationText(demo.review.source) }}</p><p class="muted">{{ demo.review.scope === 'explicit' ? demo.review.entries.length + ' 个显式项目' : '目录及子目录' }} · {{ demo.review.node }}</p></article><article class="demo-card"><h2>目标位置</h2><p>{{ demo.locationText(demo.review.target) }}</p><p class="muted">{{ policy(demo.review) }} · 并发 {{ demo.review.options.transfers }}</p></article></div>
        <div class="demo-stats"><article><span>示例待复制</span><strong>3</strong></article><article><span>示例传输量</span><strong>86.3 MB</strong></article><article><span>覆盖 / 删除</span><strong>1 / {{ demo.review.operation === 'sync' ? '1' : '0' }}</strong></article></div>
        <table class="demo-table"><thead><tr><th>示例文件</th><th>动作</th><th>原因</th></tr></thead><tbody><tr><td>autumn-cover.png</td><td>复制</td><td>目标不存在</td></tr><tr><td>brand-assets.zip</td><td>覆盖</td><td>大小或时间不同</td></tr><tr><td>catalog-2026.pdf</td><td>复制</td><td>目标不存在</td></tr><tr v-if="demo.review.operation === 'sync'"><td>old-catalog.pdf</td><td>删除目标</td><td>源中不存在（示例）</td></tr></tbody></table>
        <label class="demo-check demo-consent"><input v-model="demo.reviewConfirmed" type="checkbox" aria-label="确认预演范围和风险" />我已确认此范围、参数{{ demo.review.operation === 'sync' ? '及删除目标的风险' : '及覆盖风险' }}，仅启动模拟运行。</label>
      </template>
    </div>
    <footer class="demo-page-footer"><span class="muted">{{ demo.taskPage === 'edit' ? '保存仅保留本次会话配置，不会启动复制。' : '任务定义、预设与运行记录分开管理。重载页面重置全部示例。' }}</span><span class="spacer" />
      <template v-if="demo.taskPage === 'edit'"><label class="demo-inline-label">预演场景<select v-model="demo.simulation" aria-label="预演场景"><option value="success">正常</option><option value="failure">模拟失败</option></select></label><button class="button" @click="demo.modal = 'preset'">存为预设</button><button class="button" @click="demo.saveTask()">保存任务</button><button class="button primary" type="submit" form="task-editor"><ArrowRight :size="14" />预演任务</button></template>
      <template v-if="demo.taskPage === 'review'"><button class="button" @click="demo.taskPage = 'edit'">返回编辑</button><button class="button primary" :disabled="!demo.review || !demo.reviewConfirmed" @click="demo.submitReview()">确认并模拟运行</button></template>
    </footer>
  </section>
</template>
