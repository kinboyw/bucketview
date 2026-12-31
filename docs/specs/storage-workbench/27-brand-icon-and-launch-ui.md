# BucketView v2.0 品牌图标与无闪屏启动界面规范

版本：0.1。日期：2026-12-31。关联：REQ-113、REQ-114、WP-42、AT-167、AT-168。设计标识：DS-27。设计基线：DS-10、DS-12、DS-26。

## DS-27 品牌图标纯矢量体系与无闪屏启动界面

## 1. 范围与目标

1. 本规范定义 BucketView 的纯矢量品牌图标体系（方向 A：双层晴空存储舱）与无闪屏启动流程（方案一：移除独立 `loadingWin` 启动窗）。
2. 本规范替代旧版内嵌 Base64 PNG 的 `public/favicon.svg`、多余的 `public/favicon_b.*` / `public/favicon_w.*` 资产以及固定 `#141414` 黑底独立启动窗 `electron/main/loading.ts`。
3. 本规范仅覆盖品牌图标、托盘图标、窗口标题栏标识、应用启动底色与首屏淡入体验。本规范不改变业务路由、IPC 安全边界或既有传输与挂载合同。
4. 本次视觉改版作为独立版本（`v2.0.1` 或后续小版本）交付，不修改已发布的 `v2.0.0` 标签或产物。

## 2. 品牌图标设计规范（DS-27 · REQ-113）

### 2.1 主应用图标（`public/favicon.svg`）

1. 画布尺寸固定为 `viewBox="0 0 1024 1024"`（连续曲率圆角矩形容器 `x=64, y=64, width=896, height=896, rx=224`），保留 `64px` 光学安全留白以对齐 macOS Sequoia Dock 与 Windows 11 任务栏栅格。
2. 禁止在 `.svg` 文件内嵌 `<image>` 或 Base64 位图；主文件体积必须 `< 4 KiB`。
3. 色彩 Token（双层晴空存储舱）：
   - 瓷白底座渐变：`#FFFFFF` → `#E8F0FB`，内描边 `#D0DFF2`（`stroke-width="10"`），外缘微投影 `rgba(20, 43, 71, 0.14)`。
   - 后层存储舱渐变：`#38BDF8` → `#2563EB`，表达云端对象存储空间。
   - 前层磨砂玻璃视窗渐变：`#FFFFFF`（`0.97`）→ `#DBEAFE`（`0.90`），描边 `#93C5FD`（`stroke-width="12"`），高光内缘 `#FFFFFF`（`0.75`）。
   - 双栏文件面板指示块：左框 `#2563EB`（填充 `0.16` + `stroke-width="14"` 描边），右框实心 `#2563EB`，呼应双栏浏览与跨存储传输。

### 2.2 小尺寸光学微缩标（`public/logo-mark.svg`）

1. 画布尺寸为 `viewBox="0 0 24 24"`，移除投影、外框底座、细描边与复杂渐变，确保 `14px ~ 24px` 下边缘锐利无粘连。
2. 图形结构：后层实心圆角桶轮廓 `#2563EB`、前层圆角视窗 `#60A5FA` 与单颗高亮白色数据块 `#FFFFFF`。
3. 使用位置：
   - `src/App.vue` 自定义标题栏 `.titlebar-logo`（尺寸从 `14×14px` 调整为 `16×16px`，匹配 `32px` 标题栏高度）。
   - `public/favicon.ico` 的 `16×16` 与 `24×24` 位图帧，以及 `public/favicon.icns` 的 `16×16`（`icon_16x16.png`）帧。
   - 系统托盘图标 `public/tray-icon.png`（由 `logo-mark.svg` 按 `64×64` 高分屏渲染并在主进程 `Tray` 中缩放到 `16×16` 逻辑像素）。

### 2.3 多平台派生资产与旧资产清理

| 文件路径 | 用途 | 分辨率 / 生成约束 |
| --- | --- | --- |
| `public/favicon.svg` | 主品牌纯矢量源文件、关于弹窗（`52px`） | `1024×1024` viewBox，`< 4 KiB`，零 `<image>` |
| `public/logo-mark.svg` | 标题栏（`16px`）与小尺寸源矢量 | `24×24` viewBox，`< 2 KiB`，零 `<image>` |
| `public/favicon.png` | Linux 窗口/打包图标与高分辨率通用图 | `1024×1024` RGBA PNG（源自 `favicon.svg`） |
| `public/tray-icon.png` | 桌面系统托盘图标源图 | `64×64` RGBA PNG（源自 `logo-mark.svg`） |
| `public/favicon.ico` | Windows 主窗/预览窗/安装包图标 | 多分辨率 ICO：`16/24`（`logo-mark.svg`）、`32/48/64/128/256`（`favicon.svg`） |
| `public/favicon.icns` | macOS `.app` 与 `.dmg` 图标 | 原生 `iconutil` 构建：`16x16` 至 `512x512@2x`（`16x16` 1x 用微缩标，其余用主标） |

4. 删除仓库内不再引用的历史重复图标：`public/favicon_b.{icns,ico,png}` 与 `public/favicon_w.{icns,ico,png}`，并同步清理 `electron-builder.json5` 中对应的忽略规则。

## 3. 无闪屏启动界面规范（DS-27 · REQ-114）

1. 移除 `electron/main/loading.ts` 以及 `electron/main/index.ts` 中独立无边框 `loadingWin` 窗口创建、加载与销毁逻辑。
2. 主进程在创建主窗口 `win` 之前，从 `electron-store` 读取 `app.themeMode`（仅允许 `'light' | 'dark'`，缺失或非法值默认 `'light'`）。
3. 主进程将 `win` 的 `backgroundColor` 显式设为：
   - `'light'`：`#f1f3f6`（与 `src/workbench/tokens.css` 的 `--bv-background` 一致）。
   - `'dark'`：`#181d25`（与 `src/workbench/tokens.css` 的 `[data-theme="dark"] --bv-background` 一致）。
4. 非 macOS 平台创建主窗口时，`titleBarOverlay.symbolColor` 同步跟随主题（`'light'`：`#64748b`，`'dark'`：`#9aa9bb`）。macOS（`darwin`）继续禁止调用 `setTitleBarOverlay`。
5. 渲染层通过 `native.setThemeMode(mode)`（IPC 通道 `'set-theme-mode'`）在初始挂载与切换主题时把 `themeMode` 同步持久化至主进程 `electron-store` 并实时更新非 macOS `titleBarOverlay` 图标颜色。
6. `index.html` 在 `<head>` 内同步读取 `localStorage.setting.themeMode`，在首帧绘制前设置 `document.documentElement.dataset.theme` 与页面背景色（`#f1f3f6` / `#181d25`），杜绝深浅色切换闪烁。
7. 主窗口在 `ready-to-show` 或 `removeLoading`（先到者）触发时直接显示（仅执行一次）。`src/App.vue` `.app-shell` 首帧挂载执行 `160ms cubic-bezier(0.16, 1, 0.36, 1)` 轻量淡入；当系统启用 `prefers-reduced-motion: reduce` 时跳过淡入动画。
8. 修正 `src/App.vue` 深色样式中遗留的 `--bv-bg, #141414` 变量名与色值，统一改为 `--bv-background, #181d25` 与浅色 `--bv-background, #f1f3f6`。

## 4. 验收与回归要求

1. **AT-167（品牌图标与纯矢量资产）**：
   - `public/favicon.svg` 与 `public/logo-mark.svg` 不包含 `<image` 或 `data:image/`，体积分别 `< 4 KiB` 与 `< 2 KiB`。
   - `public/favicon.ico` 包含 `16/24/32/48/64/128/256` 尺寸帧；`public/favicon.png` 为 `1024×1024`；`public/tray-icon.png` 为 `64×64`；`public/favicon.icns` 为有效 macOS ICNS 文件（`iconutil` / 魔数 `icns`）。
   - `public/favicon_b.*` 与 `public/favicon_w.*` 已移除；`src/App.vue` 标题栏使用 `logo-mark.svg`（`16×16`），关于弹窗使用 `favicon.svg`。
2. **AT-168（无闪屏同主题启动）**：
   - `electron/main/loading.ts` 已删除，代码无 `loadingWin` 与 `splash-ready` 引用。
   - `electron/main/index.ts` 读取持久化 `app.themeMode` 设置 `BrowserWindow.backgroundColor`（`#f1f3f6` / `#181d25`）并暴露 `'set-theme-mode'` 同步逻辑，且在 `darwin` 上继续跳过 `setTitleBarOverlay`。
   - `src/App.vue` 不含 `#141414` 旧底色或 `--bv-bg` 失效回退；冷启动基准无 `splash-ready` 阶段且亮/暗主题首屏无闪屏，Electron UI 回归全数通过。
