import { contextBridge, clipboard, FileFilter, ipcRenderer, IpcRendererEvent, webUtils } from 'electron';
import { PREVIEW_IPC } from '../common/preview';
import { STORAGE_WORKBENCH_IPC, type StorageWorkbenchBridge } from '../common/storage-workbench/ipc';
import { BROWSE_IPC, type BrowseBridge } from '../common/storage-workbench/browse-ipc';
import { BOOKMARK_IPC, type BookmarkBridge } from '../common/storage-workbench/bookmark-ipc';
import { CONNECTION_IPC, CREDENTIAL_IPC, type ConnectionBridge, type CredentialBridge } from '../common/storage-workbench/connection-ipc';
import { RUN_IPC, type RunBridge } from '../common/storage-workbench/run-ipc';
import { TASK_IPC, type TaskBridge } from '../common/storage-workbench/task-ipc';
import { LOCAL_ROOT_IPC, type LocalRootBridge } from '../common/storage-workbench/local-root-ipc';
import { S3_OPS_IPC, type S3OpsBridge } from '../common/storage-workbench/s3-ops-ipc';
import { DIAGNOSTICS_IPC, type DiagnosticPushBatch, type DiagnosticsBridge } from '../common/storage-workbench/diagnostics-ipc';
import { MOUNT_IPC, type MountBridge } from '../common/storage-workbench/mount-ipc';
import type { PreviewDownloadRequest, PreviewTextSaveRequest, PreviewTextSaveResult, PreviewThemeUpdate, PreviewWindowPayload } from '../common/preview';
import {
  Storage,
  Connection,
  MountTarget,
  DeleteObjectResponse,
  CreateDirectoryResponse,
  TransferObjectOption,
  ProgressCallback,
  ListObjectsResponse,
  ListObjectsOptions,
  CancelFunction,
  SignObjectResponse,
  FuseMountResponse,
  FuseUmountResponse,
  UpdaterResponse,
  TransferFile,
  HeadObjectResponse,
} from './types';
import { S3Storage } from './storage/s3';
import { ReadOnlyBrowserSessions } from './storage/read-only-browser';
import { randomUUID } from 'node:crypto';
import { Transfer, markCancel, clearCancel } from './storage/transfer';
import { trafficMonitor } from './storage/trafficMonitor';
import { app, dialog, getCurrentWebContents, shell } from '@electron/remote';
import nodePath from 'node:path';
import { Fuse } from './storage/fuse';
import { getKernel32LogicalDrivesBitmask } from './drivelist/win32';
import nodeOs from 'node:os';

// 压制 AWS SDK 在内部 Node 运行时下的维护通知
try {
  process.env.AWS_SDK_JS_SUPPRESS_MAINTENANCE_MODE_MESSAGE = '1';
} catch {}

import { Platform } from '../common';
import { ensureRcloneBinary, managedRclonePath, bundledRclonePath } from '../common/rclone-bin'
import { decryptSecret as decryptSecretValue, encryptSecret as encryptSecretValue } from '../common/secret-crypto';
import { createConnectionShare, parseConnectionShare, parseTemporaryAccess } from '../common/connection-share';
import fse from 'fs-extra';
import { EventEmitter } from 'events';

const deepLoopTraversal = async (
  directory: string,
  filePathArr: TransferFile[],
  rootDirectory: string,
  prefix: string
) => {
  const filesList = await fse.readdir(directory);
  for (let i = 0, len = filesList.length; i < len; i++) {
    const filename = filesList[i];
    const filePath = nodePath.join(directory, filename);
    const stats = await fse.stat(filePath);
    if (stats.isDirectory()) {
      await deepLoopTraversal(filePath, filePathArr, rootDirectory, prefix);
    } else {
      const isFile = stats.isFile();
      isFile &&
        filePathArr.push({
          name: filePath,
          prefix: [prefix, nodePath.dirname(filePath).replace(rootDirectory, '').split(nodePath.sep).join('/')].filter(Boolean).join('/'),
          size: stats.size,
          lastModified: stats.mtimeMs,
        });
    }
  }
};

let minioInstance: S3Storage | null = null;
const getMinio = (): S3Storage => {
  if (!minioInstance) minioInstance = new S3Storage();
  return minioInstance;
};

let readOnlyBrowsersInstance: ReadOnlyBrowserSessions | null = null;
const getReadOnlyBrowsers = (): ReadOnlyBrowserSessions => {
  if (!readOnlyBrowsersInstance) {
    readOnlyBrowsersInstance = new ReadOnlyBrowserSessions(() => new S3Storage(), randomUUID);
  }
  return readOnlyBrowsersInstance;
};

const getStorage = (key: string): Storage | undefined => (key === 'minio' ? getMinio() : undefined);
// Transfer jobs must not share mutable connection/target state with each other.
// Each worker receives a fresh storage instance for its immutable job context.
const transferStorages: { [key: string]: () => Storage } = { minio: () => new S3Storage() };
const eventBus = new EventEmitter();
let transferInstance: Transfer | null = null;
const getTransfer = (): Transfer => {
  if (!transferInstance) {
    transferInstance = new Transfer(transferStorages, eventBus);
  }
  return transferInstance;
};

const getOptionString = (value: any, fallback: string = '') => typeof value === 'string' ? value : fallback;

const createTransferJob = (key: string, storage: Storage, options: TransferObjectOption) => {
  const connection = options.connection || storage.connection;
  const persistedConnection = connection ? {
    ...connection,
    accessKeySecret: encryptSecretValue(connection.accessKeySecret || ''),
  } : connection;
  const record = { ...(options as any) };
  // The durable job keeps the encrypted connection at the job level. The UI
  // record can rehydrate its plaintext connection by connectionId when needed.
  delete record.connection;
  return {
    key,
    uid: options.uid,
    prefix: options.prefix,
    objectName: options.objectName,
    localPath: options.localPath,
    partialPath: options.partialPath,
    name: options.name,
    connection: persistedConnection,
    connectionId: options.connectionId || connection?.id || '',
    bucket: getOptionString(options.bucket, storage.bucket),
    pathPrefix: getOptionString(options.pathPrefix, storage.pathPrefix),
    sourceDirectory: options.sourceDirectory,
    totalBytes: options.totalBytes,
    forceOverwrite: options.forceOverwrite,
    resumeFrom: options.resumeFrom,
    record,
  };
};


contextBridge.exposeInMainWorld('storageWorkbench', {
  prepareCopy: (request: unknown) => ipcRenderer.invoke(STORAGE_WORKBENCH_IPC.prepareCopy, request)
} satisfies StorageWorkbenchBridge);

contextBridge.exposeInMainWorld('workbenchBrowse', {
  connections: () => ipcRenderer.invoke(BROWSE_IPC.connections),
  open: (connectionId, revision) => ipcRenderer.invoke(BROWSE_IPC.open, connectionId, revision),
  list: (sessionId, location, cursor, pageSize) => ipcRenderer.invoke(BROWSE_IPC.list, sessionId, location, cursor, pageSize),
  search: (request) => ipcRenderer.invoke(BROWSE_IPC.search, request),
  cancelSearch: (sessionId, searchId) => ipcRenderer.invoke(BROWSE_IPC.cancelSearch, sessionId, searchId),
  close: (sessionId) => ipcRenderer.invoke(BROWSE_IPC.close, sessionId),
} satisfies BrowseBridge);

contextBridge.exposeInMainWorld('workbenchBookmarks', {
  list: () => ipcRenderer.invoke(BOOKMARK_IPC.list),
  toggle: (request) => ipcRenderer.invoke(BOOKMARK_IPC.toggle, request),
  remove: (request) => ipcRenderer.invoke(BOOKMARK_IPC.remove, request),
} satisfies BookmarkBridge);

contextBridge.exposeInMainWorld('workbenchConnections', {
  save: (request) => ipcRenderer.invoke(CONNECTION_IPC.save, request),
  remove: (request) => ipcRenderer.invoke(CONNECTION_IPC.remove, request),
  lock: (request) => ipcRenderer.invoke(CONNECTION_IPC.lock, request),
  setLocked: (request) => ipcRenderer.invoke(CONNECTION_IPC.setLocked, request),
  requestChallenge: (request) => ipcRenderer.invoke(CONNECTION_IPC.requestChallenge, request),
  confirmChallenge: (request) => ipcRenderer.invoke(CONNECTION_IPC.confirmChallenge, request),
  cancelChallenge: (request) => ipcRenderer.invoke(CONNECTION_IPC.cancelChallenge, request),
  history: (request) => ipcRenderer.invoke(CONNECTION_IPC.history, request),
  restoreHistory: (request) => ipcRenderer.invoke(CONNECTION_IPC.restoreHistory, request),
  tombstones: () => ipcRenderer.invoke(CONNECTION_IPC.tombstones),
  restoreTombstone: (request) => ipcRenderer.invoke(CONNECTION_IPC.restoreTombstone, request),
  purgeTombstone: (request) => ipcRenderer.invoke(CONNECTION_IPC.purgeTombstone, request),
  previewNameRepair: (request) => ipcRenderer.invoke(CONNECTION_IPC.previewNameRepair, request),
  applyNameRepair: (request) => ipcRenderer.invoke(CONNECTION_IPC.applyNameRepair, request),
  testConnection: (request) => ipcRenderer.invoke(CONNECTION_IPC.testConnection, request),
  clearReviewFlag: (request) => ipcRenderer.invoke(CONNECTION_IPC.clearReviewFlag, request),
  listBuckets: (request) => ipcRenderer.invoke(CONNECTION_IPC.listBuckets, request),
  listGroups: () => ipcRenderer.invoke(CONNECTION_IPC.listGroups),
  upsertGroup: (request) => ipcRenderer.invoke(CONNECTION_IPC.upsertGroup, request),
  deleteGroup: (request) => ipcRenderer.invoke(CONNECTION_IPC.deleteGroup, request),
  setGroup: (request) => ipcRenderer.invoke(CONNECTION_IPC.setGroup, request),
} satisfies ConnectionBridge);

contextBridge.exposeInMainWorld('workbenchCredentials', {
  list: () => ipcRenderer.invoke(CREDENTIAL_IPC.list),
  create: (request) => ipcRenderer.invoke(CREDENTIAL_IPC.create, request),
  rename: (request) => ipcRenderer.invoke(CREDENTIAL_IPC.rename, request),
  rotate: (request) => ipcRenderer.invoke(CREDENTIAL_IPC.rotate, request),
  remove: (request) => ipcRenderer.invoke(CREDENTIAL_IPC.remove, request),
} satisfies CredentialBridge);

contextBridge.exposeInMainWorld('workbenchRuns', {
  preview: (request) => ipcRenderer.invoke(RUN_IPC.preview, request),
  previewResume: (request) => ipcRenderer.invoke(RUN_IPC.previewResume, request),
  start: (request) => ipcRenderer.invoke(RUN_IPC.start, request),
  cancel: (request) => ipcRenderer.invoke(RUN_IPC.cancel, request),
  get: (request) => ipcRenderer.invoke(RUN_IPC.get, request),
  list: (request) => ipcRenderer.invoke(RUN_IPC.list, request),
  listLedger: (request) => ipcRenderer.invoke(RUN_IPC.listLedger, request),
  exportLedgerCsv: (request) => ipcRenderer.invoke(RUN_IPC.exportLedgerCsv, request),
  deleteRun: (request) => ipcRenderer.invoke(RUN_IPC.deleteRun, request),
  clearFinishedRuns: () => ipcRenderer.invoke(RUN_IPC.clearFinishedRuns),
  openDestination: (request) => ipcRenderer.invoke(RUN_IPC.openDestination, request),
  exportDiagnostic: (request) => ipcRenderer.invoke(RUN_IPC.exportDiagnostic, request),
  onChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, runId: string) => listener(runId);
    ipcRenderer.on(RUN_IPC.changed, handler);
    return () => ipcRenderer.removeListener(RUN_IPC.changed, handler);
  },
} satisfies RunBridge);

contextBridge.exposeInMainWorld('workbenchTasks', {
  listTasks: () => ipcRenderer.invoke(TASK_IPC.listTasks),
  saveTask: (request) => ipcRenderer.invoke(TASK_IPC.saveTask, request),
  deleteTask: (request) => ipcRenderer.invoke(TASK_IPC.deleteTask, request),
  listPresets: () => ipcRenderer.invoke(TASK_IPC.listPresets),
  savePreset: (request) => ipcRenderer.invoke(TASK_IPC.savePreset, request),
  deletePreset: (request) => ipcRenderer.invoke(TASK_IPC.deletePreset, request),
  prepareRun: (request) => ipcRenderer.invoke(TASK_IPC.prepareRun, request),
} satisfies TaskBridge);

contextBridge.exposeInMainWorld('workbenchDiagnostics', {
  query: (request) => ipcRenderer.invoke(DIAGNOSTICS_IPC.query, request),
  subscribe: () => ipcRenderer.invoke(DIAGNOSTICS_IPC.subscribe),
  unsubscribe: () => ipcRenderer.invoke(DIAGNOSTICS_IPC.unsubscribe),
  onBatch: (listener) => {
    const handler = (_event: IpcRendererEvent, batch: DiagnosticPushBatch) => listener(batch);
    ipcRenderer.on(DIAGNOSTICS_IPC.push, handler);
    return () => ipcRenderer.removeListener(DIAGNOSTICS_IPC.push, handler);
  },
  getSettings: () => ipcRenderer.invoke(DIAGNOSTICS_IPC.getSettings),
  setTimedDebug: (request) => ipcRenderer.invoke(DIAGNOSTICS_IPC.setTimedDebug, request),
  exportBundle: (request) => ipcRenderer.invoke(DIAGNOSTICS_IPC.exportBundle, request),
  reportRendererError: (request) => ipcRenderer.invoke(DIAGNOSTICS_IPC.reportRendererError, request),
  metrics: () => ipcRenderer.invoke(DIAGNOSTICS_IPC.metrics),
  quota: (request) => ipcRenderer.invoke(DIAGNOSTICS_IPC.quota, request),
} satisfies DiagnosticsBridge);

contextBridge.exposeInMainWorld('workbenchMounts', {
  list: () => ipcRenderer.invoke(MOUNT_IPC.list),
  save: (request) => ipcRenderer.invoke(MOUNT_IPC.save, request),
  remove: (request) => ipcRenderer.invoke(MOUNT_IPC.remove, request),
  mount: (request) => ipcRenderer.invoke(MOUNT_IPC.mount, request),
  unmount: (request) => ipcRenderer.invoke(MOUNT_IPC.unmount, request),
  refreshVfs: (request) => ipcRenderer.invoke(MOUNT_IPC.refreshVfs, request),
  openInExplorer: (request) => ipcRenderer.invoke(MOUNT_IPC.openInExplorer, request),
  pickDirectory: () => ipcRenderer.invoke(MOUNT_IPC.pickDirectory),
  drives: () => ipcRenderer.invoke(MOUNT_IPC.drives),
  onChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, mountId: string) => listener(mountId);
    ipcRenderer.on(MOUNT_IPC.changed, handler);
    return () => ipcRenderer.removeListener(MOUNT_IPC.changed, handler);
  },
} satisfies MountBridge);

contextBridge.exposeInMainWorld('workbenchLocalRoots', {
  list: () => ipcRenderer.invoke(LOCAL_ROOT_IPC.list),
  pick: () => ipcRenderer.invoke(LOCAL_ROOT_IPC.pick),
  pickUpload: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.pickUpload, request),
  pickDownloadDir: () => ipcRenderer.invoke(LOCAL_ROOT_IPC.pickDownloadDir),
  pickDefaultDownloadDir: () => ipcRenderer.invoke(LOCAL_ROOT_IPC.pickDefaultDownloadDir),
  setDefaultDownloadDir: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.setDefaultDownloadDir, request),
  authorizeDefaultDownload: () => ipcRenderer.invoke(LOCAL_ROOT_IPC.authorizeDefaultDownload),
  authorizePaths: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.authorizePaths, request),
  extractDropPaths: (files) => {
    const paths: string[] = [];
    for (const file of Array.from(files || [])) {
      try {
        const resolved = typeof webUtils?.getPathForFile === 'function'
          ? webUtils.getPathForFile(file)
          : (file as File & { path?: string }).path;
        if (typeof resolved === 'string' && resolved) paths.push(resolved);
      } catch {}
    }
    return paths;
  },
  add: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.add, request),
  remove: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.remove, request),
  verify: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.verify, request),
  listEntries: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.listEntries, request),
  resolvePreviewFile: (request) => ipcRenderer.invoke(LOCAL_ROOT_IPC.resolvePreviewFile, request),
} satisfies LocalRootBridge);

contextBridge.exposeInMainWorld('workbenchS3Ops', {
  createDirectory: (request) => ipcRenderer.invoke(S3_OPS_IPC.createDirectory, request),
  previewDelete: (request) => ipcRenderer.invoke(S3_OPS_IPC.previewDelete, request),
  executeDelete: (request) => ipcRenderer.invoke(S3_OPS_IPC.executeDelete, request),
  signReadUrl: (request) => ipcRenderer.invoke(S3_OPS_IPC.signReadUrl, request),
  headObject: (request) => ipcRenderer.invoke(S3_OPS_IPC.headObject, request),
  renameObject: (request) => ipcRenderer.invoke(S3_OPS_IPC.renameObject, request),
  updateObjectMetadata: (request) => ipcRenderer.invoke(S3_OPS_IPC.updateObjectMetadata, request),
  putTextObject: (request) => ipcRenderer.invoke(S3_OPS_IPC.putTextObject, request),
} satisfies S3OpsBridge);

contextBridge.exposeInMainWorld('storage', {
  emit(event: string, ...args: any[]) {
    eventBus.emit(event, ...args)
  },
  on(event: string, listerner: (...args :any[]) => void){
    eventBus.on(event, listerner)
  },
  getTrafficStats() {
    return trafficMonitor.getStats();
  },
  onTraffic(listener: (stats: any) => void) {
    const handler = (stats: any) => listener(stats);
    trafficMonitor.on('stats', handler);
    return () => { trafficMonitor.removeListener('stats', handler); };
  },
  changeConfig(key: string, connection: Connection): void {
    getStorage(key)?.changeConfig(connection);
  },
  openBrowseSession(connection: Connection): string {
    return getReadOnlyBrowsers().open(connection);
  },
  closeBrowseSession(sessionId: string): void {
    getReadOnlyBrowsers().close(sessionId);
  },
  listBrowseObjects(sessionId: string, prefix: string, cursor: string | null, options: ListObjectsOptions): Promise<ListObjectsResponse> {
    return getReadOnlyBrowsers().list(sessionId, prefix, cursor, options);
  },
  setTarget(key: string, bucket: string, pathPrefix?: string): void {
    getStorage(key)?.setTarget(bucket, pathPrefix);
  },
  listBuckets(key: string): Promise<string[]> {
    return getStorage(key)!.listBuckets();
  },
  getObject(key: string, options: TransferObjectOption): void {
    const storage = getStorage(key)!;
    const job = {
      type: 'download' as const,
      ...createTransferJob(key, storage, options),
      forceOverwrite: (options as any).forceOverwrite,
      resumeFrom: (options as any).resumeFrom,
    };
    ipcRenderer.send('app-log', {
      level: 'info',
      scope: 'transfer',
      message: `接收到下载请求: ${job.name || job.objectName}`,
      meta: { uid: job.uid, bucket: job.bucket, endpoint: job.connection?.endpoint, useSSL: job.connection?.useSSL },
    });
    getTransfer().Add(job);
  },
  putObject(key: string, options: TransferObjectOption): void {
    const storage = getStorage(key)!;
    const job = {
      type: 'upload' as const,
      ...createTransferJob(key, storage, options),
    };
    ipcRenderer.send('app-log', {
      level: 'info',
      scope: 'transfer',
      message: `接收到上传请求: ${job.name || job.objectName}`,
      meta: { uid: job.uid, bucket: job.bucket, endpoint: job.connection?.endpoint, useSSL: job.connection?.useSSL },
    });
    getTransfer().Add(job);
  },
  listObjects(key: string, prefix: string, startAfter: string, options?: ListObjectsOptions): Promise<ListObjectsResponse> {
    return getStorage(key)!.listObjects(prefix, startAfter, options);
  },
  deleteObject(key: string, filenames: string[]): Promise<DeleteObjectResponse> {
    return getStorage(key)!.deleteObject(filenames);
  },
  signObject(key: string, objectName: string): Promise<SignObjectResponse> {
    return getStorage(key)!.signObject(objectName);
  },
  createDirectory(key: string, prefix: string): Promise<CreateDirectoryResponse> {
    return getStorage(key)!.createDirectory(prefix);
  },
  deleteDirectory(key: string, prefix: string): Promise<CreateDirectoryResponse> {
    return getStorage(key)!.deleteDirectory(prefix);
  },
  headObject(key: string, objectName: string): Promise<HeadObjectResponse> {
    return getStorage(key)!.headObject(objectName);
  },
  listQueue(offset: number, limit: number) {
    return getTransfer().listQueue(offset, limit)
  },
  listFailedQueue(offset: number, limit: number) {
    return getTransfer().listFailedQueue(offset, limit)
  },
  listSuccededQueue(offset: number, limit: number) {
    return getTransfer().listSuccededQueue(offset, limit)
  },
  upsertTransferRecord(uid: string, data: any) {
    getTransfer().upsertTransferRecord(uid, data);
  },
  listTransferRecords(offset: number, limit: number) {
    return getTransfer().listTransferRecords(offset, limit);
  },
  countTransferRecords() {
    return getTransfer().countTransferRecords();
  },
  isTransferReady() {
    return getTransfer().isReady();
  },
  waitTransferReady() {
    return getTransfer().whenReady();
  },
  deleteTransferRecord(uid: string) {
    getTransfer().deleteTransferRecord(uid);
  },
  clearTransferRecords() {
    getTransfer().clearTransferRecords();
  },
  recoverInterrupted() {
    return getTransfer().recoverInterrupted();
  },
  markCancel(uid: string) {
    markCancel(uid);
  },
  clearCancel(uid: string) {
    clearCancel(uid);
  },
});

contextBridge.exposeInMainWorld('native', {
  getLocalFilename(filters?: FileFilter[]): string {
    const ret = dialog.showOpenDialogSync({
      filters,
      properties: ['openFile'], // 选择文件
    });
    if (!ret) return '';
    return ret[0];
  },
  getLocalSaveFolder(): string[] {
    const ret = dialog.showOpenDialogSync({
      properties: ['openDirectory'],
    }) || [];
    return ret ;
  },
  async getLocalFilenames(prefix: string): Promise<TransferFile[]> {
    const ret = dialog.showOpenDialogSync({
      properties: ['openFile', 'multiSelections', 'openDirectory'],
    }) || [];
    const filenames: Array<TransferFile> = [];
    for (let i = 0; i < ret.length; i++) {
      const name = ret[i];
      const stats = fse.statSync(name);
      if (stats.isDirectory()) {
        await deepLoopTraversal(name, filenames, nodePath.dirname(name) + nodePath.sep, prefix);
        continue;
      }
      filenames.push({ name, prefix: prefix, size: stats.size, lastModified: stats.mtimeMs });
    }
    return filenames;
  },
  async getLocalFiles(prefix: string): Promise<TransferFile[]> {
    const ret = dialog.showOpenDialogSync({
      properties: ['openFile', 'multiSelections'],
    }) || [];
    return ret.map(name => {
      const stats = fse.statSync(name);
      return { name, prefix, size: stats.size, lastModified: stats.mtimeMs };
    });
  },
  async getLocalPaths(paths: string[], prefix: string): Promise<TransferFile[]> {
    const filenames: Array<TransferFile> = [];
    for (const path of paths) {
      const stats = fse.statSync(path);
      if (stats.isDirectory()) {
        await deepLoopTraversal(path, filenames, nodePath.dirname(path) + nodePath.sep, prefix);
      } else {
        filenames.push({ name: path, prefix, size: stats.size, lastModified: stats.mtimeMs });
      }
    }
    return filenames;
  },
  pathBasename(path: string): string {
    return nodePath.basename(path);
  },
  pathDirname(path: string): string {
    return nodePath.dirname(path);
  },
  writeClipboard(s: string): void {
    clipboard.writeText(s, 'selection');
  },
  createConnectionShare(connection: Connection, readonly = true, expiresAt?: number): string {
    return createConnectionShare(connection, readonly, expiresAt);
  },
  parseConnectionShare(share: string): { success: boolean; connection?: Connection; expiresAt?: number; message?: string } {
    return parseConnectionShare(share);
  },
  parseTemporaryAccess(uri: string) {
    return parseTemporaryAccess(uri);
  },
  osType(): string {
    return nodeOs.type();
  },
  openDevTools(): void {
    getCurrentWebContents().openDevTools();
  },
  openLocalFolder(path: string): void {
    shell.openPath(path);
  },
  showLocalFile(path: string): void {
    shell.showItemInFolder(path);
  },
  pathJoin(...parts: string[]): string {
    return nodePath.join(...parts);
  },
  localFileSize(path: string): number | null {
    try {
      const stats = fse.statSync(path);
      return stats.size;
    } catch {
      return null;
    }
  },
  resolveUniquePath(localPath: string): string {
    // If file doesn't exist, return original path
    if (!fse.existsSync(localPath)) return localPath;
    // Insert "(n)" before the LAST extension dot
    const lastDotIdx = localPath.lastIndexOf('.');
    const base = lastDotIdx > 0 ? localPath.slice(0, lastDotIdx) : localPath;
    const ext = lastDotIdx > 0 ? localPath.slice(lastDotIdx) : '';
    for (let n = 2; n <= 99; n++) {
      const candidate = `${base} (${n})${ext}`;
      if (!fse.existsSync(candidate)) return candidate;
    }
    // Fallback: just return original (will be overwritten)
    return localPath;
  },
  fuseBin(): string {
    // Prefer previously downloaded/managed binary, then optional bundled binary for dev.
    const managed = managedRclonePath(app.getPath('userData'), nodeOs.platform(), nodeOs.arch());
    if (fse.existsSync(managed)) return managed;

    let resources = nodePath.dirname(app.getAppPath());
    if (process.env.VITE_DEV_SERVER_URL) {
      resources = app.getAppPath();
    }
    const bundled = bundledRclonePath(resources, nodeOs.platform(), nodeOs.arch());
    if (fse.existsSync(bundled)) return bundled;
    return managed;
  },
  async ensureRclone(preferredPath?: string): Promise<{ success: boolean; path?: string; message?: string; source?: string }> {
    let resources = nodePath.dirname(app.getAppPath());
    if (process.env.VITE_DEV_SERVER_URL) {
      resources = app.getAppPath();
    }
    const result = await ensureRcloneBinary({
      userDataDir: app.getPath('userData'),
      resourcesDir: resources,
      preferredPath,
    });
    if (result.success && result.path) {
      return { success: true, path: result.path, source: result.source };
    }
    return { success: false, message: result.message || 'rclone 不可用' };
  },
  appVersion(): string {
    return app.getVersion();
  },
  encryptSecret(value: string): string {
    return encryptSecretValue(value);
  },
  decryptSecret(value: string): string {
    return decryptSecretValue(value);
  },
  setTransferConcurrency(value: number): void {
    ipcRenderer.send('set-transfer-concurrency', value);
  },
  setThemeMode(mode: 'light' | 'dark'): void {
    ipcRenderer.send('set-theme-mode', mode === 'dark' ? 'dark' : 'light');
  },
  async getLogPath(): Promise<{ file: string; directory: string }> {
    return ipcRenderer.invoke('app-get-log-path');
  },
  async openLogDirectory(): Promise<{ success: boolean; message?: string }> {
    return ipcRenderer.invoke('app-open-log-dir');
  },
  async readRecentLogs(limit?: number): Promise<any[]> {
    return ipcRenderer.invoke('app-read-logs', limit);
  },
  async checkMpvAvailable(): Promise<{ available: boolean; path?: string; meta?: any }> {
    return ipcRenderer.invoke('mpv-check-available');
  },
  async playWithMpv(payload: { url: string; title?: string }): Promise<{ success: boolean; message?: string }> {
    return ipcRenderer.invoke('mpv-play', payload);
  },
  async getPlugins(): Promise<any[]> {
    return ipcRenderer.invoke('plugin-get-all');
  },
  async updatePluginConfig(id: string, updates: any): Promise<any> {
    return ipcRenderer.invoke('plugin-update-config', { id, updates });
  },
  async ensurePluginRclone(preferredPath?: string): Promise<any> {
    return ipcRenderer.invoke('plugin-ensure-rclone', preferredPath);
  },
  async ensurePluginWinFsp(): Promise<any> {
    return ipcRenderer.invoke('plugin-ensure-winfsp');
  },
  async ensurePluginMpv(): Promise<any> {
    return ipcRenderer.invoke('plugin-ensure-mpv');
  },
  ipc(channel: string, listener: (event: IpcRendererEvent, ...args: UpdaterResponse[]) => void): void {
    ipcRenderer.on(channel, listener);
  },
  ipcSend(channel: string, ...args: any[]): void {
    ipcRenderer.send(channel, ...args);
  },
  log(level: 'debug' | 'info' | 'warn' | 'error', scope: string, message: string, meta?: any): void {
    ipcRenderer.send('app-log', { level, scope, message, meta });
  },
  getPathForFile(file: File): string {
    return (file as File & { path?: string }).path || '';
  },
  readLocalFile(path: string): string {
    return fse.readFileSync(path, 'utf-8');
  },
  writeTempFile(filename: string, content: string): string {
    const tmpDir = nodeOs.tmpdir();
    const tmpPath = nodePath.join(tmpDir, `bucketview-${Date.now()}-${filename}`);
    fse.writeFileSync(tmpPath, content, 'utf-8');
    return tmpPath;
  },
});

contextBridge.exposeInMainWorld('previewWindow', {
  open(payload: PreviewWindowPayload) {
    return ipcRenderer.invoke(PREVIEW_IPC.open, payload);
  },
  ready() {
    ipcRenderer.send(PREVIEW_IPC.ready);
  },
  updateTheme(update: PreviewThemeUpdate) {
    ipcRenderer.send(PREVIEW_IPC.updateTheme, update);
  },
  setTextDirty(dirty: boolean) {
    ipcRenderer.send(PREVIEW_IPC.setTextDirty, dirty);
  },
  onCloseRequested(listener: () => void) {
    const handler = () => listener();
    ipcRenderer.on(PREVIEW_IPC.closeRequested, handler);
    return () => ipcRenderer.removeListener(PREVIEW_IPC.closeRequested, handler);
  },
  confirmClose() {
    ipcRenderer.send(PREVIEW_IPC.confirmClose);
  },
  onData(listener: (payload: PreviewWindowPayload) => void) {
    const handler = (_event: IpcRendererEvent, payload: PreviewWindowPayload) => listener(payload);
    ipcRenderer.on(PREVIEW_IPC.data, handler);
    return () => ipcRenderer.removeListener(PREVIEW_IPC.data, handler);
  },
  saveText(request: PreviewTextSaveRequest) {
    ipcRenderer.send(PREVIEW_IPC.saveText, request);
  },
  onSaveText(listener: (request: PreviewTextSaveRequest) => void) {
    const handler = (_event: IpcRendererEvent, request: PreviewTextSaveRequest) => listener(request);
    ipcRenderer.on(PREVIEW_IPC.saveText, handler);
    return () => ipcRenderer.removeListener(PREVIEW_IPC.saveText, handler);
  },
  reportSaveTextResult(result: PreviewTextSaveResult) {
    ipcRenderer.send(PREVIEW_IPC.saveTextResult, result);
  },
  onSaveTextResult(listener: (result: PreviewTextSaveResult) => void) {
    const handler = (_event: IpcRendererEvent, result: PreviewTextSaveResult) => listener(result);
    ipcRenderer.on(PREVIEW_IPC.saveTextResult, handler);
    return () => ipcRenderer.removeListener(PREVIEW_IPC.saveTextResult, handler);
  },
  requestDownload(request: PreviewDownloadRequest) {
    ipcRenderer.send(PREVIEW_IPC.requestDownload, request);
  },
  onRequestDownload(listener: (request: PreviewDownloadRequest) => void) {
    const handler = (_event: IpcRendererEvent, request: PreviewDownloadRequest) => listener(request);
    ipcRenderer.on(PREVIEW_IPC.requestDownload, handler);
    return () => ipcRenderer.removeListener(PREVIEW_IPC.requestDownload, handler);
  },
});

contextBridge.exposeInMainWorld('fuse', {
  checkMount(mountpoint: string | undefined, retry: number = 1): Promise<boolean> {
    return Fuse.checkMount(mountpoint, retry);
  },
  availableDriveLetters(): string[] {
    if (nodeOs.platform() !== 'win32') return [];
    const bitmask = getKernel32LogicalDrivesBitmask();
    // 发现失败（bitmask <= 0）时返回空数组而非同步 A-Z 扫描或误报全部盘符可用。
    if (bitmask <= 0) return [];
    const free: string[] = [];
    for (let code = 0; code < 26; code++) {
      if ((bitmask & (1 << code)) === 0) {
        free.push(`${String.fromCharCode(65 + code)}:`);
      }
    }
    return free;
  },

  getDriveSnapshot() {
    return Fuse.getDriveSnapshot();
  },

  getMountStatus(mountTarget: MountTarget) {
    return Fuse.getMountStatus(mountTarget);
  },

  syncAutoMount(connection: Connection, mountTarget: MountTarget): Promise<void> {
    return Fuse.syncAutoMount(connection, mountTarget);
  },

  driveList(): Promise<string[]> {
    return Fuse.driveList();
  },

  preMountCleanup(mountTarget: MountTarget): Promise<void> {
    return Fuse.preMountCleanup(mountTarget);
  },

  mount(connection: Connection, mountTarget: MountTarget, fuseBin: string): Promise<FuseMountResponse> {
    return Fuse.mount(connection, mountTarget, fuseBin);
  },

  umount(connection: Connection, mountTarget: MountTarget, options?: { forgetAutoMount?: boolean }): Promise<FuseUmountResponse> {
    return Fuse.umount(connection, mountTarget, options);
  },

  vfsRefresh(targetId: string, dir: string): Promise<void> {
    return Fuse.vfsRefresh(targetId, dir);
  },

  vfsForget(targetId: string, file: string): Promise<void> {
    return Fuse.vfsForget(targetId, file);
  },

  vfsForgetDir(targetId: string, dir: string): Promise<void> {
    return Fuse.vfsForgetDir(targetId, dir);
  },

  vfsRefreshVerified(targetId: string, dir: string, forgetFiles?: string[], expectDeleted?: string[], expectAdded?: string[], maxRetries?: number) {
    return Fuse.vfsRefreshVerified(targetId, dir, forgetFiles, expectDeleted, expectAdded, maxRetries);
  },

  isWithinMountScope(appDir: string, mountPathPrefix: string): boolean {
    return Fuse.isWithinMountScope(appDir, mountPathPrefix);
  },

  notifyExplorerRefresh(dirPath: string, deletedFiles: string[], targetId: string, vfsDir: string, connectionId: string, bucket: string, pathPrefix: string, cacheDir: string): Promise<void> {
    return Fuse.notifyExplorerRefresh(dirPath, deletedFiles, targetId, vfsDir, connectionId, bucket, pathPrefix, cacheDir);
  },
});

window.addEventListener('message', (ev) => {
  if (ev.data && ev.data.payload === 'removeLoading') {
    ipcRenderer.send('removeLoading');
  }
});

ipcRenderer.send('startup-stage', 'preload-ready');
