import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray, Notification, ipcMain, screen, safeStorage, type WebContents } from 'electron'
import nodeFs from 'node:fs'
import nodeOs from 'node:os'
import nodePath from 'node:path'
import type { CopyStoreClient } from './storage-workbench/copy-store-client'
import { configureCdp, clearCdpDiscovery, waitForCdpDiscovery } from './development-cdp'
import { pathToFileURL } from 'node:url'
import { STORAGE_WORKBENCH_IPC } from '../common/storage-workbench/ipc'
import { BROWSE_IPC } from '../common/storage-workbench/browse-ipc'
import { BOOKMARK_IPC } from '../common/storage-workbench/bookmark-ipc'
import { BookmarkStore, createBookmarkHandlers, createBookmarkPersistence } from './storage-workbench/bookmark-store'
import { ReadOnlyBrowseService } from './storage-workbench/read-only-browse'
import { createS3ReadOnlyClient, listS3Buckets, probeS3ConnectionReadOnly } from './storage-workbench/s3-read-only-client'
import { createBrowseHandlers } from './storage-workbench/browse-handler'
import { CONNECTION_IPC, CREDENTIAL_IPC } from '../common/storage-workbench/connection-ipc'
import { RUN_IPC } from '../common/storage-workbench/run-ipc'
import { TASK_IPC } from '../common/storage-workbench/task-ipc'
import { RcdService, localCopyContext } from './storage-workbench/rcd-service'
import { CopyService } from './storage-workbench/copy-service'
import { createRunHandlers } from './storage-workbench/run-handler'
import { createTaskHandlers } from './storage-workbench/task-handler'
import { randomUUID } from 'node:crypto'
import { LOCAL_ROOT_IPC } from '../common/storage-workbench/local-root-ipc'
import { LocalRootRegistry, createLocalRootPersistence } from './storage-workbench/local-roots'
import { createLocalRootHandlers } from './storage-workbench/local-root-handler'
import { S3_OPS_IPC } from '../common/storage-workbench/s3-ops-ipc'
import { S3ObjectOperationService } from './storage-workbench/s3-object-ops'
import { createS3OpsHandlers } from './storage-workbench/s3-ops-handler'
import { DIAGNOSTICS_IPC } from '../common/storage-workbench/diagnostics-ipc'
import { DiagnosticsService } from './storage-workbench/diagnostics-service'
import { createDiagnosticsHandlers } from './storage-workbench/diagnostics-handler'
import { MOUNT_IPC } from '../common/storage-workbench/mount-ipc'
import { MountService } from './storage-workbench/mount-service'
import { createMountHandlers } from './storage-workbench/mount-handler'
import type { CopyExecutionSpec, CopyValidationContext } from '../common/storage-workbench/copy-spec'
import type { S3EndpointConfig, ResolvedCredential } from './storage-workbench/spec-compiler'
import { ensureRcloneBinary } from '../common/rclone-bin'
import { ConnectionRepository } from './storage-workbench/connection-repository'
import { createCredentialCipher, createConnectionPersistence } from './storage-workbench/connection-persistence'
import {
  createConnectionLifecycleHandlers,
  createCredentialHandlers,
  createRemoveConnectionHandler,
  createSaveConnectionHandler,
} from './storage-workbench/connection-handler'
import { CopyPreparationService, createCopyPreparationHandler } from './storage-workbench/copy-preparation'
import * as remoteMain from '@electron/remote/main';
import { Platform } from "../common";
import Store from "electron-store";
import { Fuse } from '../preload/storage/fuse';
import { Connection, MountTarget } from '../preload/types';
import Registry from "winreg";
import { handlerUpdater } from "./updater";
import { logger } from '../common/logger';
import { pluginManager } from '../common/plugins/manager';
import {
  PREVIEW_IPC,
  type PreviewDownloadRequest,
  type PreviewFileType,
  type PreviewTextSaveRequest,
  type PreviewTextSaveResult,
  type PreviewThemeUpdate,
  type PreviewWindowOpenResult,
  type PreviewWindowPayload,
} from "../common/preview";

remoteMain.initialize();
Store.initRenderer();

process.on('uncaughtException', (error) => {
  logger.error('main', 'uncaughtException', { message: error?.message, stack: error?.stack });
});
process.on('unhandledRejection', (reason) => {
  logger.error('main', 'unhandledRejection', reason instanceof Error ? { message: reason.message, stack: reason.stack } : { reason: String(reason) });
});
app.on('render-process-gone', (_event, webContents, details) => {
  logger.error('main', 'render-process-gone', { reason: details.reason, exitCode: details.exitCode, url: webContents.getURL?.() });
});
app.on('child-process-gone', (_event, details) => {
  logger.error('main', 'child-process-gone', details as any);
});

// if (Platform.windows()) {
//   app.setAppUserModelId('app.bucketview.desktop');
// }

// The built directory structure
//
// ├─┬ dist-electron
// │ ├─┬ main
// │ │ └── index.js    > Electron-Main
// │ └─┬ preload
// │   └── index.js    > Preload-Scripts
// ├─┬ dist
// │ └── index.html    > Electron-Renderer
//
process.env.DIST_ELECTRON = nodePath.join(__dirname, '..')
process.env.DIST = nodePath.join(process.env.DIST_ELECTRON, '../dist')
process.env.PUBLIC = process.env.VITE_DEV_SERVER_URL
  ? nodePath.join(process.env.DIST_ELECTRON, '../public')
  : process.env.DIST

// Disable GPU Acceleration for Windows 7
if (nodeOs.release().startsWith('6.1')) app.disableHardwareAcceleration()

// 压制 AWS SDK 在 Node 20 下的 2027 年版本维护告警（由 Electron 内部 Node 运行时触发）
process.env.AWS_SDK_JS_SUPPRESS_MAINTENANCE_MODE_MESSAGE = '1';

// Set application name for Windows 10+ notifications
if (process.platform === 'win32') {
  app.setAppUserModelId(app.getName())
  // 确保 Windows 控制台标准输出使用 UTF-8 编码，防止中文日志打印为乱码
  try {
    if (process.stdout && (process.stdout as any).setEncoding) {
      (process.stdout as any).setEncoding('utf8');
    }
  } catch {}
}

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.exit(0)
}

if (process.platform === 'darwin' && (process.env.BUCKETVIEW_USE_MOCK_KEYCHAIN === '1' || process.env.BUCKETVIEW_CDP === '1')) {
  app.commandLine.appendSwitch('use-mock-keychain')
}

let cdpEnabled = false;
if (gotTheLock) {
  try {
    cdpEnabled = configureCdp(app, process.env.BUCKETVIEW_CDP);
  } catch (error) {
    logger.error('cdp', 'CDP disabled: invalid configuration', { message: String(error) });
  }
}
if (gotTheLock) {
  try {
    clearCdpDiscovery(app.getPath('userData'));
  } catch (error) {
    cdpEnabled = configureCdp(app, '0');
    logger.error('cdp', 'CDP disabled: failed to clear discovery', { message: String(error) });
  }
}

// Remove electron security warnings
// This warning only shows in development mode
// Read more on https://www.electronjs.org/docs/latest/tutorial/security
// process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true'

let tray: Tray | null = null;
let win: BrowserWindow | null = null
let previewWin: BrowserWindow | null = null
let previewPayload: PreviewWindowPayload | null = null
let previewOwnerWebContents: WebContents | null = null
let previewTextDirty = false
let previewCloseConfirmed = false
let forceQuit = false;
const copyPreparationService = new CopyPreparationService()
const diagnosticsService = new DiagnosticsService({ isPackaged: app.isPackaged })
const browseService = new ReadOnlyBrowseService((config, keyId, keySecret) =>
  createS3ReadOnlyClient(config, keyId, keySecret, event => {
    diagnosticsService.recordRequest({
      processRole: 'main',
      connectionId: config.id,
      connectionRevision: config.revision,
      operation: event.operation,
      sourceKind: 'sdk',
      status: event.status,
      errorCode: event.errorCode,
      httpStatus: event.httpStatus,
      serviceRequestId: event.serviceRequestId,
      locationAlias: event.locationAlias,
      durationMs: event.durationMs,
    })
    if (event.status === 'failed') {
      diagnosticsService.recordError({
        origin: 'sdk',
        code: event.errorCode || 'S3_SDK_FAILED',
        message: `${event.operation} failed (${event.httpStatus ?? 'network'})`,
      })
    }
  }),
)
const connectionRepository = new ConnectionRepository(createConnectionPersistence(app.getPath('userData')),
  createCredentialCipher(safeStorage), (config, credentials) => browseService.publishConnection(config, credentials),
  undefined, undefined, (connectionId) => {
    browseService.revokeConnection(connectionId)
    s3OpsService.invalidateConnection(connectionId)
    runHandlers?.invalidateConnection(connectionId)
    mountService.onConnectionChanged(connectionId)
  })
const mountService = new MountService({
  userDataDir: app.getPath('userData'),
  resolveConnection: connectionId => browseService.trustedConnection(connectionId),
  resolveRcloneBinary: async () => {
    const resourcesDir = app.isPackaged
      ? process.resourcesPath
      : process.env.DIST
        ? nodePath.resolve(process.env.DIST, '..')
        : nodePath.resolve(__dirname, '../..')
    const ensured = await ensureRcloneBinary({ userDataDir: app.getPath('userData'), resourcesDir })
    return ensured.success && ensured.path ? ensured.path : null
  },
  onChanged: mountId => {
    try { if (win && !win.isDestroyed()) win.webContents.send(MOUNT_IPC.changed, mountId) } catch {}
  },
  onTelemetry: event => {
    diagnosticsService.recordRequest({
      processRole: 'main',
      connectionId: event.connectionId ?? null,
      operation: event.operation,
      sourceKind: 'rc',
      status: event.status,
      errorCode: event.errorCode ?? null,
      durationMs: event.durationMs ?? null,
    })
    if (event.status === 'failed' && event.errorCode) {
      diagnosticsService.recordError({
        origin: 'main',
        code: event.errorCode,
        message: `${event.operation} failed: ${event.errorCode}`,
      })
    }
  },
})
const mainOwner = () => win && !win.isDestroyed() ? win.webContents : null
const mainDocumentUrl = () => process.env.VITE_DEV_SERVER_URL || pathToFileURL(nodePath.join(process.env.DIST!, 'index.html')).href
const bookmarkStore = new BookmarkStore(createBookmarkPersistence(app.getPath('userData')))
const bookmarkHandlers = createBookmarkHandlers(bookmarkStore, mainOwner, mainDocumentUrl())
ipcMain.handle(BOOKMARK_IPC.list, bookmarkHandlers.list)
ipcMain.handle(BOOKMARK_IPC.toggle, bookmarkHandlers.toggle)
ipcMain.handle(BOOKMARK_IPC.remove, bookmarkHandlers.remove)
const baseRemoveConnectionHandler = createRemoveConnectionHandler(connectionRepository, mainOwner, mainDocumentUrl())
ipcMain.handle(CONNECTION_IPC.save, createSaveConnectionHandler(connectionRepository, mainOwner, mainDocumentUrl()))
ipcMain.handle(CONNECTION_IPC.remove, async (event, request) => {
  const res = await baseRemoveConnectionHandler(event, request)
  const connId = typeof (request as { connectionId?: unknown })?.connectionId === 'string'
    ? (request as { connectionId: string }).connectionId
    : ''
  if (connId) {
    try {
      const inTombstone = connectionRepository.listTombstones().some(item => item.connectionId === connId)
      if (!inTombstone) bookmarkStore.purgeForTarget('connection', connId)
    } catch {}
  }
  return res
})
const connectionLifecycleHandlers = createConnectionLifecycleHandlers(
  connectionRepository,
  mainOwner,
  mainDocumentUrl(),
  {
    probeConnection: (config, credentials) =>
      probeS3ConnectionReadOnly(config, credentials.accessKeyId, credentials.accessKeySecret),
    listBuckets: (publicConfig, credentials) =>
      listS3Buckets(publicConfig, credentials.accessKeyId, credentials.accessKeySecret),
    report: event => {
      diagnosticsService.recordRequest({
        processRole: 'main',
        connectionId: event.connectionId ?? null,
        connectionRevision: event.connectionRevision ?? null,
        operation: event.operation,
        sourceKind: 'sdk',
        status: event.status,
        durationMs: event.durationMs ?? null,
        errorCode: event.errorCode ?? null,
      })
    },
  },
)
ipcMain.handle(CONNECTION_IPC.lock, connectionLifecycleHandlers.lock)
ipcMain.handle(CONNECTION_IPC.setLocked, connectionLifecycleHandlers.setLocked)
ipcMain.handle(CONNECTION_IPC.requestChallenge, connectionLifecycleHandlers.requestChallenge)
ipcMain.handle(CONNECTION_IPC.confirmChallenge, connectionLifecycleHandlers.confirmChallenge)
ipcMain.handle(CONNECTION_IPC.cancelChallenge, connectionLifecycleHandlers.cancelChallenge)
ipcMain.handle(CONNECTION_IPC.history, connectionLifecycleHandlers.history)
ipcMain.handle(CONNECTION_IPC.restoreHistory, connectionLifecycleHandlers.restoreHistory)
ipcMain.handle(CONNECTION_IPC.tombstones, connectionLifecycleHandlers.tombstones)
ipcMain.handle(CONNECTION_IPC.restoreTombstone, connectionLifecycleHandlers.restoreTombstone)
ipcMain.handle(CONNECTION_IPC.purgeTombstone, async (event, request) => {
  const res = await connectionLifecycleHandlers.purgeTombstone(event, request)
  const connId = typeof (request as { connectionId?: unknown })?.connectionId === 'string'
    ? (request as { connectionId: string }).connectionId
    : ''
  if (connId) {
    try { bookmarkStore.purgeForTarget('connection', connId) } catch {}
  }
  return res
})
ipcMain.handle(CONNECTION_IPC.previewNameRepair, connectionLifecycleHandlers.previewNameRepair)
ipcMain.handle(CONNECTION_IPC.applyNameRepair, connectionLifecycleHandlers.applyNameRepair)
ipcMain.handle(CONNECTION_IPC.testConnection, connectionLifecycleHandlers.testConnection)
ipcMain.handle(CONNECTION_IPC.clearReviewFlag, connectionLifecycleHandlers.clearReviewFlag)
ipcMain.handle(CONNECTION_IPC.listBuckets, connectionLifecycleHandlers.listBuckets)
ipcMain.handle(CONNECTION_IPC.listGroups, connectionLifecycleHandlers.listGroups)
ipcMain.handle(CONNECTION_IPC.upsertGroup, connectionLifecycleHandlers.upsertGroup)
ipcMain.handle(CONNECTION_IPC.deleteGroup, connectionLifecycleHandlers.deleteGroup)
ipcMain.handle(CONNECTION_IPC.setGroup, connectionLifecycleHandlers.setGroup)
const credentialHandlers = createCredentialHandlers(
  connectionRepository,
  mainOwner,
  mainDocumentUrl(),
  {
    checkDurableRunReference: async (_credentialId, credentialRevisions) => {
      if (!credentialRevisions.length) return false
      if (transferStore) {
        return await transferStore.hasActiveCredentialReference({ actorId: 'desktop', credentialRevisions })
      }
      const dbPath = nodePath.join(app.getPath('userData'), 'workbench-runs.sqlite')
      if (!nodeFs.existsSync(dbPath)) return false
      const { CopyStoreClient } = await import('./storage-workbench/copy-store-client')
      const workerFile = nodePath.join(__dirname, 'copy-store-worker.cjs')
      const probe = new CopyStoreClient(workerFile, dbPath)
      try {
        return await probe.hasActiveCredentialReference({ actorId: 'desktop', credentialRevisions })
      } finally {
        await probe.close()
      }
    },
  },
)
ipcMain.handle(CREDENTIAL_IPC.list, credentialHandlers.list)
ipcMain.handle(CREDENTIAL_IPC.create, credentialHandlers.create)
ipcMain.handle(CREDENTIAL_IPC.rename, credentialHandlers.rename)
ipcMain.handle(CREDENTIAL_IPC.rotate, credentialHandlers.rotate)
ipcMain.handle(CREDENTIAL_IPC.remove, credentialHandlers.remove)

const localRoots = new LocalRootRegistry(createLocalRootPersistence(app.getPath('userData')))
const localRootHandlers = createLocalRootHandlers(localRoots, {
  pick: async () => {
    if (!win || win.isDestroyed()) return null
    const result = await dialog.showOpenDialog(win, {
      title: '选择本地目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
  },
  pickUpload: async (mode) => {
    if (!win || win.isDestroyed()) return null
    const result = await dialog.showOpenDialog(win, {
      title: mode === 'directory' ? '选择待上传文件夹' : '选择待上传文件',
      properties: mode === 'directory' ? ['openDirectory'] : ['openFile', 'multiSelections'],
    })
    return result.canceled || !result.filePaths.length ? null : result.filePaths
  },
  pickDownloadDir: async () => {
    if (!win || win.isDestroyed()) return null
    const result = await dialog.showOpenDialog(win, {
      title: '选择下载保存目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
  },
}, () => win && !win.isDestroyed() ? win.webContents : null,
  process.env.VITE_DEV_SERVER_URL || pathToFileURL(nodePath.join(process.env.DIST!, 'index.html')).href)
ipcMain.handle(LOCAL_ROOT_IPC.list, localRootHandlers.list)
ipcMain.handle(LOCAL_ROOT_IPC.pick, localRootHandlers.pick)
ipcMain.handle(LOCAL_ROOT_IPC.pickUpload, localRootHandlers.pickUpload)
ipcMain.handle(LOCAL_ROOT_IPC.pickDownloadDir, localRootHandlers.pickDownloadDir)
ipcMain.handle(LOCAL_ROOT_IPC.pickDefaultDownloadDir, localRootHandlers.pickDefaultDownloadDir)
ipcMain.handle(LOCAL_ROOT_IPC.setDefaultDownloadDir, localRootHandlers.setDefaultDownloadDir)
ipcMain.handle(LOCAL_ROOT_IPC.authorizeDefaultDownload, localRootHandlers.authorizeDefaultDownload)
ipcMain.handle(LOCAL_ROOT_IPC.authorizePaths, localRootHandlers.authorizePaths)
ipcMain.handle(LOCAL_ROOT_IPC.add, localRootHandlers.add)
ipcMain.handle(LOCAL_ROOT_IPC.remove, async (event, request) => {
  const res = await localRootHandlers.remove(event, request)
  const rootId = typeof (request as { id?: unknown })?.id === 'string'
    ? (request as { id: string }).id
    : ''
  if (res.success && rootId) {
    try { bookmarkStore.purgeForTarget('localRoot', rootId) } catch {}
  }
  return res
})
ipcMain.handle(LOCAL_ROOT_IPC.verify, localRootHandlers.verify)
ipcMain.handle(LOCAL_ROOT_IPC.listEntries, localRootHandlers.listEntries)
ipcMain.handle(LOCAL_ROOT_IPC.resolvePreviewFile, localRootHandlers.resolvePreviewFile)
const s3OpsService = new S3ObjectOperationService(connectionId => browseService.trustedConnection(connectionId))
const s3OpsHandlers = createS3OpsHandlers(
  s3OpsService,
  () => win && !win.isDestroyed() ? win.webContents : null,
  process.env.VITE_DEV_SERVER_URL || pathToFileURL(nodePath.join(process.env.DIST!, 'index.html')).href,
  event => {
    diagnosticsService.recordRequest({
      requestId: event.requestId,
      processRole: 'main',
      connectionId: event.connectionId,
      operation: event.operation,
      sourceKind: 'sdk',
      status: event.status,
      durationMs: event.durationMs,
      errorCode: event.errorCode,
    })
    if (event.status === 'failed' && event.errorCode) {
      diagnosticsService.recordError({
        origin: 'main',
        code: event.errorCode,
        message: `${event.operation} failed: ${event.errorCode}`,
        requestId: event.requestId,
      })
    } else if (
      event.status === 'succeeded' &&
      event.connectionId &&
      event.bucket &&
      (event.operation === 's3ops.createDirectory' ||
        event.operation === 's3ops.executeDelete' ||
        event.operation === 's3ops.renameObject' ||
        event.operation === 's3ops.updateObjectMetadata' ||
        event.operation === 's3ops.putTextObject')
    ) {
      void mountService.notifyS3LocationChanged(event.connectionId, event.bucket, event.prefix || '')
    }
  },
)
ipcMain.handle(S3_OPS_IPC.createDirectory, s3OpsHandlers.createDirectory)
ipcMain.handle(S3_OPS_IPC.previewDelete, s3OpsHandlers.previewDelete)
ipcMain.handle(S3_OPS_IPC.executeDelete, s3OpsHandlers.executeDelete)
ipcMain.handle(S3_OPS_IPC.signReadUrl, s3OpsHandlers.signReadUrl)
ipcMain.handle(S3_OPS_IPC.headObject, s3OpsHandlers.headObject)
ipcMain.handle(S3_OPS_IPC.renameObject, s3OpsHandlers.renameObject)
ipcMain.handle(S3_OPS_IPC.updateObjectMetadata, s3OpsHandlers.updateObjectMetadata)
ipcMain.handle(S3_OPS_IPC.putTextObject, s3OpsHandlers.putTextObject)
const browseHandlers = createBrowseHandlers(browseService, () => win && !win.isDestroyed() ? win.webContents : null,
  process.env.VITE_DEV_SERVER_URL || pathToFileURL(nodePath.join(process.env.DIST!, 'index.html')).href,
  (event) => {
    logger.debug('browse', `browse.request.${event.phase}`, event)
    diagnosticsService.recordRequest({
      requestId: event.requestId,
      processRole: 'main',
      operation: 'browse.list',
      sourceKind: 'ipc',
      status: event.phase === 'started' ? 'started' : event.phase === 'completed' ? 'succeeded' : 'failed',
      durationMs: event.durationMs ?? null,
      errorCode: event.code ?? null,
      locationAlias: event.locationAlias,
    })
    if (event.phase === 'failed' && event.code) {
      diagnosticsService.recordError({
        origin: 'main',
        code: event.code,
        message: `browse.list failed: ${event.code}`,
        requestId: event.requestId,
      })
    }
  })
ipcMain.handle(BROWSE_IPC.connections, (event) => {
  const summaries = browseHandlers.connections(event)
  connectionRepository.assertReady()
  return summaries
})
ipcMain.handle(BROWSE_IPC.open, browseHandlers.open)
ipcMain.handle(BROWSE_IPC.list, browseHandlers.list)
ipcMain.handle(BROWSE_IPC.search, browseHandlers.search)
ipcMain.handle(BROWSE_IPC.cancelSearch, browseHandlers.cancelSearch)
ipcMain.handle(BROWSE_IPC.close, browseHandlers.close)
const diagnosticsHandlers = createDiagnosticsHandlers(
  {
    service: diagnosticsService,
    resolveConnection: connectionId => browseService.trustedConnection(connectionId)?.config ?? null,
  },
  mainOwner,
  mainDocumentUrl(),
)
ipcMain.handle(DIAGNOSTICS_IPC.query, diagnosticsHandlers.query)
ipcMain.handle(DIAGNOSTICS_IPC.subscribe, diagnosticsHandlers.subscribe)
ipcMain.handle(DIAGNOSTICS_IPC.unsubscribe, diagnosticsHandlers.unsubscribe)
ipcMain.handle(DIAGNOSTICS_IPC.getSettings, diagnosticsHandlers.getSettings)
ipcMain.handle(DIAGNOSTICS_IPC.setTimedDebug, diagnosticsHandlers.setTimedDebug)
ipcMain.handle(DIAGNOSTICS_IPC.exportBundle, diagnosticsHandlers.exportBundle)
ipcMain.handle(DIAGNOSTICS_IPC.reportRendererError, diagnosticsHandlers.reportRendererError)
ipcMain.handle(DIAGNOSTICS_IPC.metrics, diagnosticsHandlers.metrics)
ipcMain.handle(DIAGNOSTICS_IPC.quota, diagnosticsHandlers.quota)
const mountHandlers = createMountHandlers(mountService, mainOwner, mainDocumentUrl(), {
  openPath: targetPath => shell.openPath(targetPath),
  pickDirectory: async () => {
    if (!win || win.isDestroyed()) return null
    const result = await dialog.showOpenDialog(win, {
      title: '选择本地挂载目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
  },
})
ipcMain.handle(MOUNT_IPC.list, mountHandlers.list)
ipcMain.handle(MOUNT_IPC.save, mountHandlers.save)
ipcMain.handle(MOUNT_IPC.remove, mountHandlers.remove)
ipcMain.handle(MOUNT_IPC.mount, mountHandlers.mount)
ipcMain.handle(MOUNT_IPC.unmount, mountHandlers.unmount)
ipcMain.handle(MOUNT_IPC.refreshVfs, mountHandlers.refreshVfs)
ipcMain.handle(MOUNT_IPC.openInExplorer, mountHandlers.openInExplorer)
ipcMain.handle(MOUNT_IPC.pickDirectory, mountHandlers.pickDirectory)
ipcMain.handle(MOUNT_IPC.drives, mountHandlers.drives)

let transferRcd: RcdService | null = null
let transferService: CopyService | null = null
let runHandlers: ReturnType<typeof createRunHandlers> | null = null
let taskHandlers: ReturnType<typeof createTaskHandlers> | null = null

function trustedCopyContext(): CopyValidationContext {
  const connections = browseService.connectionsForRenderer().map(config => {
    const trusted = browseService.trustedConnection(config.id)
    if (!trusted) throw new Error('CONNECTION_UNAVAILABLE')
    const canRead = config.enabled
    const canWrite = config.enabled && !config.dataReadOnly
    const grant = config.scopePolicy.kind === 'allAuthorizedBuckets'
      ? [{ bucket: '', prefix: '', read: canRead, write: canWrite }]
      : [{ bucket: config.scopePolicy.bucket,
          prefix: config.scopePolicy.kind === 'prefix' ? config.scopePolicy.prefix : '',
          read: canRead, write: canWrite }]
    return { id: config.id, revision: config.revision, credentialRevision: config.credentialRef.revision,
      storageIdentity: `${config.publicConfig.endpoint}|${config.publicConfig.region}`, grants: grant }
  })
  return localCopyContext('v1.74.1', localRoots.allowedPaths(), connections as never, localRoots.sessionGrantSpecs())
}

async function resolveEndpoints(spec: CopyExecutionSpec): Promise<ReadonlyMap<string, S3EndpointConfig>> {
  const map = new Map<string, S3EndpointConfig>()
  for (const location of [spec.source, spec.destination]) {
    if (location.type !== 's3') continue
    const trusted = browseService.trustedConnection(location.connectionId)
    if (!trusted) throw new Error('CONNECTION_UNAVAILABLE')
    const config = trusted.config
    map.set(config.id, { endpoint: config.publicConfig.endpoint, region: config.publicConfig.region,
      pathStyle: config.publicConfig.pathStyle ?? true,
      ...(config.publicConfig.s3Provider ? { s3Provider: config.publicConfig.s3Provider } : {}),
      ...(config.publicConfig.advancedConfig ? { advancedConfig: config.publicConfig.advancedConfig } : {}),
    })
  }
  return map
}

async function resolveSecrets(spec: CopyExecutionSpec): Promise<ReadonlyMap<string, ResolvedCredential>> {
  const map = new Map<string, ResolvedCredential>()
  for (const location of [spec.source, spec.destination]) {
    if (location.type !== 's3') continue
    const trusted = browseService.trustedConnection(location.connectionId)
    if (!trusted) throw new Error('CONNECTION_UNAVAILABLE')
    map.set(location.credentialRevision, { accessKeyId: trusted.accessKeyId, accessKeySecret: trusted.accessKeySecret })
  }
  return map
}

const runOwner = () => win && !win.isDestroyed() ? win.webContents : null
const runDocument = () => process.env.VITE_DEV_SERVER_URL || pathToFileURL(nodePath.join(process.env.DIST!, 'index.html')).href

async function runWithTransfer<Value>(
  action: () => Promise<{ success: true; value: Value } | { success: false; error: string }>
) {
  try {
    await ensureTransferService()
  } catch {
    return { success: false as const, error: 'CAPABILITY_UNAVAILABLE' }
  }
  return action()
}

ipcMain.handle(RUN_IPC.preview, (event, request) => runWithTransfer(() => runHandlers!.preview(event, request)))
ipcMain.handle(RUN_IPC.previewResume, (event, request) => runWithTransfer(() => runHandlers!.previewResume(event, request)))
ipcMain.handle(RUN_IPC.start, (event, request) => runWithTransfer(() => runHandlers!.start(event, request)))
ipcMain.handle(RUN_IPC.cancel, (event, request) => runWithTransfer(() => runHandlers!.cancel(event, request)))
ipcMain.handle(RUN_IPC.get, (event, request) => runWithTransfer(() => runHandlers!.get(event, request)))
ipcMain.handle(RUN_IPC.list, (event, request) => runWithTransfer(() => runHandlers!.list(event, request)))
ipcMain.handle(RUN_IPC.listLedger, (event, request) => runWithTransfer(() => runHandlers!.listLedger(event, request)))
ipcMain.handle(RUN_IPC.exportLedgerCsv, (event, request) => runWithTransfer(() => runHandlers!.exportLedgerCsv(event, request)))
ipcMain.handle(RUN_IPC.deleteRun, (event, request) => runWithTransfer(() => runHandlers!.deleteRun(event, request)))
ipcMain.handle(RUN_IPC.clearFinishedRuns, (event) => runWithTransfer(() => runHandlers!.clearFinishedRuns(event)))
ipcMain.handle(RUN_IPC.openDestination, (event, request) => runWithTransfer(() => runHandlers!.openDestination(event, request)))
ipcMain.handle(RUN_IPC.exportDiagnostic, (event, request) => runWithTransfer(() => runHandlers!.exportDiagnostic(event, request)))
ipcMain.handle(TASK_IPC.listTasks, (event) => runWithTransfer(() => taskHandlers!.listTasks(event)))
ipcMain.handle(TASK_IPC.saveTask, (event, request) => runWithTransfer(() => taskHandlers!.saveTask(event, request)))
ipcMain.handle(TASK_IPC.deleteTask, (event, request) => runWithTransfer(() => taskHandlers!.deleteTask(event, request)))
ipcMain.handle(TASK_IPC.listPresets, (event) => runWithTransfer(() => taskHandlers!.listPresets(event)))
ipcMain.handle(TASK_IPC.savePreset, (event, request) => runWithTransfer(() => taskHandlers!.savePreset(event, request)))
ipcMain.handle(TASK_IPC.deletePreset, (event, request) => runWithTransfer(() => taskHandlers!.deletePreset(event, request)))
ipcMain.handle(TASK_IPC.prepareRun, (event, request) => runWithTransfer(() => taskHandlers!.prepareRun(event, request)))

let transferReady: Promise<void> | null = null
async function ensureTransferService(): Promise<void> {
  if (transferService) return
  if (!transferReady) {
    transferReady = initializeTransferService().catch(err => {
      transferReady = null
      throw err
    })
  }
  return transferReady
}

async function initializeTransferService(): Promise<void> {
  const resourcesDir = app.isPackaged
    ? process.resourcesPath
    : process.env.DIST
      ? nodePath.resolve(process.env.DIST, '..')
      : nodePath.resolve(__dirname, '../..')
  const binary = await ensureRcloneBinary({
    userDataDir: app.getPath('userData'),
    resourcesDir,
  })
  if (!binary.success || !binary.path) throw new Error('CAPABILITY_UNAVAILABLE')
  logger.info('transfer', 'workbench-rclone.ready', { source: binary.source, path: binary.path })
  transferRcd = new RcdService({ binary: binary.path })
  const { CopyStoreClient } = await import('./storage-workbench/copy-store-client')
  const workerFile = nodePath.join(__dirname, 'copy-store-worker.cjs')
  const store = new CopyStoreClient(workerFile, nodePath.join(app.getPath('userData'), 'workbench-runs.sqlite'))
  await store.recoverInterrupted('desktop').catch(() => {})
  transferStore = store
  transferService = new CopyService({
    actorId: 'desktop', store: store as never, rcd: transferRcd,
    resolveEndpoints, resolveSecrets, makeId: () => randomUUID(),
    report: event => {
      try { if (win && !win.isDestroyed()) win.webContents.send(RUN_IPC.changed, event.runId) } catch {}
      if (event.kind === 'claimed') {
        diagnosticsService.recordRunSample({ runId: event.runId, status: 'queued' })
      } else if (event.kind === 'submitted') {
        diagnosticsService.recordRunSample({ runId: event.runId, status: 'submitted' })
        diagnosticsService.recordRequest({
          processRole: 'rclone',
          runId: event.runId,
          requestId: event.jobId,
          operation: 'rcd.job.submit',
          sourceKind: 'rc',
          status: 'succeeded',
        })
      } else if (event.kind === 'progress') {
        diagnosticsService.recordRunSample({
          runId: event.runId,
          status: 'running',
          stats: event.stats,
          isRetry: event.stats.errors > 0,
        })
      } else if (event.kind === 'finished') {
        diagnosticsService.recordRunSample({ runId: event.runId, status: event.status })
        if ((event.status === 'succeeded' || event.status === 'partial') && event.destination?.type === 's3') {
          void mountService.notifyS3LocationChanged(event.destination.connectionId, event.destination.bucket, event.destination.prefix)
        }
      } else if (event.kind === 'failed') {
        diagnosticsService.recordRunSample({ runId: event.runId, status: 'failed', isFailure: true })
        diagnosticsService.recordError({
          origin: 'rclone',
          code: event.code,
          message: `Transfer run failed: ${event.code}`,
          runId: event.runId,
        })
      }
    },
  })
  runHandlers = createRunHandlers({
    actorId: 'desktop', service: transferService, store: store as never, context: trustedCopyContext,
    appVersion: app.getVersion(),
    openLocalDirectory: async (targetPath) => {
      try {
        if (typeof targetPath !== 'string' || !nodePath.isAbsolute(targetPath)) return false
        const stat = await nodeFs.promises.stat(targetPath)
        if (!stat.isDirectory()) return false
        const openError = await shell.openPath(targetPath)
        return openError === ''
      } catch {
        return false
      }
    },
    report: event => {
      diagnosticsService.recordRequest({
        requestId: event.requestId,
        processRole: 'main',
        runId: event.runId,
        operation: event.operation,
        sourceKind: 'ipc',
        status: event.status,
        durationMs: event.durationMs,
        errorCode: event.errorCode,
      })
      if (event.status === 'failed' && event.errorCode) {
        diagnosticsService.recordError({
          origin: 'main',
          code: event.errorCode,
          message: `${event.operation} failed: ${event.errorCode}`,
          requestId: event.requestId,
          runId: event.runId,
        })
      }
    },
  }, runOwner, runDocument())
  taskHandlers = createTaskHandlers({
    actorId: 'desktop',
    store: store as never,
    context: trustedCopyContext,
    previewAttributed: (event, request, attribution) => runHandlers!.previewAttributed(event, request, attribution),
  }, runOwner, runDocument())
}

let transferStore: CopyStoreClient | null = null
ipcMain.handle(STORAGE_WORKBENCH_IPC.prepareCopy, createCopyPreparationHandler(
  copyPreparationService,
  () => win && !win.isDestroyed() ? win.webContents : null,
  process.env.VITE_DEV_SERVER_URL || pathToFileURL(nodePath.join(process.env.DIST!, 'index.html')).href
))
const BUCKETVIEW_PROTOCOL = 'bucketview';
const supportedBucketViewUriPrefixes = [
  'bucketview://connection-share/',
  'bucketview://open/',
];
let rendererReadyForBucketViewUri = false;
const pendingBucketViewUris: string[] = [];

const getBucketViewUriFromArgs = (args: readonly string[]) => args.find((arg) =>
  typeof arg === 'string' && supportedBucketViewUriPrefixes.some((prefix) => arg.startsWith(prefix)),
);

const queueBucketViewUri = (uri: string | undefined) => {
  if (!uri || !supportedBucketViewUriPrefixes.some((prefix) => uri.startsWith(prefix))) return;
  if (pendingBucketViewUris.includes(uri)) return;
  pendingBucketViewUris.push(uri);
  // A deep link is a credential. Keep only a small in-memory queue and never log it.
  if (pendingBucketViewUris.length > 8) pendingBucketViewUris.shift();
  flushBucketViewUris();
};

const queueBucketViewUriFromArgs = (args: readonly string[]) => queueBucketViewUri(getBucketViewUriFromArgs(args));

const flushBucketViewUris = () => {
  if (!rendererReadyForBucketViewUri || !win || win.isDestroyed()) return;
  const uri = pendingBucketViewUris.shift();
  if (!uri) return;
  win.webContents.send('bucketview-uri', uri);
  // Dispatch one URI per renderer turn so multiple browser requests preserve order.
  setTimeout(flushBucketViewUris, 0);
};

queueBucketViewUriFromArgs(process.argv);

app.on('open-url', (event, url) => {
  event.preventDefault();
  queueBucketViewUri(url);
  if (app.isReady()) void createWindow();
});
const startupStartedAt = performance.now();
const startupElapsedMs = () => Math.round(performance.now() - startupStartedAt);
const logStartup = (stage: string, meta?: Record<string, unknown>) => {
  logger.info('startup', stage, { elapsedMs: startupElapsedMs(), ...meta });
};
// Here, you can also use other preload
const preload = nodePath.join(__dirname, '../preload/index.js')
const url = process.env.VITE_DEV_SERVER_URL
const indexHtml = nodePath.join(process.env.DIST, 'index.html')
const previewHtml = nodePath.join(process.env.DIST, 'preview.html')

const supportedPreviewTypes = new Set<PreviewFileType>([
  'image', 'video', 'audio', 'pdf', 'model', 'office', 'text',
])

const getPreviewBackgroundColor = (payload: Pick<PreviewWindowPayload, 'theme' | 'themeTokens'>) => {
  const themedBackground = payload.themeTokens?.colorBgLayout
  return typeof themedBackground === 'string' && /^#[0-9a-fA-F]{6}$/.test(themedBackground)
    ? themedBackground
    : payload.theme === 'dark' ? '#0b1016' : '#f1f5f9'
}

const normalizeTitleBarColor = (value: unknown, fallback: string) => {
  if (typeof value !== 'string') return fallback
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value
  const shortHex = value.match(/^#([0-9a-fA-F]{3})$/)
  if (!shortHex) return fallback
  return `#${shortHex[1].split('').map(char => `${char}${char}`).join('')}`
}

const getPreviewTitleBarOverlay = (payload: Pick<PreviewWindowPayload, 'theme' | 'themeTokens'>) => ({
  color: normalizeTitleBarColor(
    payload.themeTokens?.colorBgContainer,
    payload.theme === 'dark' ? '#141414' : '#ffffff',
  ),
  symbolColor: payload.theme === 'dark' ? '#f0f0f0' : '#262626',
  height: 32,
})

const isValidPreviewThemeUpdate = (update: unknown): update is PreviewThemeUpdate => {
  if (!update || typeof update !== 'object') return false
  const candidate = update as Partial<PreviewThemeUpdate>
  return (candidate.theme === 'light' || candidate.theme === 'dark')
    && !!candidate.themeTokens
    && typeof candidate.themeTokens === 'object'
    && typeof candidate.themeTokens.colorPrimary === 'string'
    && typeof candidate.themeTokens.colorBgLayout === 'string'
    && typeof candidate.themeTokens.colorBgContainer === 'string'
    && typeof candidate.themeTokens.colorText === 'string'
}

const isValidPreviewPayload = (payload: unknown): payload is PreviewWindowPayload => {
  if (!payload || typeof payload !== 'object') return false
  const candidate = payload as Partial<PreviewWindowPayload>
  return typeof candidate.id === 'string'
    && candidate.id.length > 0
    && typeof candidate.title === 'string'
    && typeof candidate.url === 'string'
    && typeof candidate.fileExtension === 'string'
    && (candidate.theme === 'light' || candidate.theme === 'dark')
    && isValidPreviewThemeUpdate({ theme: candidate.theme, themeTokens: candidate.themeTokens })
    && typeof candidate.fileType === 'string'
    && supportedPreviewTypes.has(candidate.fileType as PreviewFileType)
}

const sendPreviewPayload = () => {
  if (!previewWin || previewWin.isDestroyed() || !previewPayload) return
  previewWin.webContents.send(PREVIEW_IPC.data, previewPayload)
}

const createOrUpdatePreviewWindow = async (payload: PreviewWindowPayload, ownerWebContents: WebContents) => {
  previewPayload = payload
  previewOwnerWebContents = ownerWebContents
  previewTextDirty = false
  previewCloseConfirmed = false

  if (previewWin && !previewWin.isDestroyed()) {
    previewWin.setTitle(payload.title || '文件预览')
    previewWin.setBackgroundColor(getPreviewBackgroundColor(payload))
    if (!Platform.macos()) {
      previewWin.setTitleBarOverlay(getPreviewTitleBarOverlay(payload))
    }
    if (previewWin.isMinimized()) previewWin.restore()
    previewWin.show()
    previewWin.focus()
    sendPreviewPayload()
    return
  }

  const ownerWindow = BrowserWindow.fromWebContents(ownerWebContents)
  const display = ownerWindow
    ? screen.getDisplayMatching(ownerWindow.getBounds())
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const previewWidth = Math.min(1200, Math.max(640, display.workArea.width - 80))
  const previewHeight = Math.min(820, Math.max(420, display.workArea.height - 80))

  const target = new BrowserWindow({
    title: payload.title || '文件预览',
    ...(Platform.macos()
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 12, y: 8 },
        }
      : {
          icon: nodePath.join(process.env.PUBLIC, 'favicon.ico'),
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: getPreviewTitleBarOverlay(payload),
        }),
    show: false,
    x: display.workArea.x + Math.round((display.workArea.width - previewWidth) / 2),
    y: display.workArea.y + Math.round((display.workArea.height - previewHeight) / 2),
    width: previewWidth,
    height: previewHeight,
    minWidth: Math.min(720, previewWidth),
    minHeight: Math.min(480, previewHeight),
    autoHideMenuBar: true,
    backgroundColor: getPreviewBackgroundColor(payload),
    webPreferences: {
      preload,
      webSecurity: false,
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true,
    },
  })
  previewWin = target
  remoteMain.enable(target.webContents)

  target.once('ready-to-show', () => {
    if (!target.isDestroyed()) target.show()
  })
  target.on('close', (event) => {
    if (previewWin !== target || previewCloseConfirmed || !previewTextDirty) return
    event.preventDefault()
    target.webContents.send(PREVIEW_IPC.closeRequested)
  })
  target.on('closed', () => {
    if (previewWin === target) {
      previewWin = null
      previewPayload = null
      previewOwnerWebContents = null
      previewTextDirty = false
      previewCloseConfirmed = false
    }
  })
  target.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (targetUrl.startsWith('https:')) shell.openExternal(targetUrl)
    return { action: 'deny' }
  })

  try {
    if (process.env.VITE_DEV_SERVER_URL) {
      await target.loadURL(new URL('preview.html', url!).toString())
    } else {
      await target.loadFile(previewHtml)
    }
    sendPreviewPayload()
  } catch (error) {
    if (!target.isDestroyed()) target.destroy()
    throw error
  }
}

try { ipcMain.removeHandler(PREVIEW_IPC.open); } catch {}
ipcMain.handle(PREVIEW_IPC.open, async (event, payload: unknown): Promise<PreviewWindowOpenResult> => {
  if (!isValidPreviewPayload(payload)) {
    return { success: false, error: '预览参数无效' }
  }

  try {
    await createOrUpdatePreviewWindow(payload, event.sender)
    return { success: true }
  } catch (error) {
    console.error('[preview] Failed to open preview window:', error)
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
})

ipcMain.on(PREVIEW_IPC.ready, (event) => {
  if (previewWin && event.sender === previewWin.webContents) sendPreviewPayload()
})

ipcMain.on(PREVIEW_IPC.updateTheme, (event, update: unknown) => {
  if (!previewWin || previewWin.isDestroyed() || !previewPayload) return
  if (!previewOwnerWebContents || event.sender !== previewOwnerWebContents) return
  if (!isValidPreviewThemeUpdate(update)) return

  previewPayload = { ...previewPayload, ...update }
  previewWin.setBackgroundColor(getPreviewBackgroundColor(previewPayload))
  if (!Platform.macos()) {
    previewWin.setTitleBarOverlay(getPreviewTitleBarOverlay(previewPayload))
  }
  sendPreviewPayload()
})

ipcMain.on(PREVIEW_IPC.setTextDirty, (event, dirty: unknown) => {
  if (!previewWin || previewWin.isDestroyed() || event.sender !== previewWin.webContents) return
  previewTextDirty = dirty === true
})

ipcMain.on(PREVIEW_IPC.confirmClose, (event) => {
  if (!previewWin || previewWin.isDestroyed() || event.sender !== previewWin.webContents) return
  previewCloseConfirmed = true
  previewTextDirty = false
  previewWin.close()
})

ipcMain.on(PREVIEW_IPC.saveText, (event, request: PreviewTextSaveRequest) => {
  if (!previewWin || event.sender !== previewWin.webContents) return
  if (!previewPayload || request?.previewId !== previewPayload.id) return
  if (!previewOwnerWebContents || previewOwnerWebContents.isDestroyed()) return
  previewOwnerWebContents.send(PREVIEW_IPC.saveText, request)
})

ipcMain.on(PREVIEW_IPC.saveTextResult, (event, result: PreviewTextSaveResult) => {
  if (!previewOwnerWebContents || event.sender !== previewOwnerWebContents) return
  if (!previewWin || previewWin.isDestroyed() || !previewPayload || result?.previewId !== previewPayload.id) return
  if (result.success) previewTextDirty = false
  previewWin.webContents.send(PREVIEW_IPC.saveTextResult, result)
})

ipcMain.on(PREVIEW_IPC.requestDownload, (event, request: PreviewDownloadRequest) => {
  if (!previewWin || event.sender !== previewWin.webContents) return
  if (!previewPayload || request?.previewId !== previewPayload.id) return
  if (!previewOwnerWebContents || previewOwnerWebContents.isDestroyed()) return
  previewOwnerWebContents.send(PREVIEW_IPC.requestDownload, request)
})

const cleanup = () => {
  if (previewWin && !previewWin.isDestroyed()) {
    previewWin.destroy()
    previewWin = null
  }
  if (tray) {
    tray.destroy()
    tray = null
  }
}
process.on('exit', cleanup)
process.on('SIGINT', () => { cleanup(); process.exit(0) })
process.on('SIGTERM', () => { cleanup(); process.exit(0) })

const MIN_WIN_WIDTH = 840, MIN_WIN_HEIGHT = 540;
type AppThemeMode = 'light' | 'dark';
const getMainBackgroundColor = (mode: AppThemeMode) => (mode === 'dark' ? '#181d25' : '#f1f3f6');
const getMainTitleBarOverlay = (mode: AppThemeMode) => ({
  color: 'rgba(0,0,0,0)',
  symbolColor: mode === 'dark' ? '#9aa9bb' : '#64748b',
  height: 32,
});
const readPersistedThemeMode = (): AppThemeMode => {
  try {
    const store = new Store();
    return store.get('app.themeMode') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
};

async function createWindow() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return
  }
  logStartup('create-window');
  const primaryWorkArea = screen.getPrimaryDisplay().workAreaSize;
  const initialWinWidth = Math.min(1240, Math.max(MIN_WIN_WIDTH, primaryWorkArea.width - 80));
  const initialWinHeight = Math.min(800, Math.max(MIN_WIN_HEIGHT, primaryWorkArea.height - 80));
  const initialThemeMode = readPersistedThemeMode();

  win = new BrowserWindow({
    title: 'BucketView',
    ...(Platform.macos()
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 12, y: 8 },
        }
      : {
          icon: nodePath.join(process.env.PUBLIC, 'favicon.ico'),
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: getMainTitleBarOverlay(initialThemeMode),
        }),
    show: false,
    backgroundColor: getMainBackgroundColor(initialThemeMode),
    width: initialWinWidth,
    height: initialWinHeight,
    minWidth: MIN_WIN_WIDTH,
    minHeight: MIN_WIN_HEIGHT,
    resizable: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      webSecurity: false,
      sandbox: false,
      nodeIntegration: true,
      contextIsolation: true,
    },
  })
  const browseOwnerId = win.webContents.id
  win.webContents.on('did-start-navigation', () => {
    browseService.closeOwner(browseOwnerId)
    connectionRepository.clearAuthorizationsForWindow(browseOwnerId)
    diagnosticsService.unsubscribe(browseOwnerId)
  })
  win.webContents.on('destroyed', () => {
    browseService.closeOwner(browseOwnerId)
    connectionRepository.clearAuthorizationsForWindow(browseOwnerId)
    diagnosticsService.unsubscribe(browseOwnerId)
  })
  rendererReadyForBucketViewUri = false;
  remoteMain.enable(win.webContents);
  let mainWindowShown = false;

  // 关闭窗口提示
  let isQuitting = false;
  win.on('close', e => {
    if (isQuitting || forceQuit) return;

    e.preventDefault();  // 阻止默认关闭行为，发送给前端处理
    if (BrowserWindow.getAllWindows().length === 0) return;

    win.webContents.send('request-app-close');
  });

  ipcMain.once('confirm-app-close', () => {
    isQuitting = true;
    if (previewWin && !previewWin.isDestroyed()) previewWin.destroy();
    win?.destroy();
  });

  const hideMainWindow = () => {
    if (!win || win.isDestroyed()) return;
    if (win.isFullScreen()) win.setFullScreen(false);
    win.hide();
  };
  ipcMain.removeAllListeners('hide-app-window');
  ipcMain.on('hide-app-window', hideMainWindow);
  // 兼容升级前已加载的渲染进程，旧的最小化指令也按隐藏处理。
  ipcMain.removeAllListeners('minimize-app-window');
  ipcMain.on('minimize-app-window', hideMainWindow);

  // Transfer concurrency preference (used by preload transfer queue on next app start /
  // and exposed for future live reconfiguration).
  ipcMain.removeAllListeners('renderer-error');
  ipcMain.on('renderer-error', (_event, payload: any) => {
    logger.error('renderer', payload?.info || 'renderer-error', payload);
    diagnosticsService.recordError({
      origin: 'renderer',
      code: typeof payload?.info === 'string' && payload.info ? payload.info : 'RENDERER_ERROR',
      message: typeof payload?.message === 'string' ? payload.message : 'Renderer error',
      stack: typeof payload?.stack === 'string' ? payload.stack : null,
    });
  });

  // ── 收集业务日志（传输、挂载、网络） ──
  ipcMain.removeAllListeners('app-log');
  ipcMain.on('app-log', (_event, payload: { level: 'debug' | 'info' | 'warn' | 'error'; scope: string; message: string; meta?: any }) => {
    if (!payload) return;
    const { level = 'info', scope = 'app', message = '', meta } = payload;
    if (level === 'error') logger.error(scope, message, meta);
    else if (level === 'warn') logger.warn(scope, message, meta);
    else if (level === 'debug') logger.debug(scope, message, meta);
    else logger.info(scope, message, meta);
  });

  try { ipcMain.removeHandler('app-get-log-path'); } catch {}
  ipcMain.handle('app-get-log-path', () => {
    return {
      file: logger.getLogFilePath(),
      directory: logger.getLogDirectory(),
    };
  });
  try { ipcMain.removeHandler('app-open-log-dir'); } catch {}
  ipcMain.handle('app-open-log-dir', async () => {
    const dir = logger.getLogDirectory();
    if (!dir) return { success: false, message: '日志目录不可用' };
    const err = await shell.openPath(dir);
    return err ? { success: false, message: err } : { success: true };
  });

  try { ipcMain.removeHandler('app-read-logs'); } catch {}
  ipcMain.handle('app-read-logs', (_event, limit?: number) => {
    return logger.readRecentLogs(limit || 300);
  });

  // ── 统一插件系统 (PluginManager) IPC 通道 ──
  try { ipcMain.removeHandler('plugin-get-all'); } catch {}
  ipcMain.handle('plugin-get-all', async () => {
    return pluginManager.getPlugins();
  });

  try { ipcMain.removeHandler('plugin-update-config'); } catch {}
  ipcMain.handle('plugin-update-config', async (_event, payload: { id: any; updates: any }) => {
    return pluginManager.updatePluginConfig(payload.id, payload.updates);
  });

  try { ipcMain.removeHandler('plugin-ensure-rclone'); } catch {}
  ipcMain.handle('plugin-ensure-rclone', async (_event, preferredPath?: string) => {
    return pluginManager.ensureRclone(preferredPath);
  });

  try { ipcMain.removeHandler('plugin-ensure-winfsp'); } catch {}
  ipcMain.handle('plugin-ensure-winfsp', async () => {
    return pluginManager.ensureWinFsp();
  });

  try { ipcMain.removeHandler('plugin-ensure-mpv'); } catch {}
  ipcMain.handle('plugin-ensure-mpv', async () => {
    return pluginManager.ensureMpv();
  });

  try { ipcMain.removeHandler('mpv-check-available'); } catch {}
  ipcMain.handle('mpv-check-available', async () => {
    const meta = await pluginManager.getMpvMeta();
    return { available: meta.enabled && meta.status === 'ready', path: meta.executablePath, meta };
  });

  try { ipcMain.removeHandler('mpv-play'); } catch {}
  ipcMain.handle('mpv-play', async (_event, payload: { url: string; title?: string; [key: string]: any }) => {
    // 若未显式指定窗口位置，默认居中限制在当前主应用窗口范围内
    if (!payload.geometry && !payload.bounds && win && !win.isDestroyed()) {
      const winBounds = win.getBounds();
      const targetWidth = Math.min(Math.round(winBounds.width * 0.85), 1280);
      const targetHeight = Math.min(Math.round(winBounds.height * 0.85), 720);
      const targetX = Math.round(winBounds.x + (winBounds.width - targetWidth) / 2);
      const targetY = Math.round(winBounds.y + (winBounds.height - targetHeight) / 2);
      payload.bounds = {
        x: targetX,
        y: targetY,
        width: targetWidth,
        height: targetHeight,
      };
    }
    return pluginManager.playMpv(payload);
  });

  ipcMain.removeAllListeners('set-transfer-concurrency');
  ipcMain.on('set-transfer-concurrency', (_event, value: unknown) => {
    const n = Math.max(1, Math.min(8, Math.floor(Number(value) || 3)));
    try {
      const store = new Store();
      store.set('app.transferConcurrency', n);
      process.env.BUCKETVIEW_TRANSFER_CONCURRENCY = String(n);
      logger.info('transfer', 'concurrency updated', { concurrency: n });
    } catch (error) {
      logger.warn('transfer', 'failed to persist concurrency', error);
    }
  });
  try {
    const store = new Store();
    const saved = Number(store.get('app.transferConcurrency', 3));
    if (Number.isFinite(saved) && saved >= 1) {
      process.env.BUCKETVIEW_TRANSFER_CONCURRENCY = String(Math.min(8, Math.floor(saved)));
    }
  } catch {}

  ipcMain.removeAllListeners('updater-check');
  ipcMain.on('updater-check', () => {
    void handlerUpdater.check(win.webContents, undefined, true);
  });

  ipcMain.removeAllListeners('updater-download');
  ipcMain.on('updater-download', () => {
    void handlerUpdater.download(win.webContents);
  });

  ipcMain.removeAllListeners('updater-install');
  ipcMain.on('updater-install', async () => {
    try {
      const state = await handlerUpdater.installDownloaded(win.webContents);
      if (!state) return;

      // Installer needs the app fully exited so package files are not locked.
      forceQuit = true;
      isQuitting = true;
      try { win.removeAllListeners('close'); } catch {}
      try {
        if (previewWin && !previewWin.isDestroyed()) {
          previewWin.removeAllListeners('close');
          previewWin.destroy();
        }
      } catch {}
      try {
        if (tray) {
          tray.destroy();
          tray = null as any;
        }
      } catch {}
      try {
        if (win && !win.isDestroyed()) {
          win.destroy();
        }
      } catch {}
      // Force process exit; app.quit() can hang on Windows with open native modules / tray.
      setTimeout(() => {
        try { app.exit(0); } catch { process.exit(0); }
      }, 200);
    } catch (error) {
      logger.error('updater', 'install handler failed', error);
    }
  });

  let startupUpdateScheduled = false;
  const scheduleStartupUpdateCheck = () => {
    if (startupUpdateScheduled || !win || win.isDestroyed()) return;
    startupUpdateScheduled = true;
    // Defer update check until UI is interactive to reduce startup jank.
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      void handlerUpdater.check(win.webContents).catch((error) => {
        logger.warn('updater', 'startup check failed', error);
      });
    }, 5000);
  };

  ipcMain.removeAllListeners('set-theme-mode');
  ipcMain.on('set-theme-mode', (_event, mode: unknown) => {
    const next: AppThemeMode = mode === 'dark' ? 'dark' : 'light';
    try {
      const store = new Store();
      store.set('app.themeMode', next);
    } catch (error) {
      logger.warn('main', 'failed to persist themeMode', error);
    }
    if (win && !win.isDestroyed()) {
      win.setBackgroundColor(getMainBackgroundColor(next));
      if (!Platform.macos()) {
        win.setTitleBarOverlay(getMainTitleBarOverlay(next));
      }
    }
  });

  const showMainWindowAndCheckUpdate = async () => {
    if (mainWindowShown || !win || win.isDestroyed()) return;
    mainWindowShown = true;
    logStartup('main-window-shown');
    win.show();
    scheduleStartupUpdateCheck();
  };

  ipcMain.once('removeLoading', async () => {
    logStartup('renderer-first-render');
    await showMainWindowAndCheckUpdate();
  });

  win.once('ready-to-show', () => {
    logStartup('main-ready-to-show');
    void showMainWindowAndCheckUpdate();
  });
  win.webContents.once('dom-ready', () => logStartup('main-dom-ready'));
  win.webContents.once('did-finish-load', () => logStartup('main-load-finished'));
  ipcMain.removeAllListeners('startup-stage');
  ipcMain.on('startup-stage', (_event, stage: unknown) => {
    if (typeof stage === 'string') logStartup(stage);
  });
  ipcMain.removeAllListeners('bucketview-uri-ready');
  ipcMain.on('bucketview-uri-ready', (event) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    rendererReadyForBucketViewUri = true;
    flushBucketViewUris();
  });

  if (process.env.VITE_DEV_SERVER_URL) { // electron-vite-vue#298
    win.loadURL(url)
    // Open devTool if the app is not packaged
    win.webContents.openDevTools()
  } else {
    win.loadFile(indexHtml)
  }

  // // Test actively push message to the Electron-Renderer
  // win.webContents.on('did-finish-load', () => {
  //   win?.webContents.send('main-process-message', new Date().toLocaleString())
  // })

  // Make all links open with the browser, not with the application
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url)
    return { action: 'deny' }
  })
  // win.webContents.on('will-navigate', (event, url) => { }) #344
}

app.whenReady().then(async () => {
  if (!gotTheLock) return;
  try { connectionRepository.initialize() }
  catch { logger.error('connections', 'CONNECTION_STORE_UNAVAILABLE') }
  try { localRoots.initialize() }
  catch { logger.error('local-roots', 'LOCAL_ROOT_STORE_UNAVAILABLE') }
  try { mountService.initialize() }
  catch { logger.error('mount', 'MOUNT_STORE_UNAVAILABLE') }
  if (cdpEnabled) {
    logger.warn('cdp', 'Local CDP enabled. Local clients can control this application.');
    void waitForCdpDiscovery(app.getPath('userData')).then(endpoint => {
      logger.info('cdp', 'CDP endpoint ready', endpoint);
    }).catch(error => {
      logger.error('cdp', 'CDP endpoint unavailable', { message: String(error) });
    });
  }
  logStartup('app-ready');
  if (Platform.macos()) {
    const macAppMenu = Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about', label: `关于 ${app.name}` },
          { type: 'separator' },
          { role: 'services', label: '服务' },
          { type: 'separator' },
          { role: 'hide', label: `隐藏 ${app.name}` },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { role: 'quit', label: `退出 ${app.name}` },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '复制' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' },
        ],
      },
      {
        label: '视图',
        submenu: [
          ...(!app.isPackaged || cdpEnabled
            ? [
                { role: 'reload' as const, label: '重新加载' },
                { role: 'toggleDevTools' as const, label: '开发者工具' },
                { type: 'separator' as const },
              ]
            : []),
          { role: 'togglefullscreen', label: '切换全屏' },
        ],
      },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { type: 'separator' },
          { role: 'front', label: '前置全部窗口' },
          { role: 'close', label: '关闭窗口' },
        ],
      },
    ]);
    Menu.setApplicationMenu(macAppMenu);
  }
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(BUCKETVIEW_PROTOCOL, process.execPath, [nodePath.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(BUCKETVIEW_PROTOCOL);
  }

  const loginItemSettings = app.getLoginItemSettings();
  const startedHidden = process.argv.includes('--openAsHidden') ||
    (Platform.macos() && loginItemSettings.wasOpenedAsHidden);
  const shouldOpenWindow = !startedHidden || pendingBucketViewUris.length > 0;

  if (shouldOpenWindow) {
    await createWindow();
  }

  try {
    tray = new Tray(nativeImage.createFromPath(nodePath.join(process.env.PUBLIC, "tray-icon.png")).resize({ width: 16, height: 16, quality: 'best' }));
  } catch (err) {
    console.error('[main] Failed to create tray:', err);
  }
  const loginItemName = 'BucketView';
  const loginItemPath = process.execPath;
  const loginItemArgs = app.isPackaged
    ? ["--openAsHidden"]
    : [app.getAppPath(), "--openAsHidden"];
  const windowsRunKey = Platform.windows()
    ? new Registry({
        hive: Registry.HKCU,
        key: '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
      })
    : null;

  const readOpenAtLogin = async (): Promise<boolean> => {
    if (!Platform.windows() || !windowsRunKey) {
      return app.getLoginItemSettings({ path: loginItemPath, args: loginItemArgs }).openAtLogin;
    }

    return new Promise<boolean>((resolve) => {
      windowsRunKey.get(loginItemName, (error: any, item: any) => {
        if (error || !item?.value) {
          resolve(false);
          return;
        }
        const command = String(item.value).toLowerCase();
        resolve(
          command.includes(loginItemPath.toLowerCase()) &&
          command.includes('--openashidden')
        );
      });
    });
  };

  const writeOpenAtLogin = async (enabled: boolean): Promise<boolean> => {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      name: loginItemName,
      path: loginItemPath,
      args: loginItemArgs,
      openAsHidden: true,
    });

    // 回读系统实际状态，避免菜单显示已切换但注册表未真正写入。
    await new Promise(resolve => setTimeout(resolve, 80));
    return readOpenAtLogin();
  };

  let openAtLogin = await readOpenAtLogin();
  // 原生 checkbox 会让 Windows 为整个菜单预留一列勾选区，造成明显左侧空白。
  // 改用普通状态菜单项，并在切换后重建菜单。
  openAtLogin = Boolean(openAtLogin);
  const rebuildTrayMenu = () => {
    const trayMenu = Menu.buildFromTemplate([
      {
        label: `开机启动：${openAtLogin ? '已开启' : '已关闭'}`,
        click: async () => {
          const requestedState = !openAtLogin;
          try {
            const actualState = await writeOpenAtLogin(requestedState);
            if (actualState !== requestedState) {
              throw new Error('系统未保存开机启动设置');
            }
            openAtLogin = actualState;
            rebuildTrayMenu();
            if (Notification.isSupported()) {
              new Notification({
                title: 'BucketView',
                body: openAtLogin ? '已开启开机自动启动' : '已关闭开机自动启动',
              }).show();
            }
          } catch (error) {
            openAtLogin = await readOpenAtLogin();
            rebuildTrayMenu();
            console.error('[main] Failed to update open-at-login setting:', error);
            if (Notification.isSupported()) {
              new Notification({
                title: 'BucketView',
                body: '开机启动设置失败，请检查系统权限后重试',
              }).show();
            }
          }
        }
      },
      { type: 'separator' },
      {
        label: '显示窗口',
        click: () => {
          void createWindow();
        }
      },
      { type: 'separator' },
      {
        label: '退出程序',
        click: () => {
          app.quit();
        }
      }
    ]);
    tray?.setContextMenu(trayMenu);
  };

  rebuildTrayMenu();
  tray?.setToolTip('BucketView');
  tray?.on('click', () => {
    void createWindow();
  });

  if (shouldOpenWindow) {
    return;
  }

  // 自动挂载（按需下载 rclone）
  const store = new Store();
  const targets = store.get("app.openAtLogin.targets", {}) as { [key: string]: { connection: Connection, mountTarget: MountTarget } };
  const preferredFuseBin = store.get(`app.openAtLogin.fuseBin`, "") as string;
  let resourcesDir = nodePath.dirname(app.getAppPath());
  if (process.env.VITE_DEV_SERVER_URL) {
    resourcesDir = app.getAppPath();
  }
  const ensure = await ensureRcloneBinary({
    userDataDir: app.getPath('userData'),
    resourcesDir,
    preferredPath: preferredFuseBin,
  });
  if (!ensure.success) {
    console.error('[auto-mount] rclone unavailable:', ensure.message || 'unknown error');
    return;
  }
  const fuseBinPath = ensure.path || '';
  if (!fuseBinPath) {
    console.error('[auto-mount] rclone path missing');
    return;
  }
  store.set('app.openAtLogin.fuseBin', fuseBinPath);
  const keys = Object.keys(targets);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const { connection, mountTarget } = targets[key];
    if (!connection || !mountTarget) continue;
    const resp = await Fuse.mount(connection, mountTarget, fuseBinPath);
    if (!resp.success) {
      logger.warn('mount', 'auto-mount failed', { targetId: key, message: resp.desc || 'unknown error' });
    }
  }
})

let shutdownStarted = false;
app.on('before-quit', (event) => {
  // 系统退出、托盘退出和更新安装属于真正退出，不再触发标题栏关闭策略。
  forceQuit = true;
  if (shutdownStarted) return;
  shutdownStarted = true;
  event.preventDefault();
  transferService?.stopAll()
  transferRcd?.dispose()
  diagnosticsService.dispose()
  void transferStore?.close()
  cleanup();
  void (async () => {
    const shutdownStore = new Store();
    const runtimeTargets = shutdownStore.get('app.runtime.mounts', {}) as { [key: string]: { connection: Connection; mountTarget: MountTarget } };
    const autoTargets = shutdownStore.get('app.openAtLogin.targets', {}) as { [key: string]: { connection: Connection; mountTarget: MountTarget } };
    const targets = new Map<string, { connection: Connection; mountTarget: MountTarget }>();
    for (const entry of [...Object.values(runtimeTargets), ...Object.values(autoTargets)]) {
      if (entry?.mountTarget?.id && entry.connection) targets.set(entry.mountTarget.id, entry);
    }
    for (const { connection, mountTarget } of targets.values()) {
      if (!connection || !mountTarget) continue;
      try {
        await Fuse.umount(connection, mountTarget);
      } catch (error: any) {
        logger.warn('mount', 'shutdown unmount failed', { targetId: mountTarget.id, message: error?.message || String(error) });
      }
    }
    try { await mountService.shutdown() } catch {}
    app.quit();
  })();
});

app.on('window-all-closed', () => {
  win = null
  previewWin = null
  previewPayload = null
  previewOwnerWebContents = null
  previewTextDirty = false
  previewCloseConfirmed = false
  rendererReadyForBucketViewUri = false
  if (process.platform !== 'darwin' || forceQuit) {
    app.quit()
  }
})

app.on('second-instance', (_event, commandLine) => {
  queueBucketViewUriFromArgs(commandLine)
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  } else {
    void createWindow()
  }
})

app.on('activate', () => {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  } else {
    createWindow()
  }
})
