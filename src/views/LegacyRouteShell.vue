<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue';
import Antd, { ConfigProvider as AConfigProvider, theme } from 'ant-design-vue';
import { useSettingStore } from '../store/setting';
import FileManage from './FileManage.vue';

const instance = getCurrentInstance();
const app = instance?.appContext.app as (Record<string, unknown> & { use: (plugin: unknown) => void }) | undefined;
if (app && !app.__bvAntdInstalled) {
  app.__bvAntdInstalled = true;
  app.use(Antd);
}

const settingStore = useSettingStore();
const antdTheme = computed(() => ({
  algorithm: settingStore.themeMode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
  token: { colorPrimary: '#1890ff' },
}));
</script>

<template>
  <AConfigProvider :theme="antdTheme">
    <FileManage />
  </AConfigProvider>
</template>
