<script setup lang="ts">
import { ref } from 'vue';
import { useDemo } from '../demo';
import { useLabWorkspace } from '../workspace';

defineProps<{ category: string }>();
const demo = useDemo();
const workspace = useLabWorkspace();
const message = ref('');
const showLogs = ref(false);

function checkPlugin(plugin: typeof demo.plugins[number]) {
  plugin.checkedPath = plugin.path;
  plugin.status = !plugin.path ? '未配置' : /^(?:[A-Za-z]:[\\/]|\/)[^\r\n]+$/.test(plugin.path) ? '示例可用 · 未检测本机' : '路径无效 · 请填写绝对路径';
}
</script>

<template>
  <template v-if="category === '系统设置'">
    <h1>系统设置</h1><p class="muted">设置仅保留在本次会话；工作区与未保存草稿不跨重启恢复。Electron 接线后，偏好单独持久化。</p>
    <article class="demo-card"><h2>下载与窗口</h2><div class="demo-grid two">
      <label>默认下载目录<input v-model="demo.preferences.downloadDirectory" aria-label="默认下载目录" placeholder="本机绝对路径 · 示例" /></label>
      <label>关闭主窗口<select v-model="demo.preferences.closeBehavior" aria-label="关闭主窗口"><option value="hide">隐藏到托盘</option><option value="exit">退出应用</option></select></label>
    </div><label class="demo-check"><input v-model="demo.preferences.confirmExit" type="checkbox" aria-label="退出前确认" />退出前确认</label><p class="muted">当前不选择真实目录、不操作托盘、不退出浏览器。未完成传输与挂载的退出保护不可由此开关绕过。</p></article>
    <article class="demo-card"><h2>外观与列表</h2><div class="demo-grid two"><label>列表渲染窗口<select v-model="workspace.renderer" aria-label="列表渲染窗口"><option value="existing">现有受控窗口</option><option value="tanstack">TanStack Virtual</option></select></label><label>外观<select v-model="workspace.theme" aria-label="外观"><option value="light">浅色</option><option value="dark">深色</option></select></label></div><p class="muted">两个渲染窗口复用同一缓存与选择模型。每页 200，缓存上限 1000，不在 DOM 渲染全部数据。</p></article>
    <article class="demo-card"><h2>日志与读取诊断</h2><div class="demo-grid two"><label>日志级别<select v-model="demo.preferences.logLevel" aria-label="日志级别"><option value="info">信息</option><option value="debug">调试（模拟）</option></select></label><label>模拟读取延迟<select v-model.number="workspace.delay" aria-label="模拟读取延迟"><option :value="80">80ms</option><option :value="1200">1200ms（竞争与取消测试）</option></select></label></div>
      <label class="demo-check"><input v-model="workspace.failNext" type="checkbox" aria-label="下次读取模拟失败" />下次读取模拟失败</label>
      <p>日志目录：<code>C:\Demo\BucketView\logs</code>（示例，不是实际检测路径）</p><div class="demo-actions"><button class="button" @click="showLogs = !showLogs">{{ showLogs ? '收起日志' : '查看日志' }}</button><button class="button" @click="message = '浏览器 Demo 不打开本机目录。Electron 将通过受限主进程命令打开日志目录。'">打开日志目录（模拟）</button></div>
      <pre v-if="showLogs" class="demo-log" aria-label="示例日志">[模拟] UI Demo started. No storage backend connected.
{{ demo.audit.slice(0, 8).map(event => `[模拟] ${event.time} ${event.action} · ${event.result}`).join('\n') }}</pre>
    </article>
    <article class="demo-card"><h2>开发诊断 · CDP / MCP</h2><p>当前浏览器 Demo 不开启 CDP 端口。Electron 的本机 CDP 发现与安全合同沿用已有设计；MCP 接入后置。</p><p>调试接口不得默认暴露公网，禁止通过此 UI 接收远程调试令牌。</p><button class="button" @click="demo.section = 'platform'; message = '请关闭配置中心查看平台与诊断页面。'">查看平台与诊断边界</button></article>
  </template>
  <template v-else>
    <h1>扩展插件</h1><p class="muted">下面的路径和状态均为会话模拟。不安装、不启动程序，不检测驱动或读取本机文件。</p>
    <article v-for="plugin in demo.plugins" :key="plugin.name" class="demo-card"><div class="demo-section-heading"><h2>{{ plugin.name }}</h2><span class="demo-status">{{ plugin.path !== plugin.checkedPath ? '待检测 · 路径已变化' : plugin.status }}</span></div>
      <p>{{ plugin.name === 'rclone' ? '传输与挂载执行器。接线后核对版本与能力，不与旧 SDK 队列重复消费任务。' : plugin.name === 'WinFsp' ? 'Windows 挂载驱动。其他平台显示不适用，不强制安装。' : '音视频外部播放器。不可用时保留内置预览与可恢复提示。' }}</p>
      <label>{{ plugin.name }} 路径<input v-model="plugin.path" :aria-label="plugin.name + ' 路径'" placeholder="绝对路径 · 不含命令参数" /></label><button class="button" @click="checkPlugin(plugin)">模拟检测 {{ plugin.name }}</button>
    </article>
    <article class="demo-card"><h2>MCP Server</h2><p>后续基于统一命令边界扩展，读与写分离。危险命令仍须用户批准，不把 CDP 当作业务授权。</p></article>
  </template>
  <p v-if="message" class="demo-info" role="status">{{ message }}</p>
</template>
