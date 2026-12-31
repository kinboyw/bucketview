import nodeOs from "node:os";
import nodeFs from "node:fs";
import nodePath from "node:path";
import nodeProcess from "child_process";
import nodeHttp from "node:http";
import nodeNet from "node:net";
import nodeCrypto from "node:crypto";
import { Connection, MountTarget, FuseMountResponse, FuseUmountResponse, FuseMountStatus, FuseMountStatusResponse, VfsRefreshVerifiedResult } from "../types";
import { getDriveSnapshot } from "../drivelist";
import { Platform, sleep } from "../../common";
import Store from "electron-store";
import { decryptConnectionSecrets, encryptConnectionSecrets } from "../../common/secret-crypto";

let storeInstance: Store | null = null;
const getStore = (): Store => {
  if (!storeInstance) storeInstance = new Store();
  return storeInstance;
};
const activeMountKey = (targetId: string) => `app.runtime.mounts.${targetId}`;

let cachedConfigDir: string | null = null;
const getConfigDir = (): string => {
  if (!cachedConfigDir) {
    cachedConfigDir = nodePath.join(nodePath.dirname(getStore().path), "bucketview");
  }
  return cachedConfigDir;
};

interface RcAuthSession {
  readonly user: string;
  readonly pass: string;
  readonly pid: number;
  readonly rcPort: number;
}

const rcSessions = new Map<string, RcAuthSession>();

/** Remove legacy conf if present from prior releases. */
const scrubMountConfigSecrets = (mountConfigFile: string) => {
  try {
    if (nodeFs.existsSync(mountConfigFile)) {
      nodeFs.unlinkSync(mountConfigFile);
    }
  } catch {}
};

/** Runtime filenames must not be derived directly from user-controlled target ids. */
function targetRuntimeStem(targetId: string): string {
  return nodeCrypto.createHash('sha256').update(targetId).digest('hex').slice(0, 32);
}

function runtimeFilePath(targetId: string, suffix: string): string {
  return nodePath.join(getConfigDir(), `${targetRuntimeStem(targetId)}.${suffix}`);
}

function legacyRuntimeFilePath(targetId: string, suffix: string): string {
  return nodePath.join(getConfigDir(), `${targetId}.${suffix}`);
}

function resolveRuntimeFile(targetId: string, suffix: string): string {
  const current = runtimeFilePath(targetId, suffix);
  if (nodeFs.existsSync(current)) return current;
  return legacyRuntimeFilePath(targetId, suffix);
}

async function allocateRcPort(): Promise<number> {
  const server = nodeNet.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!port) throw new Error('无法分配 rclone RC 端口');
  return port;
}

/** 从 .rc 文件读取实际 rc 端口，若文件不存在则用 hash 计算 */
function readRcPort(targetId: string): number | null {
  const mountConfigRcFile = resolveRuntimeFile(targetId, 'rc');
  try {
    const port = nodeFs.readFileSync(mountConfigRcFile).toString().trim();
    const parsed = Number(port);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
  } catch {}
  return null;
}

interface RcResponse {
  status: number;
  body: string;
}

/** HTTP POST 到带认证的 rclone loopback RC endpoint，返回响应供严格 JSON 校验 */
function rcPost(
  rcPort: number,
  operation: string,
  params: Record<string, string>,
  auth?: { user: string; pass: string },
): Promise<RcResponse> {
  return new Promise((resolve) => {
    const body = JSON.stringify(params);
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    };
    if (auth) {
      headers.Authorization = 'Basic ' + Buffer.from(`${auth.user}:${auth.pass}`, 'utf8').toString('base64');
    }
    const req = nodeHttp.request({
      hostname: '127.0.0.1',
      port: rcPort,
      path: `/${operation}`,
      method: 'POST',
      headers,
      timeout: 3000,
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({ status: res.statusCode || 0, body: data });
      });
    });
    req.on('error', (err) => {
      resolve({ status: 0, body: err.message });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 0, body: 'timeout' });
    });
    req.write(body);
    req.end();
  });
}

/** 严格解析 RC JSON 响应：仅 HTTP 200 且合法 JSON 对象且无 error 时返回 false。 */
function rcResponseHasError(resp: RcResponse): boolean {
  if (resp.status !== 200) return true;
  try {
    const json = JSON.parse(resp.body);
    if (!json || typeof json !== 'object' || Array.isArray(json)) return true;
    if (json.error) return true;
    const result = json.result;
    if (result && typeof result === 'object') {
      for (const val of Object.values(result as Record<string, unknown>)) {
        if (typeof val === 'string' && /file does not exist|error|failed/i.test(val)) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/** 从 vfs/forget 响应中解析 forgotten 列表 */
function parseForgottenList(resp: RcResponse): string[] {
  try {
    const json = JSON.parse(resp.body);
    return json.forgotten || [];
  } catch { return []; }
}

// ── Windows SHChangeNotify: 通知 Explorer 刷新指定目录视图 ──

// SHCNE_DELETE   = 0x00000004 — 文件被删除
// SHCNE_UPDATEDIR = 0x00001000 — 目录内容有变化
// SHCNF_PATHW | SHCNF_FLUSHNOWAIT = 0x0005 | 0x1000 = 0x1005
//   SHCNF_PATHW (0x0005) = Unicode 路径字符串
//   SHCNF_FLUSHNOWAIT (0x1000) = 不等待 Explorer 处理完成，避免阻塞
const SHCNE_DELETE = 0x00000004;
const SHCNE_UPDATEDIR = 0x00001000;
const SHCNF_PATHW_FLUSHNOWAIT = 0x1005;

let shChangeNotifyFunc: any | null = null;

/** 惰性加载 shell32.dll 的 SHChangeNotify 函数（仅 Windows）
 *  使用动态 require 避免 vite-plugin-electron-renderer 误将 koffi 打包进渲染进程 */
function loadShChangeNotify(): boolean {
  if (shChangeNotifyFunc) return true;
  if (!Platform.windows()) return false;
  try {
    const koffi = require('koffi');
    const shell32 = koffi.load('shell32.dll');
    // SHChangeNotify(wEventId, uFlags, dwItem1, dwItem2)
    // https://learn.microsoft.com/en-us/windows/win32/shell/shchangenotify
    shChangeNotifyFunc = shell32.func('__stdcall', 'SHChangeNotify', 'void', [
      'uint32', 'uint32', 'str16', 'void *',
    ]);
    return true;
  } catch (err) {
    console.warn(`[SHChangeNotify] failed to load: ${err.message}`);
    shChangeNotifyFunc = null;
    return false;
  }
}

/** 确保 Windows 路径格式正确：盘符根目录必须带尾部 `\`
 *  SHChangeNotify 对 `M:` (驱动器当前目录) 与 `M:\` (驱动器根目录) 行为不同
 *  `M:` 可能不触发 Explorer 正确刷新，`M:\` 才是标准目录路径 */
function normalizeDirPath(dirPath: string): string {
  if (/^[A-Za-z]:$/.test(dirPath)) return dirPath + '\\';
  return dirPath;
}

/** 通知 Windows Explorer 刷新指定目录的文件视图，并清理 Explorer 访问可能重新引入的 VFS 缓存
 *
 *  exe 文件特殊问题：Explorer 对 .exe 文件会提取内嵌图标（SHGetFileInfo），
 *  持有内核句柄。SHChangeNotify 让 Explorer 刷新后文件消失，
 *  但 Explorer 图标线程随后通过 WinFsp 重新访问该文件，
 *  rclone 的 _checkObject 将磁盘缓存"复活"，导致文件"先消失后出现"。
 *
 *  解决方案：
 *  Phase 1: SHCNE_DELETE + SHCNE_UPDATEDIR → Explorer 刷新（文件消失）
 *  Phase 2: 等待 500ms → 再次 vfs/forget+refresh 清理复活缓存 + 删除磁盘缓存
 *  Phase 3: SHCNE_UPDATEDIR → 最终刷新（确保 Explorer 显示最新状态）
 */
async function notifyExplorerRefreshAndCleanup(
  dirPath: string, deletedFiles: string[],
  targetId: string, vfsDir: string,
  connectionId: string, bucket: string, pathPrefix: string, cacheDir: string,
): Promise<void> {
  if (!Platform.windows()) return;
  try {
    if (!loadShChangeNotify()) return;
    const normDir = normalizeDirPath(dirPath);

    // Phase 1: SHCNE_DELETE 通知 Explorer 每个文件被删除，促使释放句柄
    for (const fileName of deletedFiles) {
      const fullPath = nodePath.join(normDir, fileName);
      console.log(`[SHChangeNotify] Phase 1: SHCNE_DELETE: ${fullPath}`);
      shChangeNotifyFunc!(SHCNE_DELETE, SHCNF_PATHW_FLUSHNOWAIT, fullPath, null);
    }
    // Phase 1: SHCNE_UPDATEDIR 刷新目录（此时文件消失）
    console.log(`[SHChangeNotify] Phase 1: SHCNE_UPDATEDIR: ${normDir}`);
    shChangeNotifyFunc!(SHCNE_UPDATEDIR, SHCNF_PATHW_FLUSHNOWAIT, normDir, null);

    // Phase 2: 等待 Explorer 处理通知（图标线程可能通过 WinFsp 重新访问 exe）
    //  这会导致 rclone _checkObject 将缓存"复活"回 VFS
    await sleep(500);

    // Phase 2: 再次清理 VFS 缓存（清除 Explorer 访问可能重新引入的条目）
    for (const fileName of deletedFiles) {
      console.log(`[VFS] Phase 2 cleanup: vfs/forget file="${fileName}"`);
      const resp = await Fuse.vfsForgetRC(targetId, fileName);
      const forgotten = parseForgottenList(resp);
      if (forgotten.includes(fileName)) {
        console.warn(`[VFS] Phase 2: file "${fileName}" reappeared in VFS after Explorer access! Clearing.`);
      }
    }
    // 再次失效目录 + 刷新（已退役直接删除内部 vfs/vfsMeta 磁盘缓存文件）
    await Fuse.vfsForgetDirRC(targetId, vfsDir);
    await Fuse.vfsRefreshRC(targetId, vfsDir);

    // Phase 3: 最终 SHCNE_UPDATEDIR，确保 Explorer 显示最新状态
    console.log(`[SHChangeNotify] Phase 3: SHCNE_UPDATEDIR: ${normDir}`);
    shChangeNotifyFunc!(SHCNE_UPDATEDIR, SHCNF_PATHW_FLUSHNOWAIT, normDir, null);
  } catch (err) {
    console.warn(`[SHChangeNotify] cleanup failed: ${err.message}`);
  }
}

function readPid(targetId: string): number | null {
  try {
    const raw = nodeFs.readFileSync(resolveRuntimeFile(targetId, 'pid')).toString().trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function getProcessExeName(pid: number): string {
  if (!Platform.windows()) {
    try {
      return String(nodeProcess.execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { timeout: 1500, encoding: 'utf8' })).trim();
    } catch { return ''; }
  }
  try {
    const koffi = require('koffi');
    const kernel32 = koffi.load('kernel32.dll');
    const OpenProcess = kernel32.func('__stdcall', 'OpenProcess', 'void *', ['uint32', 'bool', 'uint32']);
    const QueryFullProcessImageNameW = kernel32.func('__stdcall', 'QueryFullProcessImageNameW', 'bool', ['void *', 'uint32', '_Out_ str16', '_Inout_ uint32 *']);
    const CloseHandle = kernel32.func('__stdcall', 'CloseHandle', 'bool', ['void *']);

    const hProcess = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
    if (!hProcess) return '';
    try {
      const sizeBuf = [512];
      const nameBuf = ' '.repeat(512);
      if (QueryFullProcessImageNameW(hProcess, 0, nameBuf, sizeBuf)) {
        return nameBuf.slice(0, sizeBuf[0]);
      }
    } finally {
      CloseHandle(hProcess);
    }
  } catch {}
  return '';
}

function isManagedRcloneProcess(pid: number, rcPort: number | null, targetId?: string): boolean {
  if (!pid || !rcPort) return false;
  if (targetId) {
    const session = rcSessions.get(targetId);
    if (!session || session.pid !== pid || session.rcPort !== rcPort) return false;
  } else if (rcSessions.size === 0) {
    return false;
  }
  const exe = getProcessExeName(pid).toLowerCase();
  return Boolean(exe && (exe.endsWith('rclone.exe') || exe.endsWith('/rclone') || exe.includes('rclone')));
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function hasLiveUnverifiedProcess(targetId: string): boolean {
  const pid = readPid(targetId);
  return !!pid && isProcessAlive(pid) && !isManagedRcloneProcess(pid, readRcPort(targetId), targetId);
}

function normalizedMountPath(mountPoint: string): string {
  if (Platform.windows() && /^[A-Za-z]:$/.test(mountPoint.trim())) return mountPoint.trim() + '\\';
  return mountPoint;
}

function isMountPointAccessible(mountPoint: string): boolean {
  try {
    const root = normalizedMountPath(mountPoint);
    nodeFs.accessSync(root);
    nodeFs.readdirSync(root);
    return true;
  } catch {
    return false;
  }
}

/** 仅终止经受保护 RC 会话归属核验的 rclone 进程；归属不明时拒绝强杀。 */
async function stopVerifiedProcess(mountTargetId: string): Promise<boolean> {
  const mountConfigPidFile = resolveRuntimeFile(mountTargetId, 'pid');
  const pid = readPid(mountTargetId);
  const rcPort = readRcPort(mountTargetId);
  const session = rcSessions.get(mountTargetId);
  if (!pid || !isProcessAlive(pid)) {
    try { nodeFs.unlinkSync(mountConfigPidFile); } catch {}
    rcSessions.delete(mountTargetId);
    return true;
  }
  if (!session || !rcPort || session.pid !== pid || session.rcPort !== rcPort || !isManagedRcloneProcess(pid, rcPort, mountTargetId)) {
    console.warn(`[MOUNT] refuse killing unverified pid ${pid} for target ${mountTargetId}`);
    return false;
  }
  const pidCheck = await rcPost(rcPort, 'core/pid', {}, { user: session.user, pass: session.pass });
  if (rcResponseHasError(pidCheck)) {
    console.warn(`[MOUNT] refuse killing pid ${pid}: RC identity verification failed`);
    return false;
  }
  try {
    const parsed = JSON.parse(pidCheck.body) as { pid?: number };
    if (parsed.pid !== pid) {
      console.warn(`[MOUNT] refuse killing pid ${pid}: RC reported mismatched pid ${parsed.pid}`);
      return false;
    }
  } catch {
    return false;
  }
  await rcPost(rcPort, 'core/quit', {}, { user: session.user, pass: session.pass });
  await sleep(400);
  if (isProcessAlive(pid)) {
    try {
      if (Platform.windows()) {
        nodeProcess.execFileSync('taskkill', ['/pid', String(pid), '/f', '/t'], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
      } else {
        process.kill(pid, 'SIGTERM');
      }
    } catch {}
  }
  try { nodeFs.unlinkSync(mountConfigPidFile); } catch {}
  rcSessions.delete(mountTargetId);
  return true;
}

export class Fuse {
  private static readonly targetLocks = new Map<string, Promise<void>>();
  private static readonly runtimeStatus = new Map<string, { status: FuseMountStatus; desc?: string }>();

  private static async withTargetLock<T>(targetId: string, fn: () => Promise<T>): Promise<T> {
    const previous = Fuse.targetLocks.get(targetId) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => gate);
    Fuse.targetLocks.set(targetId, queued);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (Fuse.targetLocks.get(targetId) === queued) Fuse.targetLocks.delete(targetId);
    }
  }

  private static setRuntimeStatus(targetId: string, status: FuseMountStatus, desc?: string): void {
    Fuse.runtimeStatus.set(targetId, { status, desc });
  }

  private static async rcAlive(targetId: string): Promise<boolean> {
    const rcPort = readRcPort(targetId);
    const session = rcSessions.get(targetId);
    if (!rcPort || !session || session.rcPort !== rcPort) return false;
    const resp = await rcPost(rcPort, 'core/version', {}, { user: session.user, pass: session.pass });
    return !rcResponseHasError(resp);
  }

  private static async isManagedMount(target: MountTarget): Promise<boolean> {
    const rcPort = readRcPort(target.id);
    const pid = readPid(target.id);
    if (!rcPort || !pid || !isProcessAlive(pid)) return false;
    if (!isManagedRcloneProcess(pid, rcPort, target.id)) return false;
    if (!await Fuse.checkMount(target.mountPoint, 1)) return false;
    return Fuse.rcAlive(target.id);
  }

  public static async getMountStatus(mountTarget: MountTarget): Promise<FuseMountStatusResponse> {
    const runtime = Fuse.runtimeStatus.get(mountTarget.id);
    const pid = readPid(mountTarget.id) || undefined;
    const rcPort = readRcPort(mountTarget.id) || undefined;
    if (runtime?.status === 'mounting' || runtime?.status === 'unmounting') {
      return { targetId: mountTarget.id, status: runtime.status, mountPoint: mountTarget.mountPoint, pid, rcPort, desc: runtime.desc };
    }
    if (await Fuse.isManagedMount(mountTarget)) {
      Fuse.setRuntimeStatus(mountTarget.id, 'mounted');
      return { targetId: mountTarget.id, status: 'mounted', mountPoint: mountTarget.mountPoint, pid, rcPort };
    }
    if (hasLiveUnverifiedProcess(mountTarget.id)) {
      const desc = '挂载进程仍在运行，但无法确认其归属，请检查后再操作';
      Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
      return { targetId: mountTarget.id, status: 'error', mountPoint: mountTarget.mountPoint, pid, rcPort, desc };
    }
    const stale = !!pid || !!rcPort;
    if (stale && mountTarget.mountPoint && await Fuse.checkMount(mountTarget.mountPoint, 1)) {
      const desc = '挂载进程或控制端点不可用';
      Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
      return { targetId: mountTarget.id, status: 'error', mountPoint: mountTarget.mountPoint, pid, rcPort, desc };
    }
    Fuse.setRuntimeStatus(mountTarget.id, 'unmounted');
    return { targetId: mountTarget.id, status: 'unmounted', mountPoint: mountTarget.mountPoint, pid, rcPort };
  }
  public static async checkMount(mountPoint: string | undefined, retry: number = 1): Promise<boolean> {
    if (!mountPoint) return false;
    if (retry < 1) retry = 1;

    for (let i = 1; i <= retry; i++) {
      const drives = await Fuse.driveList();
      const driveExists = drives.includes(mountPoint);
      if (!driveExists) {
        if (i < retry) { await sleep(1000); continue; }
        return false;
      }
      if (isMountPointAccessible(mountPoint)) return true;
      if (i < retry) { await sleep(1000); continue; }
      return false;
    }
    return false;
  }

  public static async driveList(): Promise<string[]> {
    const snapshot = await getDriveSnapshot();
    if (snapshot.status !== 'complete') {
      throw new Error(snapshot.errorCode || 'DRIVE_DISCOVERY_UNAVAILABLE');
    }
    return snapshot.drives.map((drive) => drive.mountpoint);
  }

  public static async getDriveSnapshot() {
    return getDriveSnapshot();
  }

  public static async preMountCleanup(_mountTarget: MountTarget): Promise<void> {
    // 退役无归属强制清盘与未知进程强杀（WP-19-C / AT-072）。
    throw new Error('RETIRED_UNSAFE_OPERATION');
  }

  public static async syncAutoMount(connection: Connection, mountTarget: MountTarget): Promise<void> {
    const key = `app.openAtLogin.targets.${mountTarget.id}`;
    if (mountTarget.autoMount === true) {
      getStore().set(key, { connection: encryptConnectionSecrets(decryptConnectionSecrets(connection)), mountTarget });
    } else {
      getStore().delete(key);
    }
  }

  public static async mount(connection: Connection, mountTarget: MountTarget, fuseBin: string): Promise<FuseMountResponse> {
    return Fuse.withTargetLock(mountTarget.id, () => Fuse.mountInternal(connection, mountTarget, fuseBin));
  }

  private static async mountInternal(connection: Connection, mountTarget: MountTarget, fuseBin: string): Promise<FuseMountResponse> {
    if (await Fuse.isManagedMount(mountTarget)) {
      const resolvedConnection = decryptConnectionSecrets(connection);
      getStore().set(activeMountKey(mountTarget.id), {
        connection: encryptConnectionSecrets(resolvedConnection),
        mountTarget,
      });
      Fuse.setRuntimeStatus(mountTarget.id, 'mounted');
      return { success: true };
    }
    if (hasLiveUnverifiedProcess(mountTarget.id)) {
      const desc = '挂载进程仍在运行，但无法确认其归属，已拒绝强杀并需人工检查';
      Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
      return { success: false, desc };
    }

    Fuse.setRuntimeStatus(mountTarget.id, 'mounting');

    const resolvedConnection = decryptConnectionSecrets(connection);
    const mountConfigFile = runtimeFilePath(mountTarget.id, 'conf');
    const mountConfigLogFile = runtimeFilePath(mountTarget.id, 'log');
    const mountConfigPidFile = runtimeFilePath(mountTarget.id, 'pid');
    const mountConfigRcFile = runtimeFilePath(mountTarget.id, 'rc');

    // rclone 远程路径使用受保护临时环境变量注入的 BVMOUNT 别名，禁止在磁盘写明文秘密 conf。
    const remotePath = mountTarget.pathPrefix
      ? `BVMOUNT:${mountTarget.bucket}/${mountTarget.pathPrefix}`
      : `BVMOUNT:${mountTarget.bucket}`;

    try {
      nodeFs.mkdirSync(getConfigDir(), { recursive: true });
      scrubMountConfigSecrets(mountConfigFile);
      try { nodeFs.unlinkSync(mountConfigLogFile); } catch {}

      if (fuseBin.length == 0) {
        scrubMountConfigSecrets(mountConfigFile);
        return { success: false, desc: "请前往插件中心安装或选择 rclone 挂载程序" }
      }

      if (Platform.windows()) {
        try {
          const { isWinFspInstalled } = require('../../common/winfsp-bin');
          if (!isWinFspInstalled()) {
            scrubMountConfigSecrets(mountConfigFile);
            return {
              success: false,
              desc: "Windows 本地挂载依赖 WinFsp 内核驱动，请先在【配置中心 -> 扩展插件】中一键安装 WinFsp 驱动。",
            };
          }
        } catch {}
      }

      if (!mountTarget.mountPoint || mountTarget.mountPoint.trim().length === 0) {
        scrubMountConfigSecrets(mountConfigFile);
        return { success: false, desc: "请指定挂载盘符/路径" }
      }
      if (Platform.windows() && !/^[A-Za-z]:$/.test(mountTarget.mountPoint.trim())) {
        scrubMountConfigSecrets(mountConfigFile);
        return { success: false, desc: "Windows 挂载点必须是盘符，例如 M:" };
      }
      if (!Platform.windows() && !nodePath.isAbsolute(mountTarget.mountPoint)) {
        scrubMountConfigSecrets(mountConfigFile);
        return { success: false, desc: "挂载点必须是绝对路径，例如 /mnt/bucket" };
      }

      if (!Platform.windows()) {
        nodeFs.mkdirSync(mountTarget.mountPoint, { recursive: true });
      }

      // 检查盘符是否已被占用（快照不可用时必须显式拒绝，禁止推测空闲）
      const drives = await Fuse.driveList();
      if (Platform.windows() && drives.includes(mountTarget.mountPoint)) {
        scrubMountConfigSecrets(mountConfigFile);
        return { success: false, desc: `盘符 ${mountTarget.mountPoint} 已被占用或存在系统映射冲突，拒绝强制清盘` };
      }

      const rcPort = await allocateRcPort();
      const rcUser = 'bvmount';
      const rcPass = nodeCrypto.randomBytes(24).toString('base64url');
      const endpointUrl = resolvedConnection.endpoint.includes('://')
        ? resolvedConnection.endpoint
        : `${resolvedConnection.useSSL ? 'https' : 'http'}://${resolvedConnection.endpoint}`;
      const mountEnv: NodeJS.ProcessEnv = {
        ...process.env,
        RCLONE_CONFIG_BVMOUNT_TYPE: 's3',
        RCLONE_CONFIG_BVMOUNT_PROVIDER: 'Minio',
        RCLONE_CONFIG_BVMOUNT_ACCESS_KEY_ID: resolvedConnection.accessKeyId,
        RCLONE_CONFIG_BVMOUNT_SECRET_ACCESS_KEY: resolvedConnection.accessKeySecret,
        RCLONE_CONFIG_BVMOUNT_ENDPOINT: endpointUrl,
        RCLONE_CONFIG_BVMOUNT_REGION: resolvedConnection.region || 'us-east-1',
        RCLONE_CONFIG_BVMOUNT_FORCE_PATH_STYLE: 'true',
      };
      const resp = await new Promise<FuseMountResponse>((resolve, reject) => {
        // volname: connection/bucket[/pathPrefix]，bucket 过长截断
        const truncateBucket = (name: string, maxLen: number = 16): string =>
          name.length <= maxLen ? name : name.substring(0, maxLen) + '…';
        const volnameParts = [resolvedConnection.id, truncateBucket(mountTarget.bucket)];
        if (mountTarget.pathPrefix) volnameParts.push(mountTarget.pathPrefix);
        const volname = volnameParts.join(' - ').replace(/[\\/:*?"<>|]/g, '_');
        const mountSubCmd = process.platform === 'darwin' ? 'nfsmount' : 'mount';
        const args = [mountSubCmd, remotePath, mountTarget.mountPoint,
          "--log-file", mountConfigLogFile, "--log-level", "DEBUG",
          "--config", nodeOs.devNull, "--s3-chunk-size", "128M",
          "--contimeout", "3s", "--timeout", "30s",
          "--low-level-retries", "3", "--s3-upload-concurrency", "10", "--s3-list-version", "2",
          "--volname", volname, "--dir-cache-time", "10m",
          "--rc", `--rc-user=${rcUser}`, `--rc-pass=${rcPass}`, `--rc-addr=127.0.0.1:${rcPort}`];
        if (Platform.windows()) args.push("--network-mode");
        if (!Platform.windows() && process.platform !== 'darwin') {
          args.push("--allow-other")
        }
        if (mountTarget.cacheDirectory && mountTarget.cacheDirectory.trim().length > 0) {
          args.push("--cache-dir", mountTarget.cacheDirectory, "--vfs-cache-mode", "full", "--vfs-cache-max-age", "5m");
        } else if (process.platform === 'darwin') {
          args.push("--vfs-cache-mode", "writes", "--vfs-cache-max-age", "5m");
        }
        const subprocess = nodeProcess.spawn(fuseBin, args, {
          detached: true,
          windowsHide: true,
          env: mountEnv,
        });
        subprocess.once("error", (err) => {
          reject(new Error(err.message));
        })
        subprocess.once("spawn", () => {
          if (subprocess.pid) {
            nodeFs.writeFileSync(mountConfigPidFile, subprocess.pid.toString());
            rcSessions.set(mountTarget.id, { user: rcUser, pass: rcPass, pid: subprocess.pid, rcPort });
          }
          nodeFs.writeFileSync(mountConfigRcFile, rcPort.toString());
          resolve({ success: true });
        })
        subprocess.once('exit', (code, signal) => {
          const current = Fuse.runtimeStatus.get(mountTarget.id);
          rcSessions.delete(mountTarget.id);
          if (current?.status === 'mounted' || current?.status === 'mounting') {
            Fuse.setRuntimeStatus(mountTarget.id, 'error', `rclone 已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
            getStore().delete(activeMountKey(mountTarget.id));
            for (const suffix of ['pid', 'rc']) { try { nodeFs.unlinkSync(runtimeFilePath(mountTarget.id, suffix)); } catch {} }
          }
        });
        subprocess.unref();
      });

      let mountState = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        if (await Fuse.isManagedMount(mountTarget)) {
          mountState = true;
          break;
        }
        await sleep(1000);
      }
      if (!mountState) {
        let logDetail = '';
        try {
          if (nodeFs.existsSync(mountConfigLogFile)) {
            const logContent = nodeFs.readFileSync(mountConfigLogFile, 'utf8');
            const errorLines = logContent.split('\n').filter(l => l.includes('ERROR') || l.includes('error'));
            const lastLines = logContent.split('\n').filter(l => l.trim().length > 0).slice(-5);
            logDetail = [...errorLines.slice(-3), ...lastLines].join('\n');
          }
        } catch {}
        await stopVerifiedProcess(mountTarget.id);
        try { nodeFs.unlinkSync(mountConfigLogFile); } catch {}
        try { nodeFs.unlinkSync(mountConfigRcFile); } catch {}
        const desc = logDetail || "挂载异常：挂载点或 rclone 控制端点不可用";
        Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
        return { success: false, desc };
      }

      getStore().set('app.openAtLogin.fuseBin', fuseBin);
      getStore().set(activeMountKey(mountTarget.id), {
        connection: encryptConnectionSecrets(resolvedConnection),
        mountTarget,
      });
      const autoKey = `app.openAtLogin.targets.${mountTarget.id}`;
      if (mountTarget.autoMount === true || (mountTarget.autoMount === undefined && getStore().has(autoKey))) {
        getStore().set(autoKey, { connection: encryptConnectionSecrets(resolvedConnection), mountTarget });
      } else if (mountTarget.autoMount === false && getStore().has(autoKey)) {
        getStore().delete(autoKey);
      }
      Fuse.setRuntimeStatus(mountTarget.id, 'mounted');
      return resp;

    } catch (error) {
      await stopVerifiedProcess(mountTarget.id);
      scrubMountConfigSecrets(mountConfigFile);
      const desc = error?.message || String(error);
      Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
      return { success: false, desc };
    }
  }

  public static async umount(connection: Connection, mountTarget: MountTarget, options: { forgetAutoMount?: boolean } = {}): Promise<FuseUmountResponse> {
    return Fuse.withTargetLock(mountTarget.id, () => Fuse.umountInternal(connection, mountTarget, options));
  }

  private static async umountInternal(connection: Connection, mountTarget: MountTarget, options: { forgetAutoMount?: boolean } = {}): Promise<FuseUmountResponse> {
    Fuse.setRuntimeStatus(mountTarget.id, 'unmounting');
    try {
      const rcPort = readRcPort(mountTarget.id);
      const session = rcSessions.get(mountTarget.id);
      if (rcPort && session && mountTarget.mountPoint) {
        try {
          await rcPost(rcPort, 'mount/unmount', { mountPoint: mountTarget.mountPoint }, { user: session.user, pass: session.pass });
          await sleep(300);
        } catch {}
      }

      const stopped = await stopVerifiedProcess(mountTarget.id);
      if (!stopped) {
        const desc = '挂载进程归属未验证，已停止无归属强杀与强制清盘，请手动检查';
        Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
        return { success: false, desc };
      }

      for (const suffix of ['pid', 'rc', 'conf', 'log']) {
        try { nodeFs.unlinkSync(runtimeFilePath(mountTarget.id, suffix)); } catch {}
        try { nodeFs.unlinkSync(legacyRuntimeFilePath(mountTarget.id, suffix)); } catch {}
      }
      if (options.forgetAutoMount) {
        getStore().delete(`app.openAtLogin.targets.${mountTarget.id}`);
      }
      getStore().delete(activeMountKey(mountTarget.id));
      Fuse.setRuntimeStatus(mountTarget.id, 'unmounted');
      return { success: true };
    } catch (error: any) {
      const desc = error?.message || String(error);
      Fuse.setRuntimeStatus(mountTarget.id, 'error', desc);
      return { success: false, desc };
    }
  }

  /** 刷新指定目录的 VFS 缓存（通过已验证 RC 会话） */
  public static async vfsRefreshRC(targetId: string, dir: string): Promise<RcResponse> {
    const rcPort = readRcPort(targetId);
    const session = rcSessions.get(targetId);
    if (!rcPort || !session) return { status: 0, body: 'no verified rc session' };
    const isRoot = !dir || dir === '/';
    const cleanDir = dir.startsWith('/') ? dir.slice(1) : dir;
    const params: Record<string, string> = { recursive: 'true' };
    if (!isRoot) params.dir = cleanDir;
    return rcPost(rcPort, 'vfs/refresh', params, { user: session.user, pass: session.pass });
  }

  /** 清除指定文件的 VFS 缓存（通过已验证 RC 会话） */
  public static async vfsForgetRC(targetId: string, file: string): Promise<RcResponse> {
    const rcPort = readRcPort(targetId);
    const session = rcSessions.get(targetId);
    if (!rcPort || !session) return { status: 0, body: 'no verified rc session' };
    return rcPost(rcPort, 'vfs/forget', { file }, { user: session.user, pass: session.pass });
  }

  /** 清除指定目录的 VFS 缓存（通过已验证 RC 会话） */
  public static async vfsForgetDirRC(targetId: string, dir: string): Promise<RcResponse> {
    const rcPort = readRcPort(targetId);
    const session = rcSessions.get(targetId);
    if (!rcPort || !session) return { status: 0, body: 'no verified rc session' };
    const isRoot = !dir || dir === '/';
    const cleanDir = dir.startsWith('/') ? dir.slice(1) : dir;
    const params: Record<string, string> = {};
    if (!isRoot) params.dir = cleanDir;
    return rcPost(rcPort, 'vfs/forget', params, { user: session.user, pass: session.pass });
  }

  /** 获取存储的挂载目标信息 */
  private static getStoredTarget(targetId: string): { connection: Connection; mountTarget: MountTarget } | null {
    const stored = getStore().get(`app.openAtLogin.targets.${targetId}`) as { connection: Connection; mountTarget: MountTarget } | undefined;
    if (!stored) return null;
    return { ...stored, connection: decryptConnectionSecrets(stored.connection) };
  }

  /** 将 app 层路径转换为 VFS 相对路径（strip mount 的 pathPrefix）
   *  例: mount pathPrefix="data", appPath="data/sub/file.txt" → VFS: "sub/file.txt"
   *  例: mount pathPrefix="", appPath="sub/file.txt" → VFS: "sub/file.txt" */
  private static appPathToVfsPath(appPath: string, mountPathPrefix: string): string {
    if (!mountPathPrefix) return appPath;  // 无 pathPrefix，appPath 即 VFS 路径
    if (!appPath) return '';  // 空 appPath → VFS 根
    if (appPath === mountPathPrefix) return '';  // 等于 pathPrefix → VFS 根
    if (appPath.startsWith(mountPathPrefix + '/')) return appPath.slice(mountPathPrefix.length + 1);
    // appPath 不在 mount 范围内，返回原路径（RC 调用大概率不生效）
    return appPath;
  }

  /** 检查 app 层路径是否在 mount 的 pathPrefix 范围内 */
  static isWithinMountScope(appDir: string, mountPathPrefix: string): boolean {
    if (!mountPathPrefix) return true;  // 无 pathPrefix，覆盖整个 bucket
    if (!appDir) return false;  // 有 pathPrefix 时，bucket 根不在 mount 范围内
    return appDir === mountPathPrefix || appDir.startsWith(mountPathPrefix + '/');
  }

  /** 已退役绕过引擎直删 VFS 内部缓存文件（WP-19-D / AT-073），禁止执行破坏性清理。 */
  public static deleteVfsDiskCache(
    _connectionId: string,
    _bucket: string,
    _pathPrefix: string,
    _vfsPaths: string[],
    _cacheDir: string,
  ): void {
    throw new Error('RETIRED_UNSAFE_OPERATION');
  }

  /** 带验证的 VFS 缓存刷新：仅通过受保护 RC 接口请求刷新并严格解析 JSON 响应（不再删内部磁盘缓存）。 */
  public static async vfsRefreshVerified(
    targetId: string,
    dir: string,
    forgetFiles: string[] = [],
    _expectDeleted: string[] = [],
    expectAdded: string[] = [],
    maxRetries: number = 2,
  ): Promise<VfsRefreshVerifiedResult> {
    const stored = Fuse.getStoredTarget(targetId);
    if (!stored) {
      return { verified: false, retries: 0 };
    }
    const mountPathPrefix = stored.mountTarget.pathPrefix || '';
    const rcPort = readRcPort(targetId);
    if (!rcPort || !rcSessions.has(targetId)) {
      return { verified: false, retries: 0 };
    }

    const vfsDir = Fuse.appPathToVfsPath(dir, mountPathPrefix);
    const vfsForgetPaths = forgetFiles.map(f => Fuse.appPathToVfsPath(f, mountPathPrefix));
    const vfsAddedPaths = expectAdded.map(f => Fuse.appPathToVfsPath(f, mountPathPrefix));
    const needVerifyAdded = vfsAddedPaths.length > 0;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      for (const vfsFile of vfsForgetPaths) {
        if (!vfsFile) continue;
        await Fuse.vfsForgetRC(targetId, vfsFile);
      }

      const forgetDirResp = await Fuse.vfsForgetDirRC(targetId, vfsDir);
      const refreshResp = await Fuse.vfsRefreshRC(targetId, vfsDir);

      if (rcResponseHasError(forgetDirResp) || rcResponseHasError(refreshResp)) {
        await sleep(800 * (attempt + 1));
        continue;
      }

      if (!needVerifyAdded) {
        return { verified: true, retries: attempt };
      }

      // ── Step 3: 验证新增文件是否出现在 VFS ──
      await sleep(200 + attempt * 100);

      let stillMissingPaths: string[] = [];
      for (const vfsPath of vfsAddedPaths) {
        if (!vfsPath) continue;
        const checkResp = await Fuse.vfsForgetRC(targetId, vfsPath);
        const forgotten = parseForgottenList(checkResp);
        // forgotten=[X] → 文件在 VFS 中 → 已出现；forgotten=[] → 文件不在 VFS → 尚未出现
        if (!forgotten.includes(vfsPath)) stillMissingPaths.push(vfsPath);
      }

      if (stillMissingPaths.length === 0) {
        console.log(`[VFS] verify OK on attempt ${attempt + 1}: all added files found in VFS for dir="${vfsDir || '(root)'}"`);
        return { verified: true, retries: attempt };
      }

      console.warn(`[VFS] verify attempt ${attempt + 1}: added files still missing: [${stillMissingPaths.map(p => nodePath.basename(p)).join(',')}]`);
      // 重试：再次 forget+refresh 目录
      await Fuse.vfsForgetDirRC(targetId, vfsDir);
      await Fuse.vfsRefreshRC(targetId, vfsDir);
    }

    // 最终失败（仅新增文件验证失败）
    console.warn(`[VFS] verify failed after ${maxRetries + 1} attempts for dir="${vfsDir || '(root)'}"`);
    let finalStillMissing: string[] = [];
    for (const vfsPath of vfsAddedPaths) {
      if (!vfsPath) continue;
      const resp = await Fuse.vfsForgetRC(targetId, vfsPath);
      if (!parseForgottenList(resp).includes(vfsPath)) finalStillMissing.push(`未出现: ${nodePath.basename(vfsPath)}`);
    }
    return { verified: finalStillMissing.length === 0, retries: maxRetries, stillPresent: [], stillMissing: finalStillMissing };
  }

  // ── 简化版公开方法（无验证，供外部直接调用） ──

  public static async vfsRefresh(targetId: string, dir: string): Promise<void> {
    await Fuse.vfsRefreshRC(targetId, dir);
  }

  public static async vfsForget(targetId: string, file: string): Promise<void> {
    await Fuse.vfsForgetRC(targetId, file);
  }

  public static async vfsForgetDir(targetId: string, dir: string): Promise<void> {
    await Fuse.vfsForgetDirRC(targetId, dir);
  }

  /** 通知 Windows Explorer 刷新指定挂载目录的文件视图
   *  deletedFiles: 被删除的文件名列表（不含路径），会先发送 SHCNE_DELETE 释放 Explorer 文件句柄 */
  /** 通知 Windows Explorer 刷新挂载目录并清理 exe 文件可能重新引入的 VFS 缓存
   *  三阶段流程：SHCNE_DELETE → 等待+VFS二次清理 → SHCNE_UPDATEDIR */
  public static async notifyExplorerRefresh(
    dirPath: string, deletedFiles: string[],
    targetId: string, vfsDir: string,
    connectionId: string, bucket: string, pathPrefix: string, cacheDir: string,
  ): Promise<void> {
    await notifyExplorerRefreshAndCleanup(dirPath, deletedFiles, targetId, vfsDir, connectionId, bucket, pathPrefix, cacheDir);
  }
}
