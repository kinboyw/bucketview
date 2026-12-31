import { createRouter, createMemoryHistory } from 'vue-router';
import WorkbenchApp from './workbench/components/WorkbenchApp.vue';

const routes = [
  { path: '/', name: '存储工作台', component: WorkbenchApp },
  { path: '/legacy', name: '旧版文件管理', component: () => import('./views/LegacyRouteShell.vue') },
];

const router = createRouter({
  history: createMemoryHistory(),
  routes,
});

export default router;
