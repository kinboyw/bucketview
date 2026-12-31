<script setup lang="ts">
import { computed, ref } from 'vue';
import { ArrowLeft, Plus, Search } from '@lucide/vue';
import { useDemo } from '../demo';
import { useLabWorkspace } from '../workspace';

const demo = useDemo();
const workspace = useLabWorkspace();
const search = ref('');
const resultFilter = ref('全部');
const title = computed(() => ({ files: '文件浏览', tasks: '任务管理器', nodes: '执行节点', mounts: '挂载管理', audit: '操作日志', automation: '自动化', states: '状态与异常演示', platform: '平台与诊断' })[demo.section]);
const events = computed(() => demo.audit.filter(event => (event.action + event.detail).includes(search.value) && (resultFilter.value === '全部' || event.result.includes(resultFilter.value))));

function exportAudit() {
  const blob = new Blob([JSON.stringify(events.value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = 'bucketview-demo-audit.json'; link.click(); URL.revokeObjectURL(url);
}

function createFailureDraft() {
  const create = () => { demo.newTask(false, true); demo.draft.name = '失败场景演示'; demo.simulation = 'failure'; };
  if (demo.hasDraft) demo.confirm('放弃当前任务草稿？', '创建失败场景会替换当前未保存草稿。', create); else create();
}
</script>

<template>
  <section class="demo-page" :aria-label="title + '页面'"><header class="demo-page-heading"><div><h1>{{ title }}</h1><p>示例工作区 · 不连接真实存储或执行器</p></div><button class="button" @click="demo.section = 'files'"><ArrowLeft :size="14" />返回文件浏览</button></header><div class="demo-page-body">
    <template v-if="demo.section === 'nodes'"><div class="demo-stats"><article><span>示例执行节点</span><strong>{{ demo.nodes.length }}</strong></article><article><span>当前模式</span><strong>裸 RC</strong></article><article><span>身份绑定</span><strong>按实例</strong></article></div><div class="demo-section-heading"><h2>已登记节点</h2><button class="button primary" @click="demo.modal = 'node'"><Plus :size="14" />登记节点</button></div><table class="demo-table"><thead><tr><th>节点 / 位置</th><th>状态</th><th>执行模式</th><th>实例身份</th><th>操作</th></tr></thead><tbody><tr v-for="node in demo.nodes" :key="node.id"><td><strong>{{ node.name }}</strong><small>{{ node.location }}</small></td><td><span class="demo-status" :class="{ warning: node.status !== '就绪' }">{{ node.status }}（示例）</span></td><td>{{ node.mode }}</td><td>{{ node.identity }}</td><td><button class="button" @click="demo.confirm('模拟探测与核对节点？', '仅展示匹配同一实例的模拟结果，不探测网络。就绪不等于可访问源和目标。', () => { node.status = '就绪'; node.identity = 'instance-demo-' + node.id; demo.log('节点探测与核对', node.name); })">{{ node.status === '就绪' ? '查看能力 / 核对' : '重新连接 / 核对' }}</button></td></tr></tbody></table><div class="demo-location-grid"><article class="demo-card"><h2>裸 RC · 当前边界</h2><p>使用 TLS / 隧道及实例指纹识别。运行历史可能过期；进程重启后需核对。</p><p>断开连接不代表任务已停止，禁止自动重发。远程 local 指服务器文件系统，不是“我的电脑”。</p></article><article class="demo-card"><h2>托管节点 · 后续阶段</h2><p>可靠请求号、持久运行日志、重启核对与单一调度所有者需要独立部署合同。</p><span class="demo-status warning">未交付 · 不作为当前 rcd 默认能力</span></article></div></template>
    <template v-else-if="demo.section === 'mounts'"><div class="demo-section-heading"><h2>本机挂载</h2><button class="button primary" @click="demo.modal = 'mount'"><Plus :size="14" />新建挂载</button></div><div class="demo-warning">仅演示挂载配置与状态。不加载驱动、不占用盘符、不访问本机目录。</div><table class="demo-table"><thead><tr><th>名称 / 连接</th><th>挂载点</th><th>VFS 缓存</th><th>状态</th><th>操作</th></tr></thead><tbody><tr v-for="mount in demo.mounts" :key="mount.id"><td>{{ mount.name }}<small>{{ demo.configConnections.find(item => item.id === mount.connectionId)?.name }}</small></td><td>{{ mount.path }}</td><td>{{ mount.cache }}</td><td>{{ mount.status }}</td><td><button class="button" @click="demo.confirm('卸载此挂载？', '真实卸载前须处理未完成写入。此处只更新模拟状态，不操作磁盘。', () => { mount.status = '已卸载（模拟）'; demo.log('卸载', mount.path); })" :disabled="mount.status.startsWith('已卸载')">模拟卸载</button></td></tr></tbody></table><article class="demo-card"><h2>挂载不是复制队列</h2><p>挂载拥有独立生命周期和 VFS 缓存策略。异常断开、待写回及卸载失败的真实判据在 Electron 阶段实现。</p></article></template>
    <template v-else-if="demo.section === 'audit'"><div class="demo-filter"><label class="demo-search"><Search :size="14" /><input v-model="search" aria-label="搜索操作日志" placeholder="搜索动作、任务或运行 ID" /></label><select v-model="resultFilter" aria-label="日志结果"><option>全部</option><option>模拟</option><option>未启动</option></select><span class="spacer" /><button class="button" @click="exportAudit">导出示例日志</button></div><table class="demo-table"><thead><tr><th>时间</th><th>动作</th><th>详情 / 关联标识</th><th>结果</th></tr></thead><tbody><tr v-for="event in events" :key="event.id"><td>{{ event.time }}</td><td>{{ event.action }}</td><td>{{ event.detail }}</td><td>{{ event.result }}</td></tr></tbody></table><p v-if="!events.length" class="empty-state">没有匹配的操作记录。</p><p class="muted">记录只覆盖此 Demo 的模拟操作；不含真实凭据，不是可用于合规审计的持久证据。</p></template>
    <template v-else-if="demo.section === 'automation'"><article class="demo-card"><span class="demo-status warning">后续阶段</span><h2>先完成一次性任务，再接入自动化</h2><p>当前只支持任务定义、预设、预演和独立运行的模拟交互。定时、事件触发与无人值守授权不在此阶段启用。</p><p>计划配置、所有者、时间区与失败策略需要单独评审。不会因保存任务或预设而启动后台计划。</p><button class="button primary" @click="demo.section = 'tasks'; demo.taskPage = 'list'">管理一次性任务</button></article></template>
    <template v-else-if="demo.section === 'states'"><div class="demo-card-grid"><article class="demo-card"><h2>读取失败与重试</h2><p>保留当前缓存与选择，重试不自动切换位置。</p><button class="button" :disabled="!workspace.source" @click="workspace.failNext = true; demo.section = 'files'; workspace.source && workspace.loadPage(workspace.source)">触发源读取失败</button></article><article class="demo-card"><h2>请求取消与竞争</h2><p>切换源 Tab 不允许旧请求覆盖新视图，目标保持独立。</p><button class="button" :disabled="!workspace.source" @click="workspace.delay = 1200; demo.section = 'files'; workspace.source && workspace.loadPage(workspace.source)">模拟慢读取</button></article><article class="demo-card"><h2>未知运行</h2><p>失联后需核对同一实例，不当作失败自动重发。</p><button class="button" @click="demo.showTransfers(demo.runs.find(run => run.status === 'unknown')?.id)">查看待核对运行</button></article><article class="demo-card"><h2>预演失败</h2><p>失败不生成执行批准，草稿仍可修改与再次预演。</p><button class="button" @click="createFailureDraft">创建失败场景草稿</button></article></div></template>
    <template v-else-if="demo.section === 'platform'"><div class="demo-location-grid"><article class="demo-card"><h2>浏览器预览</h2><dl class="demo-definition"><dt>数据来源</dt><dd>内存夹具 / 固定预演清单</dd><dt>真实传输</dt><dd>未连接 rclone</dd><dt>持久化</dt><dd>不恢复工作区或未保存草稿</dd><dt>调试端口</dt><dd>此页面不创建 CDP 监听</dd></dl></article><article class="demo-card"><h2>Electron · 下一阶段</h2><p>复用已验证的会话、目录树、缓存、选择与请求合同。通过统一命令边界接入凭据、rclone、挂载和运行恢复。</p><p>本机 CDP 使用显式开关、回环地址与端口发现；MCP 后续扩展，读与写分离，危险动作需批准。</p></article></div><article class="demo-card"><h2>产品原型优先级</h2><p>v0.4：每侧独立目录树与内容；顶部源 Tab 不切换目标。</p><p>v0.3：任务、预设、参数及预演。v0.2：文件浏览、配置中心及传输抽屉。v2：节点、挂载、审计与后续能力边界。</p></article></template>
  </div><footer class="demo-page-footer"><span class="muted">本阶段只验证界面和交互动线；真实平台能力在前端评审后接入。</span></footer></section>
</template>
