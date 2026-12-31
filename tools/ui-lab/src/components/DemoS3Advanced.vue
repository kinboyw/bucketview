<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { catalogGroups, s3Catalog } from '../s3-catalog';
import { editableS3Field, s3BasicFields, s3DefaultText, s3FieldHint, s3FieldLabels, validateS3Advanced } from '../s3-form';
import type { S3FormValue } from '../s3-form';

const props = defineProps<{ values: Record<string, S3FormValue>; locked: boolean; validationAttempt: number }>();
const emit = defineEmits<{ change: [values: Record<string, S3FormValue>] }>();
const root = ref<HTMLElement>();
const query = ref('');
const openGroups = ref<string[]>([]);
const errors = computed(() => props.validationAttempt ? validateS3Advanced(props.values) : {});
const groups = computed(() => Object.entries(catalogGroups).map(([id, title]) => ({
  id, title, fields: s3Catalog.filter(field => field.group === id && (!query.value ||
    (field.name + s3FieldLabels[field.name] + title).toLowerCase().includes(query.value.trim().toLowerCase()))),
})).filter(group => group.fields.length));
const errorCount = (id: string) => s3Catalog.filter(field => field.group === id && errors.value[field.name]).length;
const expanded = (id: string) => !!query.value || openGroups.value.includes(id) || errorCount(id) > 0;
const toggle = (id: string) => { openGroups.value = expanded(id) ? openGroups.value.filter(value => value !== id) : [...openGroups.value, id]; };
const count = (id: string) => s3Catalog.filter(field => field.group === id && Object.hasOwn(props.values, field.name)).length;
function update(name: string, input: S3FormValue) { emit('change', { ...props.values, [name]: input }); }
function reset(name: string) { const values = { ...props.values }; delete values[name]; emit('change', values); }
watch(() => props.validationAttempt, async () => {
  if (!Object.keys(errors.value).length) return;
  query.value = '';
  await nextTick();
  const input = root.value?.querySelector<HTMLElement>('[aria-invalid="true"]');
  input?.closest('.s3-advanced-field')?.scrollIntoView({ block: 'center' });
  input?.focus({ preventScroll: true });
}, { immediate: true });
function status(field: typeof s3Catalog[number]) {
  if (s3BasicFields.has(field.name)) return '请在基本信息编辑 · 不创建重复配置';
  if (field.storage === 'vault') return '秘密字段 · 仅凭据服务接收';
  if (field.storage === 'node') return '执行节点配置 · 待接线';
  if (field.route === 'R') return '浏览适配未验证 · 暂不可编辑';
  if (field.route === 'A') return '认证适配未验证 · 暂不可编辑';
  if (field.route === 'D') return '诊断受限 · 暂不可编辑';
  return field.route === 'T' ? '仅影响 rclone 执行 · Demo 未应用' : 'Demo 配置 · 未接真实适配器';
}
</script>

<template>
  <section ref="root" class="s3-advanced" aria-label="S3 高级配置目录">
    <div class="demo-card"><h2>S3 高级连接配置 · rclone v1.74.1</h2><p>78 项分组目录。可编辑项只保存在当前 Demo 会话，不进入现有 SDK 或 rclone。秘密不在这里输入；尚未支持的字段不可编辑。</p></div>
    <label>搜索高级字段<input v-model="query" aria-label="搜索 S3 高级字段" placeholder="例如 list_chunk、checksum、加密" /></label>
    <div v-for="group in groups" :key="group.id" class="s3-advanced-group">
      <button type="button" class="s3-advanced-toggle" :aria-expanded="expanded(group.id)" @click="toggle(group.id)">{{ group.title }} <span class="muted">{{ group.fields.length }} 项 · 已修改 {{ count(group.id) }}</span><span v-if="errorCount(group.id)" class="demo-status warning">{{ errorCount(group.id) }} 项错误</span><span class="spacer" />{{ expanded(group.id) ? '收起' : '展开' }}</button>
      <div v-if="expanded(group.id)" class="s3-advanced-fields">
        <div v-for="field in group.fields" :key="field.name" class="s3-advanced-field">
          <div><strong>{{ s3FieldLabels[field.name] }}</strong><small>{{ field.name }} · {{ field.type }}</small><small>默认：{{ s3DefaultText(field) }} · {{ Object.hasOwn(values, field.name) ? '用户显式设置' : '未覆盖引擎默认' }}</small><small>{{ status(field) }}</small><small v-if="s3FieldHint(field)">{{ s3FieldHint(field) }}</small></div>
          <template v-if="editableS3Field(field)">
            <select v-if="field.type === 'bool' || field.type === 'Tristate'" :aria-label="field.name" :aria-invalid="!!errors[field.name]" :aria-describedby="errors[field.name] ? `s3-error-${field.name}` : undefined" :disabled="locked" :value="Object.hasOwn(values, field.name) ? String(values[field.name]) : 'default'" @change="update(field.name, ($event.target as HTMLSelectElement).value === 'auto' ? 'auto' : ($event.target as HTMLSelectElement).value === 'true')">
              <option value="default" disabled>使用默认值</option><option v-if="field.type === 'Tristate'" value="auto">自动</option><option value="true">开启</option><option value="false">关闭</option>
            </select>
            <input v-else :aria-label="field.name" :aria-invalid="!!errors[field.name]" :aria-describedby="errors[field.name] ? `s3-error-${field.name}` : undefined" :disabled="locked" :value="Object.hasOwn(values, field.name) ? values[field.name] : ''" :placeholder="s3DefaultText(field)" @input="update(field.name, ($event.target as HTMLInputElement).value)" />
            <button v-if="Object.hasOwn(values, field.name)" type="button" class="button" :disabled="locked" :aria-label="`恢复 ${field.name} 默认值`" @click="reset(field.name)">恢复默认</button>
          </template>
          <span v-else class="muted">不可编辑</span>
          <p v-if="errors[field.name]" :id="`s3-error-${field.name}`" class="s3-field-error" role="alert">{{ errors[field.name] }}</p>
        </div>
      </div>
    </div>
    <p v-if="!groups.length" class="muted">没有匹配的 S3 字段。</p>
  </section>
</template>

<style scoped>
.s3-advanced { display: grid; gap: 12px; }
.s3-advanced .demo-card { margin-bottom: 2px; }
.s3-advanced-group { border: 1px solid var(--bv-border); border-radius: 5px; }
.s3-advanced-toggle { display: flex; align-items: center; gap: 10px; width: 100%; padding: 12px 14px; border: 0; background: var(--bv-surface-subtle); color: var(--bv-text); text-align: left; cursor: pointer; }
.s3-advanced-fields { display: grid; padding: 6px 14px; }
.s3-advanced-field { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(160px, 260px) auto; gap: 12px; align-items: center; padding: 10px 0; border-top: 1px solid var(--bv-border); }
.s3-advanced-field > div { display: grid; gap: 3px; }
.s3-advanced-field strong { font-size: 12px; font-weight: 500; }
.s3-advanced-field small { color: var(--bv-muted); overflow-wrap: anywhere; }
.s3-advanced-field .button { width: auto; }
.s3-field-error { grid-column: 1 / -1; color: var(--bv-danger); margin: 0; }
.s3-advanced-field [aria-invalid="true"] { border-color: var(--bv-danger); }
@media (max-width: 1050px) { .s3-advanced-field { grid-template-columns: 1fr; } }
</style>
