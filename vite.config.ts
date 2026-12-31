import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import pkg from './package.json'
import {loadEnv} from "vite";
// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  rmSync('dist-electron', { recursive: true, force: true })
  rmSync('dist', { recursive: true, force: true })

  const isServe = command === 'serve'
  const isBuild = command === 'build'
  const sourcemap = isServe || !!process.env.VSCODE_DEBUG

  const env = loadEnv(mode, process.cwd())

    const processEnvValues = {
        'process.env': Object.entries(env).reduce(
            (prev, [key, val]) => {
                return {
                    ...prev,
                    [key]: val,
                }
            },
            {},
        )
    }

  return {
    define: Object.assign(processEnvValues, {}),
    plugins: [
      vue(),
      electron([
        {
          // Main-Process entry file of the Electron App.
          entry: 'electron/main/index.ts',
          onstart(options) {
            if (process.env.VSCODE_DEBUG) {
              console.log(/* For `.vscode/.debug.script.mjs` */'[startup] Electron App')
            } else {
              options.startup()
            }
          },
          vite: {
            build: {
              sourcemap,
              minify: isBuild,
              outDir: 'dist-electron/main',
              rollupOptions: {
                external: ['electron', 'better-sqlite3', 'koffi', 'kerberos', 'electron-store'],
                output: {
                  inlineDynamicImports: true,
                },
              },
            },
          },
        },
        {
          entry: 'electron/preload/index.ts',
          onstart(options) {
            // Notify the Renderer-Process to reload the page when the Preload-Scripts build is complete,
            // instead of restarting the entire Electron App.
            options.reload()
          },
          vite: {
            build: {
              sourcemap: sourcemap ? 'inline' : undefined, // #332
              minify: isBuild,
              outDir: 'dist-electron/preload',
              rollupOptions: {
                external: ['electron', 'better-sqlite3', 'koffi', 'kerberos', 'electron-store'],
                output: {
                  inlineDynamicImports: true,
                },
              },
            },
          },
        },
        {
          entry: 'electron/main/storage-workbench/durable-copy-worker.ts',
          vite: {
            build: {
              sourcemap,
              minify: isBuild,
              outDir: 'dist-electron/main',
              rollupOptions: {
                external: ['electron', 'better-sqlite3'],
                output: {
                  entryFileNames: 'copy-store-worker.cjs',
                  format: 'cjs',
                  inlineDynamicImports: true,
                },
              },
            },
          },
        },
      ]),
      // Use Node.js API in the Renderer-process
      renderer(),
    ],
    build: {
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 4000,
      // Keep sourcemaps out of release artifacts.
      sourcemap: false,
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
          preview: resolve(__dirname, 'preview.html'),
        },
      },
    },
    optimizeDeps: {
      include: ['vue3-pdfjs > pdfjs-dist'],
    },
    server: process.env.VSCODE_DEBUG && (() => {
      const url = new URL(pkg.debug.env.VITE_DEV_SERVER_URL)
      return {
        host: url.hostname,
        port: +url.port,
      }
    })(),
    clearScreen: false,
    css: {
      preprocessorOptions: {
        // scss: {
        //   additionalData: `@import "./src/assets/css/globalStyle.scss";`
        // },
        less: {
          // modifyVars: {
          //   hack: `true; @import "./src/assets/css/styleVariable.less";`,
          // },
          javascriptEnabled: true,
        }
      }
    },
  }
})
