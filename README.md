# BucketView

[![CI](https://github.com/kinboyw/bucketview/actions/workflows/ci.yml/badge.svg)](https://github.com/kinboyw/bucketview/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

BucketView is a cross-platform desktop client for browsing and managing S3-compatible object storage.

The application is built with Electron, Vue 3, TypeScript, Ant Design Vue, and the AWS SDK for JavaScript.

## Features

- Manage multiple S3-compatible storage connections
- Browse buckets and objects with list and thumbnail views
- Upload, download, copy, move, rename, and delete objects
- Preview images, video, audio, PDF, Office documents, 3D models, and text files
- Edit and save text objects online
- Mount buckets or prefixes as local drives with rclone
- Transfer queue, progress tracking, and operation audit log
- Light and dark themes
- Independent themed preview windows

## Supported storage services

BucketView targets the standard S3 API and can work with AWS S3, MinIO, and other S3-compatible providers. Provider-specific behavior may vary, especially around path-style access, regions, and permissions.

## Requirements

- Node.js 20 or newer
- npm 10 or newer
- Windows 10/11 (WinFsp for local drive letter mounting) or macOS 13+ (zero-driver native `/sbin/mount_nfs` mounting via bundled `rclone nfsmount`)

## Development

```bash
npm ci
npm run dev
```

For pnpm 10, use the repository's dependency build allowlist:

```bash
pnpm install
pnpm run dev
```

If an earlier install skipped dependency build scripts, close BucketView and its dev server, then repair that install before starting:

```bash
pnpm rebuild
pnpm run rebuild:sqlite
pnpm run verify:dev-install
pnpm run dev
```

Electron needs its downloaded binary. The Office preview packages need their postinstall scripts to create the Vue 3 entry files. SQLite must use the Electron ABI, not the host Node.js ABI. Do not disable all build-script checks to repair these packages.

Install and run with the same operating system. Do not share `node_modules` between WSL and Windows. If Windows reports `EACCES` when reading dependency links created by a different environment, recreate the dependency links with `pnpm install --force --ignore-scripts`, then run the repair commands above. `verify:dev-install` checks dependency entry files and opens an in-memory SQLite database inside Electron; it does not open the application profile or access storage services.

The storage-workbench branch supports previewing independent source and target file browsers. Select a source connection from the Connection sidebar, then select a target above the right-hand view. Top tabs switch only the source. The target is browse-only; comparison, transfer presets and new cross-storage execution are not available yet. This is a desktop preview: opening the Vite URL in a regular browser does not provide the Electron preload APIs.

## Isolated UI reconstruction preview

The new UI starts in an isolated browser application. The existing `pnpm run dev` entry still opens the current Electron UI.

```bash
pnpm run ui:lab:install
pnpm run ui:lab
```

Open `http://127.0.0.1:4350`. This preview includes file browsing, task editing, presets, preflight, transfer details, full-screen settings, and node and mount demonstrations. All storage operations use simulated data. Complete and review this front-end Demo before Electron integration. The preview does not modify production settings, use real credentials, or execute transfers.

Run `pnpm run verify:ui-lab` for a fresh production build and isolated Chrome checks. Chrome must be installed; `BUCKETVIEW_UI_LAB_BROWSER` can specify a Chromium executable. See [the UI lab guide](tools/ui-lab/README.md) for scope and limitations.

## Local CDP diagnostics

Development launches enable CDP on `127.0.0.1` with an automatically assigned port. Packaged applications disable CDP by default. Run `pnpm run cdp:status` after startup to verify the endpoint and list application pages. Use `pnpm run cdp:status --profile <directory>` for a custom Electron profile.

Set `BUCKETVIEW_CDP=0` to disable CDP or `BUCKETVIEW_CDP=1` to enable it explicitly. Restart the application after changing this variable. Other values disable CDP and produce a configuration error. In PowerShell, use `$env:BUCKETVIEW_CDP = '0'` before `pnpm run dev`. Remove the override with `Remove-Item Env:BUCKETVIEW_CDP`.

CDP grants local clients control of the application and access to page data. Do not forward its port or share unredacted screenshots, DOM output, or network captures. The endpoint is a debugging interface, not an authenticated MCP server. MCP tools are not implemented yet. See [the CDP and MCP design](docs/specs/storage-workbench/12-cdp-and-mcp-diagnostics.md).

Run `pnpm run verify:cdp` for the startup-policy and discovery contract checks.

## Build

Build the renderer, main process, and preload scripts without packaging:

```bash
npm run build:app
```

Create a packaged application for the current platform:

```bash
npm run build
```

Platform-specific packaging commands are also available:

```bash
npm run build:win
npm run build:mac:arm64
npm run build:mac
npm run build:mac:all
npm run build:linux
```

## Releases and automatic updates

Pushing a semantic-version tag that matches `package.json` triggers the GitHub Actions release workflow:

```bash
npm version minor
git push origin main --follow-tags
```

The workflow builds packages for Windows x64 (`zip`), macOS Apple Silicon `arm64` & Intel `x64` (`dmg` and `zip`), and Linux x64 (`zip`), generates `latest-<platform>.yml` update manifests, and publishes all assets to a GitHub Release.

Packaged Windows and macOS applications check the latest public GitHub Release at startup. When a newer version is available, BucketView asks before downloading and asks again before installation. Downloads are verified against the SHA-512 checksum and file size in the release manifest.

The default update feed is:

```text
https://github.com/kinboyw/bucketview/releases/latest/download
```

Set `BUCKETVIEW_UPDATE_FEED_URL` to override it for a fork or private mirror. Linux packages are published, but automatic in-place installation is not currently enabled on Linux.

Current community builds are unsigned. Windows SmartScreen or macOS Gatekeeper may display a warning until platform signing is configured.

## Security

Do not commit access keys, secret keys, exported connection profiles, application databases, logs, or generated mount configuration files. See [SECURITY.md](SECURITY.md) for vulnerability reporting guidance.

## Browser deep links

The dependency-free browser ESM SDK is available in [sdk/bucketview-sdk.js](sdk/bucketview-sdk.js). It creates readonly connection-import links and non-persistent file or directory access links using the `bucketview://` scheme. See [sdk/README.md](sdk/README.md) for the API and credential-handling model.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

BucketView is licensed under the [MIT License](LICENSE). Bundled third-party tools and dependencies remain subject to their respective licenses.
