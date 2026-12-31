<template>
  <div class="app-shell">
    <div class="app-custom-titlebar" :class="{ 'is-macos': isMacOs }">
      <img src="/logo-mark.svg" alt="logo" class="titlebar-logo" />
      <span class="titlebar-title">BucketView</span>
      <button class="titlebar-version" title="关于 BucketView" @click="aboutOpen = true">v{{ appVersion }}</button>
      <button v-if="isLegacyRoute" class="titlebar-switch-btn" @click="backToWorkbench">返回新版工作台</button>
    </div>
    <div class="app-main-content-wrapper" :class="{ 'dark-theme': isDarkTheme }">
      <router-view />
    </div>

    <Teleport to="body">
      <div v-if="aboutOpen" class="app-native-modal-backdrop" @click.self="aboutOpen = false">
        <div class="app-native-modal" role="dialog" aria-modal="true" aria-label="关于 BucketView" style="width: 480px;">
          <div class="app-native-modal-head">
            <h3>关于 BucketView</h3>
            <button type="button" class="app-native-close" aria-label="关闭关于弹窗" @click="aboutOpen = false">×</button>
          </div>
          <div class="about-content">
            <div class="about-product">
              <img src="/favicon.svg" alt="BucketView" class="about-logo" />
              <div>
                <div class="about-product-name">BucketView</div>
                <div class="about-version">版本 {{ appVersion }}</div>
              </div>
            </div>

            <div class="about-description">
              BucketView 是一个面向对象存储的跨平台桌面管理工具。
            </div>
            <div class="about-copyright">
              Copyright © {{ copyrightYear }} BucketView Contributors<br />
              本项目基于 MIT License 开源发布。
            </div>
            <a class="about-link" href="https://github.com/kinboyw/bucketview" target="_blank">访问 GitHub 项目主页</a>

            <div class="about-update-card">
              <div class="about-update-head">
                <span class="about-update-title">软件更新</span>
                <span class="app-status-tag" :class="`is-${updateStatusColor}`">{{ updateStatusLabel }}</span>
              </div>
              <div class="about-update-message">{{ updaterState.message }}</div>
              <div v-if="updaterState.status === 'downloading'" class="app-progress-wrap">
                <div class="app-progress-track">
                  <div class="app-progress-fill" :style="{ width: `${Math.round(updaterState.progress)}%` }" />
                </div>
                <span class="app-progress-text">{{ Math.round(updaterState.progress) }}%</span>
              </div>
              <div class="about-update-actions">
                <button
                  type="button"
                  class="about-action-btn about-action-btn-primary"
                  :class="{ 'is-loading': updaterState.status === 'checking' }"
                  :disabled="updaterState.status === 'checking' || updaterState.status === 'downloading' || updaterState.status === 'downloaded' || updaterState.status === 'installing'"
                  @click="handleCheckUpdate"
                >
                  <span v-if="updaterState.status === 'checking'" class="about-action-spinner"></span>
                  <span>{{ updaterState.status === 'checking' ? '检查中...' : '检查更新' }}</span>
                </button>
                <button
                  v-if="updaterState.status === 'downloaded' || updaterState.status === 'installing'"
                  type="button"
                  class="about-action-btn about-action-btn-primary"
                  :class="{ 'is-loading': updaterState.status === 'installing' }"
                  :disabled="updaterState.status === 'installing'"
                  @click="handleInstallUpdate"
                >
                  <span v-if="updaterState.status === 'installing'" class="about-action-spinner"></span>
                  <span>{{ updaterState.status === 'installing' ? '安装中...' : '立即安装' }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="exitConfirmOpen" class="app-native-modal-backdrop">
        <div class="app-native-modal" role="dialog" aria-modal="true" aria-label="退出 BucketView？" style="width: 460px;">
          <div class="app-native-modal-head">
            <h3>退出 BucketView？</h3>
            <button type="button" class="app-native-close" aria-label="关闭退出确认弹窗" @click="handleExitCancel">×</button>
          </div>
          <div class="app-exit-warning">
            <strong>退出后，后台任务将停止</strong>
            <p>正在进行的上传、下载和挂载相关后台进程将被中断；未完成的传输可在下次启动后从传输中心继续。未保存的预览编辑内容可能丢失。</p>
          </div>
          <label class="exit-reminder-checkbox">
            <input v-model="doNotRemindExit" type="checkbox" />
            <span>不再提醒</span>
          </label>
          <div class="app-native-modal-foot">
            <button type="button" class="bv-button" @click="handleExitCancel">取消</button>
            <button type="button" class="bv-button danger-solid" @click="handleExitConfirm">退出应用</button>
          </div>
        </div>
      </div>

      <div v-if="installPromptVersion" class="app-native-modal-backdrop">
        <div class="app-native-modal" role="dialog" aria-modal="true" :aria-label="`新版本 ${installPromptVersion} 已下载`" style="width: 440px;">
          <div class="app-native-modal-head">
            <h3>新版本 {{ installPromptVersion }} 已下载</h3>
          </div>
          <p class="about-description" style="margin: 0;">
            更新已在后台下载完成。是否现在退出应用并安装？也可以稍后在“关于 BucketView”中安装。
          </p>
          <div class="app-native-modal-foot">
            <button type="button" class="bv-button" @click="handleInstallPromptCancel">稍后安装</button>
            <button type="button" class="bv-button primary" @click="handleInstallPromptConfirm">立即安装</button>
          </div>
        </div>
      </div>

      <div v-if="updateNotice.open" class="app-update-toast" :class="`is-${updateNotice.kind}`" role="status">
        <div class="app-update-toast-body">
          <strong>{{ updateNotice.title }}</strong>
          <p v-if="updateNotice.description">{{ updateNotice.description }}</p>
        </div>
        <button type="button" class="app-native-close" aria-label="关闭通知" @click="dismissUpdateNotice">×</button>
      </div>
    </Teleport>
  </div>
</template>
<script lang="ts">
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { UpdaterResponse, PreloadNative } from '../electron/preload/types';
import { useSettingStore } from './store/setting';

const native = (window as any).native as PreloadNative;

type UpdateStatus = 'idle' | 'checking' | 'downloading' | 'downloaded' | 'installing' | 'error';

interface AutoUpdaterState {
  status: UpdateStatus;
  version?: string;
  progress: number;
  message: string;
}

export default defineComponent({
  setup() {
    const route = useRoute();
    const router = useRouter();
    const settingStore = useSettingStore();
    const isMacOs = (() => {
      try {
        return native?.osType?.() === 'Darwin' || /Mac/i.test(navigator.platform || '');
      } catch {
        return false;
      }
    })();
    if (isMacOs) {
      document.documentElement.setAttribute('data-platform', 'darwin');
    }
    const isLegacyRoute = computed(() => route.path === '/legacy');
    const backToWorkbench = () => {
      void router.push('/');
    };
    const appVersion = native.appVersion();
    const copyrightYear = new Date().getFullYear();
    const aboutOpen = ref(false);
    const manualCheckPending = ref(false);
    const installPromptShown = ref(false);
    const installPromptVersion = ref('');
    const updateNotice = ref<{ open: boolean; kind: 'info' | 'success' | 'error'; title: string; description: string }>({
      open: false,
      kind: 'info',
      title: '',
      description: '',
    });
    let noticeTimer: number | null = null;

    const dismissUpdateNotice = () => {
      if (noticeTimer !== null) {
        window.clearTimeout(noticeTimer);
        noticeTimer = null;
      }
      updateNotice.value.open = false;
    };

    const pushUpdateNotice = (kind: 'info' | 'success' | 'error', title: string, description: string, durationSec = 3.5) => {
      if (noticeTimer !== null) {
        window.clearTimeout(noticeTimer);
        noticeTimer = null;
      }
      updateNotice.value = { open: true, kind, title, description };
      if (durationSec > 0) {
        noticeTimer = window.setTimeout(() => {
          updateNotice.value.open = false;
          noticeTimer = null;
        }, durationSec * 1000);
      }
    };

    const updaterState = ref<AutoUpdaterState>({
      status: 'idle',
      progress: 0,
      message: `当前版本 ${appVersion}`,
    });
    const isDarkTheme = computed(() => settingStore.themeMode === 'dark');
    watch(isDarkTheme, dark => {
      const mode = dark ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', mode);
      try {
        native?.setThemeMode?.(mode);
      } catch {}
    }, { immediate: true });

    const exitConfirmOpen = ref(false);
    const doNotRemindExit = ref(false);

    const updateStatusLabel = computed(() => {
      const labels: Record<UpdateStatus, string> = {
        idle: '已就绪',
        checking: '检查中',
        downloading: '后台下载中',
        downloaded: '等待安装',
        installing: '安装中',
        error: '更新异常',
      };
      return labels[updaterState.value.status];
    });

    const updateStatusColor = computed(() => {
      if (updaterState.value.status === 'downloaded') return 'green';
      if (updaterState.value.status === 'error') return 'red';
      if (updaterState.value.status === 'checking' || updaterState.value.status === 'downloading') return 'blue';
      if (updaterState.value.status === 'installing') return 'orange';
      return 'default';
    });

    const handleExitCancel = () => {
      exitConfirmOpen.value = false;
      doNotRemindExit.value = false;
    };

    const handleExitConfirm = () => {
      if (doNotRemindExit.value) settingStore.setConfirmBeforeExit(false);
      exitConfirmOpen.value = false;
      native.ipcSend('confirm-app-close');
    };

    const handleCheckUpdate = () => {
      if (updaterState.value.status === 'downloading' || updaterState.value.status === 'downloaded' || updaterState.value.status === 'installing') return;
      manualCheckPending.value = true;
      updaterState.value.status = 'checking';
      updaterState.value.message = '正在连接 GitHub 检查新版本…';
      (window as any).__bucketViewUpdateSource = 'check';
      native.ipcSend('updater-check');
    };

    const handleInstallUpdate = () => {
      updaterState.value.status = 'installing';
      updaterState.value.message = '正在准备安装，应用即将退出…';
      pushUpdateNotice('info', '正在准备安装更新', 'BucketView 将自动退出并完成版本替换。', 0);
      native.ipcSend('updater-install');
    };

    const showInstallPrompt = (version: string) => {
      if (installPromptShown.value) return;
      installPromptShown.value = true;
      installPromptVersion.value = version;
    };

    const handleInstallPromptConfirm = () => {
      installPromptShown.value = false;
      installPromptVersion.value = '';
      handleInstallUpdate();
    };

    const handleInstallPromptCancel = () => {
      installPromptShown.value = false;
      installPromptVersion.value = '';
    };

    const onGlobalKeydown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && aboutOpen.value) {
        aboutOpen.value = false;
      }
    };

    onMounted(() => {
      document.documentElement.setAttribute('data-theme', settingStore.themeMode || 'light');
      window.addEventListener('keydown', onGlobalKeydown);
      try {
        const concurrency = settingStore.transferConcurrency || 3;
        native.setTransferConcurrency?.(concurrency);
      } catch {}
    });

    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onGlobalKeydown);
      dismissUpdateNotice();
    });

    native.ipc('request-app-close', () => {
      const closeBehavior = settingStore.closeBehavior === 'exit' ? 'exit' : 'hide';
      if (settingStore.closeBehavior !== closeBehavior) settingStore.setCloseBehavior(closeBehavior);
      if (closeBehavior === 'hide') {
        native.ipcSend('hide-app-window');
        return;
      }
      if (settingStore.confirmBeforeExit === false) {
        native.ipcSend('confirm-app-close');
        return;
      }
      if (!exitConfirmOpen.value) {
        doNotRemindExit.value = false;
        exitConfirmOpen.value = true;
      }
    });

    native.ipc('handler-updater', (_event, resp: UpdaterResponse) => {
      if (resp.cmd === 'checking') {
        updaterState.value.status = 'checking';
        updaterState.value.message = '正在连接 GitHub 检查新版本…';
        return;
      }

      if (resp.cmd === 'update-not-available') {
        updaterState.value.status = 'idle';
        updaterState.value.version = undefined;
        updaterState.value.progress = 0;
        updaterState.value.message = `当前已是最新版本 ${appVersion}`;
        if (manualCheckPending.value) {
          pushUpdateNotice('success', '已是最新版本', `当前版本为 ${appVersion}`);
        }
        manualCheckPending.value = false;
        return;
      }

      if (resp.cmd === 'update-available') {
        manualCheckPending.value = false;
        const source = (window as any).__bucketViewUpdateSource as string | null | undefined;
        const fromConfigDownload = source === 'download';
        const fromConfigCheck = source === 'check';
        const alreadyDownloading = updaterState.value.status === 'downloading' && updaterState.value.version === resp.version;
        updaterState.value.version = resp.version;
        if (fromConfigCheck) {
          updaterState.value.status = 'idle';
          updaterState.value.progress = 0;
          updaterState.value.message = `发现新版本 ${resp.version}，可手动下载更新`;
          (window as any).__bucketViewUpdateSource = null;
          return;
        }
        updaterState.value.status = 'downloading';
        updaterState.value.progress = 0;
        updaterState.value.message = `发现新版本 ${resp.version}，正在后台下载…`;
        if (!alreadyDownloading && !fromConfigDownload) {
          pushUpdateNotice('info', `发现新版本 ${resp.version}`, '更新包正在后台下载，不影响当前操作。');
          native.ipcSend('updater-download');
        }
        if (fromConfigDownload) {
          (window as any).__bucketViewUpdateSource = 'download';
        }
        return;
      }

      if (resp.cmd === 'download-progress') {
        updaterState.value.status = 'downloading';
        updaterState.value.progress = resp.parent;
        updaterState.value.message = `更新包正在后台下载：${Math.round(resp.parent)}%`;
        return;
      }

      if (resp.cmd === 'update-downloaded') {
        updaterState.value.status = 'downloaded';
        updaterState.value.version = resp.version;
        updaterState.value.progress = 100;
        updaterState.value.message = `新版本 ${resp.version} 已下载完成，等待安装。`;
        pushUpdateNotice('success', `新版本 ${resp.version} 下载完成`, '可以立即安装，也可以稍后在“关于 BucketView”中安装。', 5);
        showInstallPrompt(resp.version);
        return;
      }

      if (resp.cmd === 'installing') {
        updaterState.value.status = 'installing';
        updaterState.value.version = resp.version;
        updaterState.value.message = '正在安装更新，请稍候…';
        return;
      }

      if (resp.cmd === 'error') {
        const checking = updaterState.value.status === 'checking';
        updaterState.value.status = 'error';
        updaterState.value.message = resp.message;
        manualCheckPending.value = false;
        pushUpdateNotice('error', checking ? '检查更新失败' : '更新失败', resp.message, 5);
      }
    });

    if (settingStore.fuseBin.trim().length === 0 || settingStore.appVersion !== appVersion) {
      settingStore.fuseBin = native.fuseBin();
      settingStore.appVersion = appVersion;
    }

    return {
      isMacOs,
      aboutOpen,
      appVersion,
      copyrightYear,
      updaterState,
      updateStatusLabel,
      updateStatusColor,
      handleCheckUpdate,
      handleInstallUpdate,
      installPromptVersion,
      handleInstallPromptConfirm,
      handleInstallPromptCancel,
      updateNotice,
      dismissUpdateNotice,
      isDarkTheme,
      isLegacyRoute,
      backToWorkbench,
      exitConfirmOpen,
      doNotRemindExit,
      handleExitCancel,
      handleExitConfirm,
    };
  },
});
</script>

<style lang="less">
html:has(.app-custom-titlebar) {
  --bv-titlebar-offset: 32px;
}

.exit-reminder-checkbox {
  margin-top: 14px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--bv-muted, #64748b);
  cursor: pointer;
}

.app-native-modal-backdrop {
  position: fixed;
  inset: var(--bv-titlebar-offset, 0px) 0 0 0;
  z-index: 1400;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.app-native-modal {
  max-width: calc(100vw - 32px);
  border-radius: 12px;
  border: 1px solid var(--bv-border, #e2e8f0);
  background: var(--bv-surface, #ffffff);
  color: var(--bv-text, #1f2937);
  box-shadow: 0 18px 48px rgba(15, 23, 42, 0.24);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.app-native-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--bv-text, #111827);
  }
}

.app-native-modal-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.app-native-close {
  border: 0;
  background: transparent;
  color: var(--bv-muted, #64748b);
  font-size: 18px;
  line-height: 1;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  cursor: pointer;

  &:hover {
    background: var(--bv-hover, rgba(148, 163, 184, 0.16));
    color: var(--bv-text, #111827);
  }
}

.bv-button.danger-solid {
  background: #dc2626;
  border-color: #dc2626;
  color: #ffffff;

  &:hover {
    background: #b91c1c;
    border-color: #b91c1c;
  }
}

.app-exit-warning {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid rgba(217, 119, 6, 0.35);
  background: rgba(245, 158, 11, 0.1);

  strong {
    display: block;
    font-size: 13px;
    color: var(--bv-text, #111827);
    margin-bottom: 4px;
  }

  p {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--bv-muted, #64748b);
  }
}

.app-status-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--bv-border, #e2e8f0);
  background: var(--bv-surface-subtle, #f8fafc);
  color: var(--bv-muted, #64748b);

  &.is-green {
    background: rgba(16, 185, 129, 0.14);
    border-color: rgba(16, 185, 129, 0.35);
    color: #059669;
  }
  &.is-blue {
    background: rgba(37, 99, 235, 0.12);
    border-color: rgba(37, 99, 235, 0.32);
    color: #2563eb;
  }
  &.is-orange {
    background: rgba(217, 119, 6, 0.14);
    border-color: rgba(217, 119, 6, 0.35);
    color: #d97706;
  }
  &.is-red {
    background: rgba(220, 38, 38, 0.14);
    border-color: rgba(220, 38, 38, 0.35);
    color: #dc2626;
  }
}

.app-progress-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.app-progress-track {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: var(--bv-border, #e2e8f0);
  overflow: hidden;
}

.app-progress-fill {
  height: 100%;
  background: var(--bv-accent, #1890ff);
  transition: width 0.15s ease;
}

.app-progress-text {
  font-size: 11px;
  color: var(--bv-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.app-update-toast {
  position: fixed;
  top: 42px;
  right: 16px;
  z-index: 1450;
  max-width: 360px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--bv-border, #e2e8f0);
  background: var(--bv-surface, #ffffff);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
  display: flex;
  align-items: flex-start;
  gap: 10px;

  &.is-success { border-color: rgba(16, 185, 129, 0.45); }
  &.is-error { border-color: rgba(220, 38, 38, 0.45); }
}

.app-update-toast-body {
  flex: 1;
  min-width: 0;

  strong {
    display: block;
    font-size: 12px;
    color: var(--bv-text, #111827);
  }
  p {
    margin: 2px 0 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--bv-muted, #64748b);
  }
}

.about-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.about-product {
  display: flex;
  align-items: center;
  gap: 14px;
}

.about-logo {
  width: 56px;
  height: 56px;
  flex-shrink: 0;
}

.about-product-name {
  font-size: 20px;
  font-weight: 600;
  color: var(--bv-text, #111827);
}

.about-version {
  margin-top: 2px;
  font-size: 12px;
  color: var(--bv-muted, #64748b);
}

.about-description,
.about-copyright {
  font-size: 12px;
  line-height: 1.7;
  color: var(--bv-muted, #64748b);
}

.about-link {
  font-size: 12px;
  color: var(--bv-accent, #1890ff);
  text-decoration: none;
  &:hover { text-decoration: underline; }
}

.about-update-card {
  padding: 12px;
  border: 1px solid var(--bv-border, #e2e8f0);
  border-radius: 8px;
  background: var(--bv-surface-subtle, #f8fafc);
}

.about-update-head,
.about-update-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.about-update-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bv-text, #111827);
}

.about-update-message {
  margin: 8px 0;
  min-height: 18px;
  font-size: 12px;
  color: var(--bv-muted, #64748b);
}

.about-update-actions {
  justify-content: flex-end;
}

@keyframes app-shell-enter {
  from { opacity: 0; }
  to { opacity: 1; }
}

.app-shell {
  animation: app-shell-enter 160ms cubic-bezier(0.16, 1, 0.36, 1) both;
}

@media (prefers-reduced-motion: reduce) {
  .app-shell {
    animation: none;
  }
}

html,
body,
.app-main-content-wrapper {
  background-color: var(--bv-background, #f1f3f6);
}

:root[data-theme='dark'] {
  color-scheme: dark;
  body {
    background-color: var(--bv-background, #181d25);
    color: var(--bv-text, #e0e7f0);
  }
  .app-main-content-wrapper {
    background-color: var(--bv-background, #181d25);
  }
}

.app-custom-titlebar {
  position: relative;
  height: 32px;
  display: flex;
  align-items: center;
  padding: 0 16px;
  -webkit-app-region: drag;
  background-color: var(--bv-surface, #ffffff);
  border-bottom: 1px solid var(--bv-border, #e5e7eb);
  flex-shrink: 0;

  &:not(.is-macos) {
    padding-right: 146px;
  }

  &:not(.is-macos)::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 140px;
    height: 4px;
    -webkit-app-region: no-drag;
  }

  &:not(.is-macos)::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 5px;
    -webkit-app-region: no-drag;
  }

  &.is-macos {
    padding-left: 78px;
  }

  .titlebar-logo {
    width: 16px;
    height: 16px;
    margin-right: 8px;
    user-select: none;
    -webkit-user-drag: none;
  }

  .titlebar-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--bv-text, #26374b);
  }

  .titlebar-version {
    margin-left: 7px;
    padding: 1px 6px;
    border: 1px solid var(--bv-border, #e2e8f0);
    border-radius: 10px;
    background: var(--bv-surface-subtle, #f8fafc);
    color: var(--bv-muted, #64748b);
    font-size: 10px;
    line-height: 16px;
    cursor: pointer;
    -webkit-app-region: no-drag;

    &:hover {
      color: var(--bv-accent, #1890ff);
      border-color: var(--bv-accent, #1890ff);
    }
  }

  .titlebar-switch-btn {
    margin-left: auto;
    padding: 2px 10px;
    border: 1px solid var(--bv-border, #e2e8f0);
    border-radius: 6px;
    background: var(--bv-surface-subtle, #f8fafc);
    color: var(--bv-text, #26374b);
    font-size: 11px;
    line-height: 18px;
    cursor: pointer;
    -webkit-app-region: no-drag;

    &:hover {
      color: var(--bv-accent, #1890ff);
      border-color: var(--bv-accent, #1890ff);
    }
  }
}

.about-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 88px;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--bv-border, #d1d5db);
  border-radius: 6px;
  background: var(--bv-surface, #ffffff);
  color: var(--bv-text, #26374b);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
  user-select: none;

  &:hover:not(:disabled) {
    color: var(--bv-text, #111827);
    background: var(--bv-hover, rgba(148, 163, 184, 0.14));
  }
  &:disabled { cursor: not-allowed; opacity: 0.55; }
  &.is-loading { cursor: progress; }
}
.about-action-btn-primary {
  font-weight: 600;
  color: var(--bv-text, #111827);
}
.about-action-spinner {
  width: 10px;
  height: 10px;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: about-spin 0.7s linear infinite;
  flex-shrink: 0;
}

@keyframes about-spin {
  to { transform: rotate(360deg); }
}

html,
body,
#app {
  height: 100%;
  margin: 0;
  padding: 0;
  user-select: none;
  overflow: hidden;
}

#app > div.app-shell,
#app .app-shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

#app .app-custom-titlebar {
  height: 32px;
  flex: 0 0 32px;
}

#app .app-main-content-wrapper {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  height: auto !important;
  overflow: hidden;
}
</style>
