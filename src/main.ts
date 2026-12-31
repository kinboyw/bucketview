import { createApp } from 'vue'
import App from './App.vue'
import Router from "./router";
import store from "./store";
import './workbench/tokens.css';
import './workbench/workbench.css';
import './workbench/views.css';

const app = createApp(App)
const native = (window as any).native
native?.ipcSend?.('startup-stage', 'renderer-app-created')
app.config.errorHandler = (err, _instance, info) => {
  console.error('[Vue Error]', info, err)
  const message = err instanceof Error ? err.message : String(err)
  const stack = err instanceof Error ? err.stack : undefined
  try {
    const w = window as any
    w.native?.ipcSend?.('renderer-error', { info, message, stack })
    void w.workbenchDiagnostics?.reportRendererError?.({
      origin: 'renderer',
      code: info ? `VUE_${String(info).toUpperCase().slice(0, 40)}` : 'VUE_ERROR',
      message,
      stack,
    })
  } catch {}
}

window.addEventListener('unhandledrejection', (event) => {
  console.error('[UnhandledRejection]', event.reason)
  const message = event.reason instanceof Error ? event.reason.message : String(event.reason)
  const stack = event.reason instanceof Error ? event.reason.stack : undefined
  try {
    const w = window as any
    w.native?.ipcSend?.('renderer-error', { info: 'unhandledrejection', message, stack })
    void w.workbenchDiagnostics?.reportRendererError?.({
      origin: 'renderer',
      code: 'UNHANDLED_REJECTION',
      message,
      stack,
    })
  } catch {}
})
app
  .use(Router)
  .use(store)
  .mount('#app')
  .$nextTick(() => {
    native?.ipcSend?.('startup-stage', 'renderer-next-tick')
    postMessage({ payload: 'removeLoading' }, '*')
  })
