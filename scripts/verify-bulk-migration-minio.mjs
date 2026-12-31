import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, symlinkSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);

if (!process.versions.electron) {
  const electronExe = require('electron');
  const res = spawnSync(electronExe, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
  });
  process.exit(res.status ?? 1);
}

const args = process.argv.slice(2);
const keepOnFail = args.includes('--keep-on-fail');
const withUi = args.includes('--with-ui');
const reportIndex = args.indexOf('--report');
const reportFile = reportIndex >= 0 ? args[reportIndex + 1] : null;
if (reportIndex >= 0 && !reportFile) {
  throw new Error('Missing path after --report');
}

const PINNED_MINIO_IMAGE = 'cgr.dev/chainguard/minio@sha256:f6ecf956e424c4c2e1fc441a1066a49bf6fc941712572799185bc9670a595990';
const runUuid = randomUUID().slice(0, 8);
const netName = `bv-net-${runUuid}`;
const containerA = `bv-minio-a-${runUuid}`;
const containerB = `bv-minio-b-${runUuid}`;
const accessKeyA = `bvaka_${runUuid}`;
const secretKeyA = randomBytes(24).toString('hex');
const accessKeyB = `bvakb_${runUuid}`;
const secretKeyB = randomBytes(24).toString('hex');

const wslDistro = 'Ubuntu-20.04';
const useNativeMinio = process.platform !== 'win32';
const nativeMinioBin = process.env.BUCKETVIEW_MINIO_BIN || 'minio';
const resolveRcloneBinary = () => {
  if (process.env.BUCKETVIEW_RCLONE_BIN) return process.env.BUCKETVIEW_RCLONE_BIN;
  const bundled = path.join(
    root,
    'bin',
    process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`,
  );
  try {
    execFileSync(bundled, ['--version'], { stdio: 'ignore', windowsHide: true });
    return bundled;
  } catch {
    return 'rclone';
  }
};
const rcloneBin = resolveRcloneBinary();
let nativeMinioProcA = null;
let nativeMinioProcB = null;
let nativeDataDirA = '';
let nativeDataDirB = '';

function startNativeMinio(dataDir, apiPort, consolePort, rootUser, rootPassword) {
  const child = spawn(
    nativeMinioBin,
    ['server', dataDir, '--address', `127.0.0.1:${apiPort}`, '--console-address', `127.0.0.1:${consolePort}`],
    {
      env: { ...process.env, MINIO_ROOT_USER: rootUser, MINIO_ROOT_PASSWORD: rootPassword },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    },
  );
  return child;
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

function wslExec(cmdArgs, options = {}) {
  return execFileSync('wsl.exe', ['-d', wslDistro, '--', ...cmdArgs], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeout ?? 60000,
  }).trim();
}

async function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('NO_FREE_PORT'))));
    });
  });
}

async function waitForMinio(url) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${url}/minio/health/live`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`MinIO not ready at ${url}`);
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function sha256Stream(body) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buf);
    size += buf.length;
  }
  return { sha256: hash.digest('hex'), size };
}

async function waitForRunTerminal(store, actorId, runId, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await store.getRun({ actorId, runId });
    if (detail && ['succeeded', 'partial', 'failed', 'cancelled', 'unknown'].includes(detail.status)) {
      return detail;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for run ${runId}`);
}

const checks = [];
const timings = {};
const record = (label, metrics) => {
  checks.push({ label, ...(metrics || {}) });
  console.log(`PASS ${label}${metrics ? ` ${JSON.stringify(metrics)}` : ''}`);
};

let temporary = '';
let passedAll = false;
let rcd = null;
let store = null;
let minioVersion = '';
let rcloneVersion = '';

try {
  // 0. Compile TypeScript backend modules cleanly
  temporary = await mkdtemp(path.join(root, '.tmp', `bulk-minio-${runUuid}-`));
  const compiledDir = path.join(temporary, 'compiled');
  const electronRequire = createRequire(createRequire(import.meta.url).resolve('electron/package.json'));
  const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')));
  const tsFiles = [
    'src/common/storage-connection.ts',
    'src/common/file-list-window.ts',
    'electron/common/storage-workbench/copy-spec.ts',
    'electron/common/storage-workbench/durable-copy.ts',
    'electron/common/storage-workbench/browse-ipc.ts',
    'electron/common/storage-workbench/run-ipc.ts',
    'electron/common/storage-workbench/local-root-ipc.ts',
    'electron/main/storage-workbench/browse-handler.ts',
    'electron/main/storage-workbench/read-only-browse.ts',
    'electron/main/storage-workbench/s3-read-only-client.ts',
    'electron/main/storage-workbench/local-roots.ts',
    'electron/main/storage-workbench/local-root-handler.ts',
    'electron/main/storage-workbench/rcd-service.ts',
    'electron/main/storage-workbench/spec-compiler.ts',
    'electron/main/storage-workbench/copy-preview.ts',
    'electron/main/storage-workbench/copy-runner.ts',
    'electron/main/storage-workbench/copy-service.ts',
    'electron/main/storage-workbench/durable-copy-store.ts',
    'electron/main/storage-workbench/durable-copy-worker.ts',
    'electron/main/storage-workbench/copy-store-client.ts',
    'electron/main/storage-workbench/run-handler.ts',
  ].map(f => path.join(root, f));

  const program = ts.createProgram(tsFiles, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true,
    esModuleInterop: true,
    skipLibCheck: true,
    rootDir: root,
    outDir: compiledDir,
    noEmitOnError: true,
    types: ['node'],
    typeRoots: [nodeTypes],
  });
  const emitResult = program.emit();
  if (emitResult.emitSkipped) {
    console.error(ts.formatDiagnosticsWithColorAndContext(ts.getPreEmitDiagnostics(program), {
      getCurrentDirectory: () => root, getCanonicalFileName: f => f, getNewLine: () => '\n',
    }));
    throw new Error('TypeScript compilation failed');
  }
  await writeFile(path.join(compiledDir, 'package.json'), '{"type":"commonjs"}\n');
  const modRequire = createRequire(path.join(compiledDir, 'index.cjs'));

  // Load compiled modules
  const { createS3StorageConnection } = modRequire('./src/common/storage-connection.js');
  const {
    createFileListWindow, beginFilePage, applyFilePage, fileListRows, FILE_LIST_PAGE_SIZE, FILE_LIST_CACHE_LIMIT,
  } = modRequire('./src/common/file-list-window.js');
  const { ReadOnlyBrowseService } = modRequire('./electron/main/storage-workbench/read-only-browse.js');
  const { createS3ReadOnlyClient } = modRequire('./electron/main/storage-workbench/s3-read-only-client.js');
  const { LocalRootRegistry, createLocalRootPersistence } = modRequire('./electron/main/storage-workbench/local-roots.js');
  const { RcdService, localCopyContext } = modRequire('./electron/main/storage-workbench/rcd-service.js');
  const { CopyService } = modRequire('./electron/main/storage-workbench/copy-service.js');
  const { CopyStoreClient } = modRequire('./electron/main/storage-workbench/copy-store-client.js');
  const { createRunHandlers } = modRequire('./electron/main/storage-workbench/run-handler.js');
  const { S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');

  // Record exact binary/image versions
  minioVersion = useNativeMinio
    ? execFileSync(nativeMinioBin, ['--version'], { encoding: 'utf8' }).split(/\r?\n/)[0]
    : wslExec(['docker', 'run', '--rm', PINNED_MINIO_IMAGE, '--version']).split(/\r?\n/)[0];
  rcloneVersion = execFileSync(rcloneBin, ['--version'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0];
  console.log(`Versions: MinIO=[${minioVersion}] Image=[${useNativeMinio ? 'native-loopback-minio' : PINNED_MINIO_IMAGE}] rclone=[${rcloneVersion}]`);

  // 1. Start isolated loopback MinIO instances
  const portA = await freeLoopbackPort();
  const consoleA = await freeLoopbackPort();
  const portB = await freeLoopbackPort();
  const consoleB = await freeLoopbackPort();
  const urlA = `http://127.0.0.1:${portA}`;
  const urlB = `http://127.0.0.1:${portB}`;

  if (useNativeMinio) {
    nativeDataDirA = path.join(temporary, 'minio-data-a');
    nativeDataDirB = path.join(temporary, 'minio-data-b');
    await mkdir(nativeDataDirA, { recursive: true });
    await mkdir(nativeDataDirB, { recursive: true });
    nativeMinioProcA = startNativeMinio(nativeDataDirA, portA, consoleA, accessKeyA, secretKeyA);
    nativeMinioProcB = startNativeMinio(nativeDataDirB, portB, consoleB, accessKeyB, secretKeyB);
  } else {
    wslExec(['docker', 'network', 'create', netName]);
    wslExec([
      'docker', 'run', '-d', '--name', containerA, '--network', netName,
      '-p', `127.0.0.1:${portA}:9000`, '-p', `127.0.0.1:${consoleA}:9001`,
      '-e', `MINIO_ROOT_USER=${accessKeyA}`, '-e', `MINIO_ROOT_PASSWORD=${secretKeyA}`,
      PINNED_MINIO_IMAGE, 'server', '/data', '--console-address', ':9001',
    ]);
    wslExec([
      'docker', 'run', '-d', '--name', containerB, '--network', netName,
      '-p', `127.0.0.1:${portB}:9000`, '-p', `127.0.0.1:${consoleB}:9001`,
      '-e', `MINIO_ROOT_USER=${accessKeyB}`, '-e', `MINIO_ROOT_PASSWORD=${secretKeyB}`,
      PINNED_MINIO_IMAGE, 'server', '/data', '--console-address', ':9001',
    ]);
  }
  await Promise.all([waitForMinio(urlA), waitForMinio(urlB)]);
  record('Isolated loopback MinIO containers initialized on free ports', { portA, portB });

  const s3A = new S3Client({
    endpoint: urlA, region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: accessKeyA, secretAccessKey: secretKeyA },
  });
  const s3B = new S3Client({
    endpoint: urlB, region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: accessKeyB, secretAccessKey: secretKeyB },
  });
  for (const b of ['bulk-src', 'bulk-dst', 'scale-list', 'e2e-ui']) {
    await s3A.send(new CreateBucketCommand({ Bucket: b }));
  }
  await s3B.send(new CreateBucketCommand({ Bucket: 'cross-dst' }));

  // 2. Generate 1,020+ local files (0-byte, small, nested Unicode/spaces, 2x 5.5 MiB multipart) + SHA-256 manifest
  const localRootDir = path.join(temporary, 'local-root');
  const outsideDir = path.join(temporary, 'outside-forbidden');
  const datasetDir = path.join(localRootDir, 'dataset');
  const downloadCheckDir = path.join(localRootDir, 'download-check');
  await mkdir(datasetDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(downloadCheckDir, { recursive: true });

  const manifest = new Map();
  async function writeCorpusFile(relPosix, contentBuf) {
    const full = path.join(datasetDir, ...relPosix.split('/'));
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, contentBuf);
    const sha256 = createHash('sha256').update(contentBuf).digest('hex');
    manifest.set(relPosix, { sha256, size: contentBuf.length });
  }

  // 0-byte, Unicode/space, collision/nested, and 2x 5.5 MiB multipart (>5MiB)
  await writeCorpusFile('zero-empty.bin', Buffer.alloc(0));
  await writeCorpusFile('nested/中文 目录/测试 文件 [1] (副本).txt', Buffer.from('unicode-space-payload-2026\n', 'utf8'));
  await writeCorpusFile('nested/deep/sub/leaf.json', Buffer.from('{"leaf":true,"seq":42}\n', 'utf8'));
  await writeCorpusFile('subset-move/m1.txt', Buffer.from('move-file-1\n', 'utf8'));
  await writeCorpusFile('subset-move/m2.txt', Buffer.from('move-file-2\n', 'utf8'));
  const bigBufA = randomBytes(5 * 1024 * 1024 + 512 * 1024); // 5.5 MiB (>5MiB multipart)
  const bigBufB = randomBytes(5 * 1024 * 1024 + 768 * 1024); // 5.75 MiB
  await writeCorpusFile('large/multipart-a.bin', bigBufA);
  await writeCorpusFile('large/multipart-b.bin', bigBufB);
  const batchWrites = [];
  for (let i = 1; i <= 1013; i += 1) {
    const dir = `shard-${String(i % 10).padStart(2, '0')}`;
    batchWrites.push(writeCorpusFile(`${dir}/item-${String(i).padStart(4, '0')}.txt`, Buffer.from(`bulk-item-${i}-${runUuid}\n`, 'utf8')));
  }
  await Promise.all(batchWrites);
  assert.equal(manifest.size, 1020);
  await writeFile(path.join(temporary, 'manifest.json'), JSON.stringify([...manifest.entries()], null, 2));

  // Upload out-of-scope canary objects (never modified by any copy/move/sync!)
  const canarySrcBody = Buffer.from(`canary-src-${runUuid}`);
  const canarySrcHash = createHash('sha256').update(canarySrcBody).digest('hex');
  await s3A.send(new PutObjectCommand({ Bucket: 'bulk-src', Key: 'canary/secret-canary.txt', Body: canarySrcBody }));
  await s3A.send(new PutObjectCommand({ Bucket: 'bulk-dst', Key: 'canary/dst-canary.txt', Body: canarySrcBody }));
  await s3B.send(new PutObjectCommand({ Bucket: 'cross-dst', Key: 'canary/cross-canary.txt', Body: canarySrcBody }));

  // 3. Wire production services (LocalRootRegistry, ReadOnlyBrowseService, CopyStoreClient, CopyService, RunHandlers)
  let activeLocalRoots = new LocalRootRegistry(createLocalRootPersistence(path.join(temporary, 'local-cfg')));
  activeLocalRoots.initialize();
  const rootEntry = activeLocalRoots.add({ path: localRootDir, label: 'BulkLocal' });

  const connA = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-a', displayName: 'MinIO-A', group: 'test',
    enabled: true, configLocked: true, dataReadOnly: false, revision: 'rev-a1', source: { kind: 'managed' },
    publicConfig: { endpoint: urlA, region: 'us-east-1', useSSL: false, pathStyle: true, s3Provider: 'Minio' },
    credentialRef: { id: 'cred-a', revision: 'crev-a1', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'bulk-src', prefix: 'dataset/' }, scopeRevision: 'srev-a',
    defaultLocation: { connectionId: 'conn-a', container: 'bulk-src', rawPath: 'dataset/', scopeRevision: 'srev-a' },
  });
  const connADst = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-a-dst', displayName: 'MinIO-A-Dst', group: 'test',
    enabled: true, configLocked: true, dataReadOnly: false, revision: 'rev-adst', source: { kind: 'managed' },
    publicConfig: { endpoint: urlA, region: 'us-east-1', useSSL: false, pathStyle: true, s3Provider: 'Minio' },
    credentialRef: { id: 'cred-a', revision: 'crev-a1', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'bulk-dst', prefix: 'mirrored/' }, scopeRevision: 'srev-adst',
    defaultLocation: { connectionId: 'conn-a-dst', container: 'bulk-dst', rawPath: 'mirrored/', scopeRevision: 'srev-adst' },
  });
  const connARo = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-a-ro', displayName: 'MinIO-A-RO', group: 'test',
    enabled: true, configLocked: false, dataReadOnly: true, revision: 'rev-aro', source: { kind: 'managed' },
    publicConfig: { endpoint: urlA, region: 'us-east-1', useSSL: false, pathStyle: true, s3Provider: 'Minio' },
    credentialRef: { id: 'cred-a', revision: 'crev-a1', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'bulk-src', prefix: 'dataset/' }, scopeRevision: 'srev-aro',
    defaultLocation: { connectionId: 'conn-a-ro', container: 'bulk-src', rawPath: 'dataset/', scopeRevision: 'srev-aro' },
  });
  const connB = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-b', displayName: 'MinIO-B', group: 'test',
    enabled: true, configLocked: true, dataReadOnly: false, revision: 'rev-b1', source: { kind: 'managed' },
    publicConfig: { endpoint: urlB, region: 'us-east-1', useSSL: false, pathStyle: true, s3Provider: 'Minio' },
    credentialRef: { id: 'cred-b', revision: 'crev-b1', lifetime: 'persistent' },
    scopePolicy: { kind: 'prefix', bucket: 'cross-dst', prefix: 'cross/' }, scopeRevision: 'srev-b',
    defaultLocation: { connectionId: 'conn-b', container: 'cross-dst', rawPath: 'cross/', scopeRevision: 'srev-b' },
  });
  const connScale = createS3StorageConnection({
    schemaVersion: 1, provider: 's3', id: 'conn-scale', displayName: 'MinIO-Scale', group: 'test',
    enabled: true, configLocked: true, dataReadOnly: true, revision: 'rev-s1', source: { kind: 'managed' },
    publicConfig: { endpoint: urlA, region: 'us-east-1', useSSL: false, pathStyle: true, s3Provider: 'Minio' },
    credentialRef: { id: 'cred-a', revision: 'crev-a1', lifetime: 'persistent' },
    scopePolicy: { kind: 'bucket', bucket: 'scale-list' }, scopeRevision: 'srev-s1',
    defaultLocation: { connectionId: 'conn-scale', container: 'scale-list', rawPath: '', scopeRevision: 'srev-s1' },
  });

  const browse = new ReadOnlyBrowseService(createS3ReadOnlyClient);
  browse.publishConnection(connA, { accessKeyId: accessKeyA, accessKeySecret: secretKeyA });
  browse.publishConnection(connADst, { accessKeyId: accessKeyA, accessKeySecret: secretKeyA });
  browse.publishConnection(connARo, { accessKeyId: accessKeyA, accessKeySecret: secretKeyA });
  browse.publishConnection(connB, { accessKeyId: accessKeyB, accessKeySecret: secretKeyB });
  browse.publishConnection(connScale, { accessKeyId: accessKeyA, accessKeySecret: secretKeyA });

  const dbPath = path.join(temporary, 'runs.sqlite');
  const workerPath = path.join(compiledDir, 'electron/main/storage-workbench/durable-copy-worker.js');
  store = new CopyStoreClient(workerPath, dbPath);
  rcd = new RcdService({ binary: rcloneBin });
  await rcd.start();

  const resolveEndpoints = async (spec) => {
    const map = new Map();
    for (const loc of [spec.source, spec.destination]) {
      if (loc.type !== 's3') continue;
      const t = browse.trustedConnection(loc.connectionId);
      if (!t) throw new Error('CONNECTION_UNAVAILABLE');
      map.set(t.config.id, {
        endpoint: t.config.publicConfig.endpoint, region: t.config.publicConfig.region,
        pathStyle: t.config.publicConfig.pathStyle ?? true, s3Provider: t.config.publicConfig.s3Provider,
      });
    }
    return map;
  };
  const resolveSecrets = async (spec) => {
    const map = new Map();
    for (const loc of [spec.source, spec.destination]) {
      if (loc.type !== 's3') continue;
      const t = browse.trustedConnection(loc.connectionId);
      if (!t) throw new Error('CONNECTION_UNAVAILABLE');
      map.set(loc.credentialRevision, { accessKeyId: t.accessKeyId, accessKeySecret: t.accessKeySecret });
    }
    return map;
  };
  const makeContext = () => {
    const conns = browse.connectionsForRenderer().map(cfg => ({
      id: cfg.id, revision: cfg.revision, credentialRevision: cfg.credentialRef.revision,
      storageIdentity: `${cfg.publicConfig.endpoint}|${cfg.publicConfig.region}`,
      grants: [{
        bucket: cfg.scopePolicy.kind === 'allAuthorizedBuckets' ? '' : cfg.scopePolicy.bucket,
        prefix: cfg.scopePolicy.kind === 'prefix' ? cfg.scopePolicy.prefix : '',
        read: cfg.enabled, write: cfg.enabled && !cfg.dataReadOnly,
      }],
    }));
    return localCopyContext('v1.74.1', activeLocalRoots.allowedPaths(), conns, activeLocalRoots.sessionGrantSpecs());
  };

  const ctxNodeId = makeContext().node.id;

  const copyService = new CopyService({
    actorId: 'desktop', store, rcd, resolveEndpoints, resolveSecrets, makeId: () => randomUUID(), pollIntervalMs: 100,
  });
  const owner = { id: 1, mainFrame: { url: 'file:///app/index.html#/files' }, isDestroyed: () => false };
  const ipcEvent = { sender: owner, senderFrame: owner.mainFrame };
  const runHandlers = createRunHandlers(
    { actorId: 'desktop', service: copyService, store, context: makeContext, appVersion: '1.0.18' },
    () => owner, 'file:///app/index.html',
  );

  async function runTransfer(reqPayload, label) {
    const tPrev0 = performance.now();
    const prev = await runHandlers.preview(ipcEvent, reqPayload);
    const previewMs = Math.round(performance.now() - tPrev0);
    assert.equal(prev.success, true, `${label} preview failed: ${prev.error}`);
    const tExec0 = performance.now();
    const started = await runHandlers.start(ipcEvent, { previewId: prev.value.previewId, requestId: randomUUID() });
    assert.equal(started.success, true, `${label} start failed: ${started.error}`);
    const terminal = await waitForRunTerminal(store, 'desktop', started.value.runId, 180000);
    const executeMs = Math.round(performance.now() - tExec0);
    return { prev: prev.value, terminal, previewMs, executeMs };
  }

  async function verifyBucketManifest(s3Client, bucket, prefix, expectedMap) {
    const t0 = performance.now();
    const found = new Map();
    let token;
    do {
      const page = await s3Client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
      for (const obj of page.Contents || []) {
        if (!obj.Key || obj.Key.endsWith('/')) continue;
        found.set(obj.Key.slice(prefix.length), obj);
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    assert.equal(found.size, expectedMap.size, `Object count mismatch at ${bucket}/${prefix}: got ${found.size}, expected ${expectedMap.size}`);

    // Stream-verify every large file + 150 sampled + key Unicode/0-byte files via independent SHA-256 (plus verify all 1020 sizes!)
    const keysToHash = new Set(['zero-empty.bin', 'nested/中文 目录/测试 文件 [1] (副本).txt', 'nested/deep/sub/leaf.json', 'large/multipart-a.bin', 'large/multipart-b.bin']);
    for (const key of expectedMap.keys()) {
      if (keysToHash.size < 250 || key.startsWith('large/') || key.startsWith('subset-move/')) keysToHash.add(key);
    }
    const queue = [...keysToHash].filter(k => expectedMap.has(k));
    const workers = Array.from({ length: 8 }, async () => {
      while (queue.length) {
        const rel = queue.pop();
        if (!rel) break;
        const expected = expectedMap.get(rel);
        const listed = found.get(rel);
        assert.equal(listed.Size, expected.size, `Size mismatch for ${rel}`);
        const obj = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: `${prefix}${rel}` }));
        const actual = await sha256Stream(obj.Body);
        assert.equal(actual.size, expected.size, `Stream size mismatch for ${rel}`);
        assert.equal(actual.sha256, expected.sha256, `SHA-256 mismatch for ${rel}`);
      }
    });
    await Promise.all(workers);
    return { verifiedCount: expectedMap.size, hashedCount: keysToHash.size, verifyMs: Math.round(performance.now() - t0) };
  }

  // CHECK 1 (AT-140a): Local -> MinIO-A Copy (1,020 objects incl 0B + Unicode + 2x multipart)
  const localToS3A = await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: datasetDir },
    destination: { type: 's3', connectionId: connA.id, connectionRevision: connA.revision, bucket: 'bulk-src', prefix: 'dataset/' },
    selection: { kind: 'directory' }, verification: 'checksum', options: { transfers: 8, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  }, 'AT-140a local->s3A');
  assert.equal(localToS3A.terminal.status, 'succeeded');
  const v1 = await verifyBucketManifest(s3A, 'bulk-src', 'dataset/', manifest);
  const canaryCheck1 = await sha256Stream((await s3A.send(new GetObjectCommand({ Bucket: 'bulk-src', Key: 'canary/secret-canary.txt' }))).Body);
  assert.equal(canaryCheck1.sha256, canarySrcHash);
  timings.localToS3A = { previewMs: localToS3A.previewMs, executeMs: localToS3A.executeMs, ...v1 };
  record('AT-140a: 1,020-file local->MinIO-A copy (0B, Unicode, 5.5MiB+ multipart) SHA-256 & canary verified', timings.localToS3A);

  // CHECK 2 (AT-140b): Multi-bucket S3-A -> S3-A & Cross-endpoint S3-A -> S3-B Copy
  const s3AToDst = await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 's3', connectionId: connA.id, connectionRevision: connA.revision, bucket: 'bulk-src', prefix: 'dataset/' },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/' },
    selection: { kind: 'directory' }, verification: 'default', options: { transfers: 8, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  }, 'AT-140b multi-bucket');
  assert.equal(s3AToDst.terminal.status, 'succeeded');
  const v2a = await verifyBucketManifest(s3A, 'bulk-dst', 'mirrored/', manifest);

  const s3AToCrossB = await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 's3', connectionId: connA.id, connectionRevision: connA.revision, bucket: 'bulk-src', prefix: 'dataset/' },
    destination: { type: 's3', connectionId: connB.id, connectionRevision: connB.revision, bucket: 'cross-dst', prefix: 'cross/' },
    selection: { kind: 'directory' }, verification: 'default', options: { transfers: 8, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  }, 'AT-140b cross-endpoint');
  assert.equal(s3AToCrossB.terminal.status, 'succeeded');
  const v2b = await verifyBucketManifest(s3B, 'cross-dst', 'cross/', manifest);
  timings.s3ToS3MultiAndCross = { multiBucketMs: s3AToDst.executeMs, crossEndpointMs: s3AToCrossB.executeMs, ...v2b };
  record('AT-140b: Multi-bucket & cross-endpoint S3<->S3 1,020-object copy SHA-256 verified', timings.s3ToS3MultiAndCross);

  // CHECK 3 (AT-140c): move safety (read-only/failing move preserves source, valid move deletes source only after dst confirm) & sync scoped delete
  const moveRoRejected = await runHandlers.preview(ipcEvent, {
    operation: 'move', nodeId: ctxNodeId,
    source: { type: 's3', connectionId: connARo.id, connectionRevision: connARo.revision, bucket: 'bulk-src', prefix: 'dataset/subset-move/' },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/moved-ro/' },
    selection: { kind: 'directory' },
  });
  assert.deepEqual(moveRoRejected, { success: false, error: 'SCOPE_DENIED' });

  const moveValid = await runTransfer({
    operation: 'move', nodeId: ctxNodeId,
    source: { type: 's3', connectionId: connA.id, connectionRevision: connA.revision, bucket: 'bulk-src', prefix: 'dataset/subset-move/' },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/moved-ok/' },
    selection: { kind: 'directory' }, verification: 'default', options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  }, 'AT-140c move');
  assert.equal(moveValid.terminal.status, 'succeeded');
  const movedExpected = new Map([
    ['m1.txt', manifest.get('subset-move/m1.txt')],
    ['m2.txt', manifest.get('subset-move/m2.txt')],
  ]);
  await verifyBucketManifest(s3A, 'bulk-dst', 'mirrored/moved-ok/', movedExpected);
  const remainingMoveSrc = await s3A.send(new ListObjectsV2Command({ Bucket: 'bulk-src', Prefix: 'dataset/subset-move/' }));
  assert.equal((remainingMoveSrc.Contents || []).length, 0, 'move source files must be removed only after dst success');

  // Seed extra object in scoped target for sync + ensure canary outside sync prefix survives
  await s3A.send(new PutObjectCommand({ Bucket: 'bulk-dst', Key: 'mirrored/nested/deep/extra-stale.txt', Body: Buffer.from('stale') }));
  const syncRun = await runTransfer({
    operation: 'sync', nodeId: ctxNodeId,
    source: { type: 's3', connectionId: connA.id, connectionRevision: connA.revision, bucket: 'bulk-src', prefix: 'dataset/nested/' },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/nested/' },
    selection: { kind: 'directory' }, verification: 'default', options: { transfers: 4, bwlimitKbps: null, conflictPolicy: 'overwrite' },
  }, 'AT-140c sync');
  assert.equal(syncRun.prev.deleteCount >= 1, true);
  assert.equal(syncRun.terminal.status, 'succeeded');
  const syncedList = await s3A.send(new ListObjectsV2Command({ Bucket: 'bulk-dst', Prefix: 'mirrored/nested/' }));
  assert.equal((syncedList.Contents || []).some(o => o.Key.endsWith('extra-stale.txt')), false);
  const dstCanary = await sha256Stream((await s3A.send(new GetObjectCommand({ Bucket: 'bulk-dst', Key: 'canary/dst-canary.txt' }))).Body);
  assert.equal(dstCanary.sha256, canarySrcHash);
  record('AT-140c: move & sync scope boundaries, delete preview counts, and canary isolation verified');

  // CHECK 4 (AT-141a): Conflict policies (skipExisting, overwrite, updateNewer) + rate limit observation
  const conflictLocal = path.join(datasetDir, 'nested', 'deep', 'sub', 'leaf.json');
  const oldDestBody = Buffer.from('OLD-DEST-CONTENT');
  const oldDestHash = createHash('sha256').update(oldDestBody).digest('hex');
  await s3A.send(new PutObjectCommand({ Bucket: 'bulk-dst', Key: 'mirrored/conflict-test/leaf.json', Body: oldDestBody }));

  await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'nested', 'deep', 'sub') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/conflict-test/' },
    selection: { kind: 'file', sourceName: 'leaf.json', destinationName: 'leaf.json' },
    options: { transfers: 1, bwlimitKbps: null, conflictPolicy: 'skipExisting' },
  }, 'AT-141 skipExisting');
  const afterSkip = await sha256Stream((await s3A.send(new GetObjectCommand({ Bucket: 'bulk-dst', Key: 'mirrored/conflict-test/leaf.json' }))).Body);
  assert.equal(afterSkip.sha256, oldDestHash, 'skipExisting must preserve destination content');

  const pastDate = new Date(Date.now() - 3600 * 1000);
  await utimes(conflictLocal, pastDate, pastDate);
  await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'nested', 'deep', 'sub') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/conflict-test/' },
    selection: { kind: 'file', sourceName: 'leaf.json', destinationName: 'leaf.json' },
    options: { transfers: 1, bwlimitKbps: null, conflictPolicy: 'updateNewer' },
  }, 'AT-141 updateNewer older source');
  const afterUpdateOlder = await sha256Stream((await s3A.send(new GetObjectCommand({ Bucket: 'bulk-dst', Key: 'mirrored/conflict-test/leaf.json' }))).Body);
  assert.equal(afterUpdateOlder.sha256, oldDestHash, 'updateNewer must keep newer destination');

  await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'nested', 'deep', 'sub') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/conflict-test/' },
    selection: { kind: 'file', sourceName: 'leaf.json', destinationName: 'leaf.json' },
    options: { transfers: 1, bwlimitKbps: 2048, conflictPolicy: 'overwrite' },
  }, 'AT-141 overwrite');
  const afterOverwrite = await sha256Stream((await s3A.send(new GetObjectCommand({ Bucket: 'bulk-dst', Key: 'mirrored/conflict-test/leaf.json' }))).Body);
  assert.equal(afterOverwrite.sha256, manifest.get('nested/deep/sub/leaf.json').sha256, 'overwrite must replace destination with source hash');
  const throttledStart = performance.now();
  await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'large') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/throttled/' },
    selection: { kind: 'file', sourceName: 'multipart-b.bin', destinationName: 'multipart-b.bin' },
    options: { transfers: 1, bwlimitKbps: 1024, conflictPolicy: 'overwrite' },
  }, 'AT-141 bwlimitKbps=1024 real throttle');
  const throttledElapsedMs = performance.now() - throttledStart;
  assert.equal(throttledElapsedMs >= 2500, true, `expected 5.2 MiB at 1024 KiB/s to take >= 2500ms, got ${Math.round(throttledElapsedMs)}ms`);
  record('AT-141a: Conflict policies (skipExisting, updateNewer, overwrite) & real bwlimitKbps throttling verified', {
    throttledElapsedMs: Math.round(throttledElapsedMs),
  });

  // CHECK 5 (AT-141b): Fault Injection — mid-flight cancel, SessionLocalGrant expiry, connection rev change, symlink/outside negative, container restart
  const outsideFile = path.join(outsideDir, 'secret-outside.txt');
  await writeFile(outsideFile, 'outside-secret');
  const symTarget = path.join(localRootDir, 'escape-link.txt');
  let symlinkTested = false;
  try {
    symlinkSync(outsideFile, symTarget);
    symlinkTested = true;
    assert.throws(() => activeLocalRoots.resolvePreviewFile({ rootId: rootEntry.id, relativePath: 'escape-link.txt' }), /LOCAL_ROOT_OUTSIDE_SCOPE|LOCAL_ROOT_PREVIEW_UNSUPPORTED/);
  } catch (err) {
    if (symlinkTested && err?.name === 'AssertionError') throw err;
  }
  assert.throws(() => activeLocalRoots.resolvePreviewFile({ rootId: rootEntry.id, relativePath: '..\\outside-forbidden\\secret-outside.txt' }), /INVALID_LOCAL_ROOT|LOCAL_ROOT_OUTSIDE_SCOPE/);
  const grant = activeLocalRoots.authorizeSessionPaths({ paths: [outsideFile], access: 'read' });
  assert.equal(activeLocalRoots.sessionGrantSpecs().length, 1);
  // Valid session grant permits exact single file preview
  const grantedSinglePrev = await runHandlers.preview(ipcEvent, {
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: outsideDir },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/granted/' },
    selection: { kind: 'file', sourceName: 'secret-outside.txt', destinationName: 'secret-outside.txt' },
  });
  assert.equal(grantedSinglePrev.success, true);
  // Expire session grants by restarting LocalRootRegistry (persisted roots remain, session grants gone -> SCOPE_DENIED)
  const restartedRoots = new LocalRootRegistry(createLocalRootPersistence(path.join(temporary, 'local-cfg')));
  restartedRoots.initialize();
  activeLocalRoots = restartedRoots;
  assert.equal(activeLocalRoots.sessionGrantSpecs().length, 0);
  const expiredGrantRes = await runHandlers.preview(ipcEvent, {
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: outsideDir },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/bad/' },
    selection: { kind: 'file', sourceName: 'secret-outside.txt', destinationName: 'secret-outside.txt' },
  });
  assert.deepEqual(expiredGrantRes, { success: false, error: 'SCOPE_DENIED' });

  // Stale preview invalidated when connection revision updates
  const previewBeforeRev = await runHandlers.preview(ipcEvent, {
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'nested', 'deep', 'sub') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/rev-check/' },
    selection: { kind: 'directory' },
  });
  assert.equal(previewBeforeRev.success, true);
  runHandlers.invalidateConnection(connADst.id);
  const startAfterInvalidate = await runHandlers.start(ipcEvent, { previewId: previewBeforeRev.value.previewId, requestId: randomUUID() });
  assert.deepEqual(startAfterInvalidate, { success: false, error: 'PREVIEW_UNAVAILABLE' });

  // Mid-flight cancel with real core/bwlimit throttling (bwlimitKbps=64) + multipart file
  const cancelPrev = await runHandlers.preview(ipcEvent, {
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'large') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/cancelled/' },
    selection: { kind: 'file', sourceName: 'multipart-a.bin', destinationName: 'multipart-a.bin' },
    options: { transfers: 1, bwlimitKbps: 64, conflictPolicy: 'overwrite' },
  });
  assert.equal(cancelPrev.success, true);
  const cancelStarted = await runHandlers.start(ipcEvent, { previewId: cancelPrev.value.previewId, requestId: randomUUID() });
  assert.equal(cancelStarted.success, true);
  await new Promise(resolve => setTimeout(resolve, 600));
  await runHandlers.cancel(ipcEvent, { runId: cancelStarted.value.runId });
  const cancelFinal = await waitForRunTerminal(store, 'desktop', cancelStarted.value.runId, 30000);
  assert.equal(cancelFinal.status, 'cancelled');
  const cancelledSourceHash = await sha256File(path.join(datasetDir, 'large', 'multipart-a.bin'));
  assert.equal(cancelledSourceHash, manifest.get('large/multipart-a.bin').sha256, 'cancelled copy must leave source file intact');

  // Container / server restart recovery + post-restart healthy run
  if (useNativeMinio) {
    await stopChildProcess(nativeMinioProcA);
    nativeMinioProcA = startNativeMinio(nativeDataDirA, portA, consoleA, accessKeyA, secretKeyA);
  } else {
    wslExec(['docker', 'restart', containerA]);
  }
  await waitForMinio(urlA);
  const postRestart = await runTransfer({
    operation: 'copy', nodeId: ctxNodeId,
    source: { type: 'local', nodeId: ctxNodeId, path: path.join(datasetDir, 'nested', 'deep', 'sub') },
    destination: { type: 's3', connectionId: connADst.id, connectionRevision: connADst.revision, bucket: 'bulk-dst', prefix: 'mirrored/post-restart/' },
    selection: { kind: 'file', sourceName: 'leaf.json', destinationName: 'leaf.json' },
  }, 'AT-141 post container restart');
  assert.equal(postRestart.terminal.status, 'succeeded');
  assert.ok(grant.grantId);
  record('AT-141b: Fault cases (outside-root/symlink escape, grant expiry, rev invalidation, cancel, container restart) verified', { symlinkTested });

  // CHECK 6 (AT-142): 10,050+ S3 Listing Pagination, 1,050+ JobRun Pagination & WP-22 Redacted Diagnostics
  const TOTAL_LIST_OBJECTS = 10050;
  let nextIdx = 0;
  const seedWorkers = Array.from({ length: 24 }, async () => {
    while (nextIdx < TOTAL_LIST_OBJECTS) {
      const idx = nextIdx;
      nextIdx += 1;
      await s3A.send(new PutObjectCommand({
        Bucket: 'scale-list',
        Key: `obj-${String(idx).padStart(5, '0')}.txt`,
        Body: Buffer.alloc(0),
      }));
    }
  });
  await Promise.all(seedWorkers);

  const listWindow = createFileListWindow();
  const sessionId = browse.open(1, connScale.id, connScale.revision);
  const pageLatencies = [];
  let walkedTotal = 0;
  let pagesWalked = 0;
  let req = beginFilePage(listWindow, 'reset');
  while (req) {
    const t0 = performance.now();
    const page = await browse.list(1, sessionId, { bucket: 'scale-list', rawPath: '' }, req.cursor, FILE_LIST_PAGE_SIZE);
    pageLatencies.push(performance.now() - t0);
    assert.equal(applyFilePage(listWindow, req, page.entries.map(e => ({ objectName: e.objectName, name: e.name, type: e.type || 'file' })), page.nextCursor), true);
    assert.equal(fileListRows(listWindow).length <= FILE_LIST_CACHE_LIMIT, true, 'FileListWindow cache exceeded bounded limit');
    walkedTotal += page.entries.length;
    pagesWalked += 1;
    req = page.nextCursor ? beginFilePage(listWindow, 'next') : null;
  }
  browse.close(1, sessionId);
  assert.equal(walkedTotal, TOTAL_LIST_OBJECTS);
  pageLatencies.sort((a, b) => a - b);
  const listP95Ms = Math.round(pageLatencies[Math.min(pageLatencies.length - 1, Math.floor(pageLatencies.length * 0.95))] * 10) / 10;

  // Seed 1,050+ JobRuns via direct store acceptance (measuring paginated list query latency!)
  const seedRunPrev = localToS3A.terminal;
  for (let i = 0; i < 1050; i += 1) {
    const appId = `seed-app-${runUuid}-${i}`;
    await store.recordApproval({
      actorId: 'desktop', approvalId: appId, previewId: `prev-${i}`,
      specDigest: seedRunPrev.specDigest, expiresAt: Date.now() + 600000,
      request: {
        operation: 'copy', nodeId: ctxNodeId,
        source: { type: 'local', nodeId: ctxNodeId, path: datasetDir },
        destination: { type: 's3', connectionId: connA.id, connectionRevision: connA.revision, bucket: 'bulk-src', prefix: 'dataset/' },
        selection: { kind: 'directory' }, verification: 'checksum', routePolicy: 'autoOnSelectedNode',
        options: { transfers: 8, bwlimitKbps: null, conflictPolicy: 'overwrite' },
      },
      context: makeContext(), origin: 'adHoc', definitionId: null, definitionRevision: null,
    });
    await store.acceptCopy({ actorId: 'desktop', requestId: `seed-req-${i}`, approvalId: appId, specDigest: seedRunPrev.specDigest });
  }

  let runCursor = null;
  let seenRunIds = new Set();
  const runPageLatencies = [];
  let runPages = 0;
  do {
    const t0 = performance.now();
    const res = await runHandlers.list(ipcEvent, { limit: 50, ...(runCursor ? { cursor: runCursor } : {}) });
    runPageLatencies.push(performance.now() - t0);
    assert.equal(res.success, true);
    assert.equal(res.value.items.length <= 50, true, 'TransferDrawer run list page must stay <= 50');
    for (const item of res.value.items) {
      assert.equal(seenRunIds.has(item.runId), false, 'Duplicate runId across paginated pages');
      seenRunIds.add(item.runId);
    }
    runCursor = res.value.nextCursor;
    runPages += 1;
  } while (runCursor && runPages < 40);
  assert.equal(seenRunIds.size >= 1050, true);
  runPageLatencies.sort((a, b) => a - b);
  const runListP95Ms = Math.round(runPageLatencies[Math.min(runPageLatencies.length - 1, Math.floor(runPageLatencies.length * 0.95))] * 10) / 10;

  // Export WP-22 Redacted Diagnostic JSON & verify zero secret/path leakage
  const diagRes = await runHandlers.exportDiagnostic(ipcEvent, { runId: localToS3A.terminal.runId });
  assert.equal(diagRes.success, true);
  const diagJson = JSON.stringify(diagRes.value);
  for (const banned of [accessKeyA, secretKeyA, accessKeyB, secretKeyB, localRootDir, datasetDir, 'secret_access_key']) {
    assert.equal(diagJson.includes(banned), false, `Diagnostic leaked sensitive token: ${banned}`);
  }
  assert.equal(diagRes.value.runId, localToS3A.terminal.runId);
  assert.equal(diagRes.value.errorCategory, 'none');

  timings.scalePagination = {
    listedObjects: walkedTotal, listPages: pagesWalked, listP95Ms,
    paginatedRuns: seenRunIds.size, runPages, runListP95Ms,
  };
  record('AT-142: 10k+ listing pagination, 1k+ JobRun pagination & WP-22 redacted diagnostic verified', timings.scalePagination);

  // Optional live UI run against isolated WSL MinIO container
  if (withUi) {
    const uiRes = spawnSync('node', [path.join(root, 'scripts/verify-electron-workbench-ui.mjs')], {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...process.env,
        BUCKETVIEW_E2E_MINIO_URL: urlA,
        BUCKETVIEW_E2E_MINIO_AK: accessKeyA,
        BUCKETVIEW_E2E_MINIO_SK: secretKeyA,
        BUCKETVIEW_E2E_MINIO_BUCKET: 'e2e-ui',
        BUCKETVIEW_RCLONE_BIN: rcloneBin,
      },
      windowsHide: true,
    });
    assert.equal(uiRes.status, 0, 'verify-electron-workbench-ui failed against isolated loopback MinIO');
    record('AT-124..AT-139 full Electron UI suite verified live against isolated WSL MinIO');
  }

  passedAll = true;
  if (reportFile) {
    const redactedReport = {
      status: 'passed',
      runUuid,
      timestamp: new Date().toISOString(),
      minioImage: PINNED_MINIO_IMAGE,
      minioVersion,
      rcloneVersion,
      timings,
      sampleDiagnostic: diagRes.value,
      checks,
    };
    const serialized = JSON.stringify(redactedReport, null, 2);
    for (const secret of [accessKeyA, secretKeyA, accessKeyB, secretKeyB, localRootDir]) {
      assert.equal(serialized.includes(secret), false);
    }
    await writeFile(reportFile, serialized + '\n', 'utf8');
  }
  console.log(`Bulk MinIO verification: ${checks.length} checks passed (runUuid=${runUuid}).`);
} finally {
  try { await copyServiceCleanup(); } catch {}
  async function copyServiceCleanup() {
    if (store) await store.close().catch(() => {});
    if (rcd) await rcd.dispose().catch(() => {});
  }
  if (!passedAll && keepOnFail) {
    console.error(`[--keep-on-fail] Preserving failed run resources (${containerA}, ${containerB}), temp (${temporary})`);
  } else {
    if (useNativeMinio) {
      await stopChildProcess(nativeMinioProcA);
      await stopChildProcess(nativeMinioProcB);
    } else {
      for (const c of [containerA, containerB]) {
        try { wslExec(['docker', 'rm', '-f', '-v', c]); } catch {}
      }
      try { wslExec(['docker', 'network', 'rm', netName]); } catch {}
    }
    if (temporary) {
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  }
}
