<script setup lang="ts">
import { DialogRoot, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose } from 'reka-ui';
import { X } from '@lucide/vue';
import { GROUP_COLOR_OPTIONS, useWorkbenchApp } from '../workbench-app';

const app = useWorkbenchApp();

const SHARE_TTL_OPTIONS = [
  { label: '15 分钟', seconds: 900 },
  { label: '1 小时', seconds: 3600 },
  { label: '24 小时', seconds: 86400 },
  { label: '7 天', seconds: 604800 },
] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

function formatDateTime(value: number | string): string {
  if (!value) return '—';
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  if (Number.isNaN(parsed)) return String(value);
  return new Date(parsed).toLocaleString('zh-CN', { hour12: false });
}

async function copyModalValue(value: string, message: string): Promise<void> {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    app.showToast(message, 'success');
  } catch {
    app.showToast('无法写入剪贴板，请手动复制。', 'error', 3500);
  }
}

function selectShareTtl(seconds: number): void {
  if (app.shareModal.expiresInSeconds === seconds) return;
  app.shareModal.expiresInSeconds = seconds;
  void app.generateS3ShareUrl();
}

function selectShareDisposition(disposition: 'inline' | 'attachment'): void {
  if (app.shareModal.disposition === disposition) return;
  app.shareModal.disposition = disposition;
  void app.generateS3ShareUrl();
}

async function confirmAndRun() {
  const action = app.pendingConfirmation;
  app.confirmOpen = false;
  if (action) await action.run();
}
</script>

<template>
  <DialogRoot v-model:open="app.confirmOpen">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>{{ app.pendingConfirmation?.title || '操作确认' }}</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭确认对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">{{ app.pendingConfirmation?.detail }}</DialogDescription>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">取消</DialogClose>
          <button class="bv-button primary" @click="void confirmAndRun()">确认</button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.legacyModalOpen">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>从旧版配置导入连接</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭导入对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          选择要导入的旧版连接，访问密钥将通过系统安全加密存储保护。
        </DialogDescription>
        <div class="bv-dialog-body wb-form">
          <p v-if="!app.legacyCandidates.length" class="bv-empty-state">旧版配置中未发现可导入连接。</p>
          <div v-else class="wb-table-wrap">
            <table class="wb-table">
              <thead>
                <tr><th>导入</th><th>名称 / 端点</th><th>范围</th><th>校验状态</th></tr>
              </thead>
              <tbody>
                <tr v-for="item in app.legacyCandidates" :key="item.key">
                  <td>
                    <input v-model="item.selected" type="checkbox" :disabled="!!item.error" :aria-label="'导入 ' + item.displayName" />
                  </td>
                  <td><strong>{{ item.displayName }}</strong><small>{{ item.endpoint }}</small></td>
                  <td>{{ item.bucket || '全部已授权 Bucket' }}{{ item.pathPrefix ? ' / ' + item.pathPrefix : '' }}</td>
                  <td>
                    <span v-if="item.error" class="wb-status warning">{{ item.error }}</span>
                    <span v-else class="wb-status">{{ item.temporary ? '仅会话' : '可加密导入' }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="app.legacyImportError" class="wb-warning" role="alert">{{ app.legacyImportError }}</p>
        </div>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">取消</DialogClose>
          <button
            class="bv-button primary"
            :disabled="app.legacyImporting || !app.legacyCandidates.some(item => item.selected && !item.error)"
            @click="void app.importSelectedLegacy()"
          >
            {{ app.legacyImporting ? '正在导入…' : '加密导入选中项' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.createFolderModal.open">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>新建文件夹（S3）</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭新建文件夹对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          将在 {{ app.createFolderModal.bucket }} / {{ app.createFolderModal.parentPrefix || '根目录' }} 下创建目录标记对象。
        </DialogDescription>
        <form id="workbench-create-folder-form" class="bv-dialog-body wb-form" @submit.prevent="void app.submitCreateFolder()">
          <label>
            文件夹名称
            <input
              v-model="app.createFolderModal.folderName"
              aria-label="新文件夹名称"
              placeholder="例如 archive-2026"
              autocomplete="off"
              autofocus
            />
          </label>
          <p v-if="app.createFolderModal.error" class="wb-warning" role="alert">{{ app.createFolderModal.error }}</p>
        </form>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">取消</DialogClose>
          <button
            class="bv-button primary"
            type="submit"
            form="workbench-create-folder-form"
            :disabled="app.createFolderModal.submitting"
          >
            {{ app.createFolderModal.submitting ? '创建中…' : '创建文件夹' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.deleteModal.open">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>永久删除确认（S3）</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭删除确认对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          位置：{{ app.deleteModal.bucket }} / {{ app.deleteModal.parentPrefix || '根目录' }}
        </DialogDescription>
        <div class="bv-dialog-body wb-form">
          <p v-if="app.deleteModal.previewLoading" class="bv-muted">正在展开待删除对象清单…</p>
          <template v-else-if="app.deleteModal.result">
            <div class="wb-warning" role="alert">
              <p v-if="app.deleteModal.result.status === 'partial'">
                部分删除失败：成功 {{ app.deleteModal.result.deletedCount }} / {{ app.deleteModal.result.totalCount }} 项，失败 {{ app.deleteModal.result.failedCount }} 项。
              </p>
              <p v-else>
                删除未能完成（{{ app.deleteModal.result.status }}）：共 {{ app.deleteModal.result.totalCount }} 项，失败 {{ app.deleteModal.result.failedCount }} 项。
              </p>
            </div>
            <div v-if="app.deleteModal.result.failures.length" class="wb-table-wrap">
              <table class="wb-table">
                <thead>
                  <tr><th>对象键</th><th>失败原因</th></tr>
                </thead>
                <tbody>
                  <tr v-for="failure in app.deleteModal.result.failures" :key="failure.key">
                    <td>{{ failure.key }}</td>
                    <td>{{ failure.code }}</td>
                  </tr>
                </tbody>
              </table>
              <p v-if="app.deleteModal.result.truncatedFailures" class="bv-muted" style="margin-top: 8px;">
                失败明细已截断展示。
              </p>
            </div>
          </template>
          <template v-else-if="app.deleteModal.preview">
            <div class="wb-stats" style="margin-bottom: 12px;">
              <article><span>待删除对象数</span><strong>{{ app.deleteModal.preview.totalCount }}</strong></article>
              <article><span>总体积</span><strong>{{ formatBytes(app.deleteModal.preview.totalBytes) }}</strong></article>
            </div>
            <p v-if="app.deleteModal.preview.truncated" class="wb-warning">
              预演列表已截断（当前展示前 {{ app.deleteModal.preview.items.length }} 项，共 {{ app.deleteModal.preview.totalCount }} 项将受影响）。
            </p>
            <div class="wb-table-wrap" style="max-height: 220px; overflow: auto; margin-bottom: 12px;">
              <table class="wb-table">
                <thead>
                  <tr><th>对象键</th><th>大小</th></tr>
                </thead>
                <tbody>
                  <tr v-for="item in app.deleteModal.preview.items" :key="item.key">
                    <td>{{ item.key }}</td>
                    <td class="bv-numeric">{{ formatBytes(item.size) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <label class="wb-check">
              <input v-model="app.deleteModal.confirmed" type="checkbox" aria-label="确认永久删除以上 S3 对象" />
              我已核对以上对象键清单，确认从 S3 永久删除（不可撤销）。
            </label>
          </template>
          <p v-if="app.deleteModal.error" class="wb-warning" role="alert">{{ app.deleteModal.error }}</p>
        </div>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">{{ app.deleteModal.result ? '关闭' : '取消' }}</DialogClose>
          <button
            v-if="app.deleteModal.preview && !app.deleteModal.result"
            class="bv-button danger"
            :disabled="!app.deleteModal.confirmed || app.deleteModal.executeLoading"
            @click="void app.confirmS3Delete()"
          >
            {{ app.deleteModal.executeLoading ? '正在删除…' : '确认永久删除' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.groupModal.open">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>{{ app.groupModal.mode === 'rename' ? '编辑连接分组' : '新建连接分组' }}</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭分组对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          {{ app.groupModal.targetConnectionId
            ? '创建分组并自动将所选连接移入该分组，同时为其分配独立主题色。'
            : '设置分组名称与主题色，用于在左侧连接列表区分不同环境与用途。' }}
        </DialogDescription>
        <form id="workbench-group-form" class="bv-dialog-body wb-form" @submit.prevent="void app.submitGroupModal()">
          <label>
            分组名称
            <input
              v-model="app.groupModal.name"
              aria-label="分组名称"
              placeholder="例如 生产环境、归档备份"
              maxlength="60"
              autocomplete="off"
              autofocus
            />
          </label>
          <div style="margin-top: 10px;">
            <span class="bv-muted" style="font-size: 11px; display: block; margin-bottom: 8px;">分组主题色</span>
            <div class="bv-swatch-grid" role="radiogroup" aria-label="分组主题色">
              <button
                v-for="item in GROUP_COLOR_OPTIONS"
                :key="item.id"
                type="button"
                role="radio"
                class="bv-swatch-btn"
                :class="{ active: app.groupModal.colorId === item.id }"
                :aria-checked="app.groupModal.colorId === item.id"
                :aria-label="'分组颜色 ' + item.label"
                @click="app.groupModal.colorId = item.id"
              >
                <span class="bv-color-dot" :style="{ backgroundColor: item.hex }" />
                <span>{{ item.label }}</span>
              </button>
            </div>
          </div>
          <p v-if="app.groupModal.error" class="wb-warning" role="alert" style="margin-top: 10px;">{{ app.groupModal.error }}</p>
        </form>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">取消</DialogClose>
          <button
            class="bv-button primary"
            type="submit"
            form="workbench-group-form"
            :disabled="app.groupModal.submitting"
          >
            {{ app.groupModal.submitting ? '保存中…' : '保存分组' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.shareModal.open">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>{{ app.shareModal.keys.length > 1 ? `批量生成预签名分享链接（${app.shareModal.keys.length} 项）` : '生成预签名分享链接' }}</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭分享对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          {{ app.shareModal.connectionName }} · {{ app.shareModal.bucket }} / {{ app.shareModal.keys.length > 1 ? app.shareModal.entryName : app.shareModal.key }}
        </DialogDescription>
        <div class="bv-dialog-body wb-form">
          <div class="wb-field-group">
            <span class="bv-muted" style="font-size: 11px; display: block; margin-bottom: 6px;">链接有效期</span>
            <div class="wb-chip-row" role="radiogroup" aria-label="预签名链接有效期">
              <button
                v-for="opt in SHARE_TTL_OPTIONS"
                :key="opt.seconds"
                type="button"
                role="radio"
                class="bv-button"
                :class="{ primary: app.shareModal.expiresInSeconds === opt.seconds }"
                :aria-checked="app.shareModal.expiresInSeconds === opt.seconds"
                :disabled="app.shareModal.loading"
                @click="selectShareTtl(opt.seconds)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
          <div class="wb-field-group" style="margin-top: 12px;">
            <span class="bv-muted" style="font-size: 11px; display: block; margin-bottom: 6px;">链接打开方式</span>
            <div class="wb-chip-row" role="radiogroup" aria-label="链接打开方式">
              <button
                type="button"
                role="radio"
                class="bv-button"
                :class="{ primary: app.shareModal.disposition === 'inline' }"
                :aria-checked="app.shareModal.disposition === 'inline'"
                :disabled="app.shareModal.loading"
                @click="selectShareDisposition('inline')"
              >
                浏览器内联预览
              </button>
              <button
                type="button"
                role="radio"
                class="bv-button"
                :class="{ primary: app.shareModal.disposition === 'attachment' }"
                :aria-checked="app.shareModal.disposition === 'attachment'"
                :disabled="app.shareModal.loading"
                @click="selectShareDisposition('attachment')"
              >
                强制下载附件
              </button>
            </div>
          </div>
          <label style="margin-top: 12px;">
            {{ app.shareModal.keys.length > 1 ? `只读预签名 URL 清单（每行 1 条，共 ${app.shareModal.keys.length} 条）` : '只读预签名 URL' }}
            <textarea
              aria-label="预签名链接"
              :rows="app.shareModal.keys.length > 1 ? 5 : 3"
              readonly
              :value="app.shareModal.loading ? '正在生成预签名链接…' : app.shareModal.url"
            />
          </label>
          <p v-if="app.shareModal.expiresAt && !app.shareModal.error" class="bv-muted" style="margin-top: 6px;">
            有效截止时间：{{ formatDateTime(app.shareModal.expiresAt) }}
          </p>
          <p v-if="app.shareModal.error" class="wb-warning" role="alert" style="margin-top: 8px;">{{ app.shareModal.error }}</p>
        </div>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">关闭</DialogClose>
          <button
            type="button"
            class="bv-button"
            :disabled="app.shareModal.loading"
            @click="void app.generateS3ShareUrl()"
          >
            重新生成
          </button>
          <button
            type="button"
            class="bv-button primary"
            :disabled="!app.shareModal.url || app.shareModal.loading"
            @click="void copyModalValue(app.shareModal.url, app.shareModal.keys.length > 1 ? `已复制 ${app.shareModal.keys.length} 条预签名链接。` : '已复制预签名链接。')"
          >
            {{ app.shareModal.keys.length > 1 ? `复制全部链接（${app.shareModal.keys.length}）` : '复制链接' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.objectDetailModal.open">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>对象详情 / 元数据</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭对象详情对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          {{ app.objectDetailModal.connectionName }} · {{ app.objectDetailModal.bucket }}
        </DialogDescription>
        <div class="bv-dialog-body wb-form">
          <p v-if="app.objectDetailModal.loading" class="bv-muted">正在读取对象元数据…</p>
          <p v-else-if="app.objectDetailModal.error" class="wb-warning" role="alert">{{ app.objectDetailModal.error }}</p>
          <template v-else-if="app.objectDetailModal.detail">
            <div class="wb-table-wrap">
              <table class="wb-table">
                <tbody>
                  <tr><th>对象键</th><td style="word-break: break-all;">{{ app.objectDetailModal.detail.key }}</td></tr>
                  <tr><th>大小</th><td class="bv-numeric">{{ formatBytes(app.objectDetailModal.detail.size) }}（{{ app.objectDetailModal.detail.size }} B）</td></tr>
                  <tr v-if="!app.objectDetailModal.editable">
                    <th>Content-Type</th><td>{{ app.objectDetailModal.detail.contentType || '—' }}</td>
                  </tr>
                  <tr v-if="!app.objectDetailModal.editable">
                    <th>Cache-Control</th><td>{{ app.objectDetailModal.detail.cacheControl || '—' }}</td>
                  </tr>
                  <tr><th>ETag</th><td style="word-break: break-all;">{{ app.objectDetailModal.detail.eTag || '—' }}</td></tr>
                  <tr><th>最后修改</th><td class="bv-numeric">{{ formatDateTime(app.objectDetailModal.detail.lastModified) }}</td></tr>
                  <tr><th>存储类型</th><td>{{ app.objectDetailModal.detail.storageClass || 'STANDARD' }}</td></tr>
                </tbody>
              </table>
            </div>

            <template v-if="app.objectDetailModal.editable">
              <div class="wb-grid two" style="margin-top: 12px;">
                <label>
                  Content-Type
                  <input
                    v-model="app.objectDetailModal.editContentType"
                    aria-label="对象 Content-Type"
                    placeholder="例如 text/csv; charset=utf-8"
                  />
                </label>
                <label>
                  Cache-Control
                  <input
                    v-model="app.objectDetailModal.editCacheControl"
                    aria-label="对象 Cache-Control"
                    placeholder="例如 public, max-age=3600"
                  />
                </label>
              </div>
              <div style="margin-top: 12px;">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
                  <span class="bv-muted" style="font-size: 11px;">自定义元数据（x-amz-meta-*）</span>
                  <button type="button" class="bv-text-button" style="font-size: 11px;" @click="app.addObjectMetadataRow()">
                    + 添加属性
                  </button>
                </div>
                <p v-if="!app.objectDetailModal.editMetadataRows.length" class="bv-muted">暂无自定义属性，可点击右上角添加。</p>
                <div
                  v-for="(row, idx) in app.objectDetailModal.editMetadataRows"
                  :key="idx"
                  style="display: grid; grid-template-columns: 1fr 1.3fr auto; gap: 6px; margin-bottom: 6px; align-items: center;"
                >
                  <input v-model="row.key" :aria-label="`自定义元数据键 ${idx + 1}`" placeholder="属性名（如 author）" />
                  <input v-model="row.value" :aria-label="`自定义元数据值 ${idx + 1}`" placeholder="属性值" />
                  <button type="button" class="bv-icon-button" :aria-label="`删除元数据行 ${idx + 1}`" @click="app.removeObjectMetadataRow(idx)">
                    <X :size="13" />
                  </button>
                </div>
              </div>
              <p v-if="app.objectDetailModal.saveError" class="wb-warning" role="alert" style="margin-top: 8px;">
                {{ app.objectDetailModal.saveError }}
              </p>
            </template>
            <div v-else style="margin-top: 12px;">
              <span class="bv-muted" style="font-size: 11px; display: block; margin-bottom: 6px;">自定义元数据（x-amz-meta-* · 当前连接只读）</span>
              <p v-if="!Object.keys(app.objectDetailModal.detail.metadata).length" class="bv-muted">无自定义元数据</p>
              <div v-else class="wb-table-wrap" style="max-height: 160px; overflow: auto;">
                <table class="wb-table">
                  <thead><tr><th>键</th><th>值</th></tr></thead>
                  <tbody>
                    <tr v-for="(val, metaKey) in app.objectDetailModal.detail.metadata" :key="String(metaKey)">
                      <td>{{ metaKey }}</td>
                      <td style="word-break: break-all;">{{ val }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </template>
        </div>
        <div class="bv-dialog-footer">
          <button
            v-if="app.objectDetailModal.detail"
            type="button"
            class="bv-button"
            @click="void copyModalValue(app.objectDetailModal.detail.key, '已复制 ObjectKey。')"
          >
            复制 ObjectKey
          </button>
          <button
            v-if="app.objectDetailModal.detail && app.objectDetailModal.editable"
            type="button"
            class="bv-button primary"
            :disabled="app.objectDetailModal.saving"
            @click="void app.submitS3ObjectMetadata()"
          >
            {{ app.objectDetailModal.saving ? '正在保存…' : '保存对象属性' }}
          </button>
          <DialogClose class="bv-button" :class="{ primary: !app.objectDetailModal.editable }">关闭</DialogClose>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <DialogRoot v-model:open="app.renameModal.open">
    <DialogPortal>
      <DialogOverlay class="bv-dialog-overlay workbench-modal-overlay" />
      <DialogContent class="bv-dialog-content workbench-modal">
        <div class="bv-dialog-heading">
          <DialogTitle>重命名对象（S3）</DialogTitle>
          <DialogClose class="bv-icon-button" aria-label="关闭重命名对话框"><X :size="17" /></DialogClose>
        </div>
        <DialogDescription class="bv-muted">
          {{ app.renameModal.bucket }} / {{ app.renameModal.sourceKey }}
        </DialogDescription>
        <form id="workbench-rename-form" class="bv-dialog-body wb-form" @submit.prevent="void app.submitS3Rename()">
          <label>
            新文件名
            <input
              v-model="app.renameModal.newName"
              aria-label="新文件名"
              maxlength="256"
              autocomplete="off"
              autofocus
            />
          </label>
          <p v-if="app.renameModal.error" class="wb-warning" role="alert" style="margin-top: 8px;">{{ app.renameModal.error }}</p>
        </form>
        <div class="bv-dialog-footer">
          <DialogClose class="bv-button">取消</DialogClose>
          <button
            class="bv-button primary"
            type="submit"
            form="workbench-rename-form"
            :disabled="app.renameModal.submitting"
          >
            {{ app.renameModal.submitting ? '正在重命名…' : '确认重命名' }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
