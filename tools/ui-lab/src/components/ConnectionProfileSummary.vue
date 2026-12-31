<script setup lang="ts">
import { computed } from 'vue';
import type { S3StorageConnection } from '../../../../src/common/storage-connection';

const props = defineProps<{ profile: S3StorageConnection }>();
const scopeLabel = computed(() => {
  const scope = props.profile.scopePolicy;
  if (scope.kind === 'allAuthorizedBuckets') return '所有获后端授权的桶';
  return scope.kind === 'bucket' ? scope.bucket + ' / 整个桶' : scope.bucket + ' / ' + scope.prefix;
});
const defaultLabel = computed(() => {
  const location = props.profile.defaultLocation;
  return location ? location.container + ' / ' + (location.rawPath || '根目录') : '桶列表';
});
</script>

<template>
  <section class="connection-model-summary" aria-label="连接模型（示例）">
    <header><h3>已保存配置快照</h3><span class="lab-badge">示例 · 只读</span></header>
    <dl>
      <dt>存储入口</dt><dd>{{ profile.displayName }} · S3</dd>
      <dt>配置来源</dt><dd>应用管理的连接</dd>
      <dt>端点</dt><dd>{{ profile.publicConfig.endpoint }}</dd>
      <dt>寻址模式</dt><dd>{{ profile.publicConfig.pathStyle ? 'Path-style' : 'Virtual-hosted style' }}</dd>
      <dt>启用状态</dt><dd>{{ profile.enabled ? '已启用' : '已停用' }}</dd>
      <dt>访问范围</dt><dd>{{ scopeLabel }}</dd>
      <dt>默认打开位置</dt><dd>{{ defaultLabel }}</dd>
      <dt>凭据生命周期</dt><dd>{{ profile.credentialRef.lifetime === 'session' ? '仅会话' : '持久引用' }} · 示例引用，无真实密钥</dd>
      <dt>配置锁定</dt><dd>{{ profile.configLocked ? '已锁定' : '未锁定' }} · 不代表后端读写权限</dd>
      <dt>执行节点绑定</dt><dd>未接线；不推定节点可达</dd>
    </dl>
    <p class="muted">本摘要只显示已保存快照。编辑上方表单后需保存。默认位置不随当前目录变化。范围校验不替代后端 IAM；此处不迁移真实凭据。</p>
  </section>
</template>
