# Storage Workbench: Startup Performance Tuning and macOS Apple Silicon Adaptation

Requirements: REQ-109, REQ-110, REQ-111, REQ-112.
Modules: MOD-01, MOD-02, MOD-06, MOD-08, MOD-09, MOD-11, MOD-12.
Design: DS-01, DS-06, DS-09, DS-11, DS-12, DS-13, DS-24, DS-25.
Plan: WP-39, WP-40, WP-41.
Acceptance: AT-163 to AT-166.

## DS-26 Startup Performance Tuning and macOS Apple Silicon Adaptation

## 1. Renderer Code Splitting and Preload Lazy Loading

The desktop app reduces initial JavaScript and CSS payloads and defers legacy storage creation until first use.

1. `src/main.ts` mounts the root shell without global `Antd` plugin calls so `/` loads zero Ant Design components on startup.
2. `src/App.vue` renders the titlebar, About dialog, exit dialog, and update notice with native `--bv-*` CSS tokens.
3. `src/router.ts` loads `/legacy` asynchronously through `LegacyRouteShell.vue`, which registers `Antd` only when a user opens `/legacy`.
4. `WorkbenchApp.vue` loads `TransferCenterView.vue`, `MountCenterView.vue`, `SettingsDialog.vue`, `QuickTransferPreflightDrawer.vue`, and `WorkbenchModals.vue` as async components on demand.
5. `PreviewApp.vue` loads `ImageGallery.vue` as an async component and `src/preview/main.ts` imports only required UI primitives.
6. The built `dist/index.html` entry loads less than `600 KiB` of initial JavaScript, down from `2,556 KiB` at baseline.
7. `electron/preload/index.ts` creates `S3Storage`, `ReadOnlyBrowserSessions`, `Transfer`, and `Fuse` instances only when `/legacy` invokes those methods.
8. Opening `/` or `preview.html` runs zero legacy SQLite queue queries and zero `@electron/remote` path lookups during preload startup.

## 2. SQLite Statement Caching and Hot-Path Execution Budgets

Main process and renderer store methods cache compiled queries and avoid redundant file-system calls on large lists.

1. `DurableCopyStore` caches compiled SQLite `Statement` objects by SQL string and clears the cache before database close.
2. `DurableCopyStore` verifies the SHA-256 digest of `execution_specs.spec_json` on every read and rejects altered rows with `DATABASE_UNAVAILABLE`.
3. `LocalRootRegistry.listEntries` sorts directory entries from `fs.Dirent` metadata before pagination and stats only files inside the active page.
4. For symbolic links inside a local root, `LocalRootRegistry.listEntries` still resolves `realpath` and skips targets outside the root boundary.
5. `WorkbenchApp.vue` precomputes grouped connections and active mounts in memoized maps instead of filtering arrays inside template loops.
6. `scripts/benchmark-workbench-perf.mjs` records bundle bytes, sequential cold-start timings, SQLite batch timings, and 1,000-entry local list syscall counts.

## 3. macOS Window Chrome, Lifecycle, Menu, and Native NFS Mount

Main process and UI components adapt window controls, shortcuts, login items, and mount paths to macOS rules.

1. On `darwin`, main process sets `titleBarStyle: 'hiddenInset'` with `trafficLightPosition` and omits Windows `titleBarOverlay` calls on all windows.
2. Main process skips `BrowserWindow.setTitleBarOverlay` on `darwin` so opening or re-theming `previewWin` never throws platform errors.
3. `src/App.vue` and `PreviewApp.vue` add a `78px` left inset on `darwin` titlebars so macOS traffic lights never overlap text.
4. On `darwin`, main process installs a standard application menu with `appMenu`, `editMenu`, and `windowMenu` roles for `Cmd+C/V/X/A/Z/Q`.
5. Main process guards `winreg` creation behind `Platform.windows()` and uses `app.getLoginItemSettings` on `darwin`.
6. When the test harness sets `BUCKETVIEW_USE_MOCK_KEYCHAIN=1` or `BUCKETVIEW_CDP=1` on `darwin`, main process appends `--use-mock-keychain` for non-interactive automated tests.
7. On `darwin`, `winfsp-bin.ts` verifies `/sbin/mount_nfs` and `MountService` runs `rclone nfsmount` so macOS mounts need zero macFUSE or FUSE-T drivers.
8. On writable `darwin` mounts, `MountService` upgrades `vfsCacheMode` from `off` to `writes` because NFS write handles need a VFS cache.
9. Before mounting a POSIX folder, `MountService` verifies an empty non-symlink directory and rejects non-empty folders with `MOUNT_POINT_NOT_EMPTY`.
10. On non-Windows hosts, `MountCenterView.vue` prefills a default folder under `~/BucketMounts/<slug>` and provides a directory picker button.

## 4. Apple Silicon Packaging and Cross-Platform Live Verification

Build scripts produce native `darwin-arm64` bundles and pass full contract and UI suites on Apple Silicon and Windows.

1. `electron-builder.json5` and `package.json` add `build:mac:arm64` targeting `darwin` `arm64` `.app` and `.zip` artifacts.
2. `scripts/after-pack-prune.js` resolves `Contents/Resources/app.asar.unpacked/node_modules` on `darwin` and retains only `koffi/darwin_arm64` or `koffi/darwin_x64`.
3. `electron-builder.json5` bundles architecture-specific updater binaries only when present, and `updater.ts` fails closed with a clear message when absent.
4. On the remote Apple Silicon host `macstudio`, automated verification rebuilds `better-sqlite3` for Electron `30.5.1` `darwin-arm64` and runs contract suites.
5. On `macstudio`, an isolated loopback S3 server runs live Electron UI and S3 transfer verification (`AT-121` to `AT-166`) with zero leaks.
6. After remote packaging on `macstudio`, automated tests start `BucketView.app` from `release/mac-arm64` and confirm startup logs.
7. After macOS verification finishes, Windows runs the full contract and WSL MinIO E2E suite to confirm zero regressions.
