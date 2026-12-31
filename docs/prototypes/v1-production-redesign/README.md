# BucketView 1.0 Production UX Redesign Prototype

Archived interactive HTML prototype and full-page screenshot produced during the `PM 小痞` + `UI 小多` 1.0 production maturity review (`DS-24` / `WP-32`..`WP-35`).

## Files

- `index.html`: Self-contained interactive HTML/CSS prototype illustrating the 4-module redesign:
  1. Right-side `440px` slide-over preflight drawer + persistent `46px` bottom mini-transfer bar + split download action.
  2. Dual-pane `36px` compare filter bar (`全部 / 仅源端 / 内容有差异`), row diff badges, cross-pane drag-and-drop (`application/x-bv-entries`), inline `当前列表 | 远端检索` search toggle, and persisted path bookmarks (`☆ / ★`).
  3. Flattened 4-nav `SettingsDialog` (`196px` vertical rail: `连接与凭据`, `磁盘挂载管理`, `下载与通用设置`, `运行环境与组件`), 5 vendor preset cards, collapsible advanced S3 & history sections, and sidebar mount drive (`Z:`) / lock (`🔒` vs `只读`) badges.
  4. S3 object header editor (`Content-Type`, `Cache-Control`, `x-amz-meta-*`), batch presigned link sharing, transfer filter presets, and standalone `PreviewApp` text edit & `If-Match` save-back (`Ctrl+S`).
- `preview.png`: Full-page rendered reference snapshot of `index.html`.
