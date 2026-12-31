import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const electronExecutable = require('electron');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10
    : Math.round(sorted[mid] * 10) / 10;
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return Math.round(sorted[idx] * 100) / 100;
}

function measureEntryPayload(htmlFile) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const distDir = path.dirname(htmlFile);
  const jsFiles = [];
  const cssFiles = [];
  for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
    jsFiles.push(match[1]);
  }
  for (const match of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)) {
    jsFiles.push(match[1]);
  }
  for (const match of html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)) {
    cssFiles.push(match[1]);
  }
  const sumBytes = relList => {
    const seen = new Set();
    let total = 0;
    const files = [];
    for (const rel of relList) {
      const resolved = path.resolve(distDir, rel);
      if (seen.has(resolved) || !fs.existsSync(resolved)) continue;
      seen.add(resolved);
      const size = fs.statSync(resolved).size;
      total += size;
      files.push({ file: path.basename(resolved), bytes: size });
    }
    return { totalBytes: total, files };
  };
  return {
    js: sumBytes(jsFiles),
    css: sumBytes(cssFiles),
  };
}

async function measureColdStart(iterations = 3) {
  const runs = [];
  for (let i = 0; i < iterations; i += 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bv-coldstart-'));
    const env = { ...process.env, BUCKETVIEW_CDP: '1', BUCKETVIEW_USE_MOCK_KEYCHAIN: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.VITE_DEV_SERVER_URL;
    const output = await new Promise(resolve => {
      let buf = '';
      const child = spawn(
        electronExecutable,
        [path.join(root, 'dist-electron/main/index.js'), `--user-data-dir=${dir}`],
        { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve(buf);
      }, 12000);
      const onChunk = chunk => {
        buf += chunk.toString();
        if (buf.includes('main-window-shown')) {
          setTimeout(() => {
            clearTimeout(timer);
            try { child.kill(); } catch {}
          }, 150);
        }
      };
      child.stdout.on('data', onChunk);
      child.stderr.on('data', onChunk);
      child.on('close', () => {
        clearTimeout(timer);
        resolve(buf);
      });
    });
    const stages = {};
    for (const line of output.split(/\r?\n/)) {
      const idx = line.indexOf('[startup] ');
      if (idx === -1) continue;
      const tail = line.slice(idx + '[startup] '.length);
      const spaceIdx = tail.indexOf(' ');
      if (spaceIdx === -1) continue;
      const stage = tail.slice(0, spaceIdx).trim();
      try {
        const meta = JSON.parse(tail.slice(spaceIdx + 1));
        if (typeof meta.elapsedMs === 'number') stages[stage] = meta.elapsedMs;
      } catch {}
    }
    runs.push(stages);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  const summary = {};
  for (const key of ['app-ready', 'create-window', 'preload-ready', 'renderer-app-created', 'renderer-next-tick', 'renderer-first-render', 'main-window-shown']) {
    const vals = runs.map(r => r[key]).filter(v => typeof v === 'number');
    if (vals.length) summary[key] = { medianMs: median(vals), samples: vals };
  }
  return summary;
}

function measureHotPaths() {
  fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(root, '.tmp', 'bv-hotpath-'));
  try {
    const electronRequire = createRequire(require.resolve('electron/package.json'));
    const nodeTypes = path.dirname(path.dirname(electronRequire.resolve('@types/node/package.json')));
    const compiled = path.join(tempDir, 'compiled');
    const program = ts.createProgram([
      path.join(root, 'electron/main/storage-workbench/local-roots.ts'),
      path.join(root, 'electron/main/storage-workbench/durable-copy-store.ts'),
      path.join(root, 'electron/common/storage-workbench/copy-spec.ts'),
      path.join(root, 'src/common/directory-display-format.ts'),
    ], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      outDir: compiled,
      rootDir: root,
      types: ['node'],
      typeRoots: [nodeTypes],
    });
    program.emit();
    fs.writeFileSync(path.join(compiled, 'package.json'), '{"type":"commonjs"}\n');
    const req = createRequire(path.join(compiled, 'index.cjs'));

    // 1. LocalRootRegistry.listEntries over 500 subdirs + 500 files
    const { LocalRootRegistry } = req('./electron/main/storage-workbench/local-roots.js');
    const rootFolder = path.join(tempDir, 'local-fixture');
    fs.mkdirSync(rootFolder, { recursive: true });
    for (let i = 0; i < 500; i += 1) {
      fs.mkdirSync(path.join(rootFolder, `dir-${String(i).padStart(4, '0')}`));
      fs.writeFileSync(path.join(rootFolder, `file-${String(i).padStart(4, '0')}.txt`), 'x');
    }
    let statCalls = 0;
    let realpathCalls = 0;
    const instrumentedProbe = {
      stat: target => { statCalls += 1; return fs.statSync(target); },
      access: (target, mode) => fs.accessSync(target, mode),
      realpath: target => { realpathCalls += 1; return fs.realpathSync.native(target); },
      readdir: target => fs.readdirSync(target, { withFileTypes: true }),
    };
    let persisted = null;
    const registry = new LocalRootRegistry(
      { read: () => persisted, write: c => { persisted = c; } },
      instrumentedProbe,
    );
    registry.initialize();
    const added = registry.add({ path: rootFolder, label: 'PerfRoot' });
    statCalls = 0;
    realpathCalls = 0;
    const listSamples = [];
    for (let iter = 0; iter < 20; iter += 1) {
      const t0 = performance.now();
      const page = registry.listEntries({ rootId: added.id, relativePath: '', cursor: null, pageSize: 500 });
      listSamples.push(performance.now() - t0);
      if (page.entries.length !== 500) throw new Error('Unexpected entry count');
    }

    // 2. Sibling directory prefix clustering over 1000 folders
    const { formatSiblingDirectoryNames } = req('./src/common/directory-display-format.js');
    const dirNames = Array.from({ length: 1000 }, (_, idx) =>
      `project-archive-2026-production-cluster-${String(idx % 8)}-shard-${String(idx).padStart(4, '0')}`,
    );
    const clusterSamples = [];
    for (let iter = 0; iter < 20; iter += 1) {
      const t0 = performance.now();
      formatSiblingDirectoryNames(dirNames, 28);
      clusterSamples.push(performance.now() - t0);
    }

    // 3. DurableCopyStore SQLite hot path inside Electron Node ABI
    const runnerScript = path.join(tempDir, 'sqlite-bench.cjs');
    fs.writeFileSync(runnerScript, `
      const path = require('node:path');
      const { DurableCopyStore } = require(${JSON.stringify(path.join(compiled, 'electron/main/storage-workbench/durable-copy-store.js'))});
      const { createCopyExecutionSpec } = require(${JSON.stringify(path.join(compiled, 'electron/common/storage-workbench/copy-spec.js'))});
      const dbPath = path.join(${JSON.stringify(tempDir)}, 'bench.sqlite');
      const store = new DurableCopyStore(dbPath);
      const localRoot = process.platform === 'win32' ? 'C:\\\\bench' : '/tmp/bench';
      const context = {
        node: {
          id: 'desktop', mode: 'local', platform: process.platform === 'win32' ? 'win32' : 'posix',
          ready: true, engineVersion: '1.74.1', capabilityRevision: 'cap-1',
          supportedBackends: ['s3', 'local'], localRoots: [localRoot]
        },
        connections: [
          { id: 'src', revision: 'r1', credentialRevision: 'c1', storageIdentity: 'ep1', grants: [{ bucket: 'b1', prefix: '', read: true, write: true }] }
        ]
      };
      const reqSpec = {
        operation: 'copy', nodeId: 'desktop', selection: { kind: 'file', sourceName: 'video.mp4', destinationName: 'video.mp4' },
        source: { type: 's3', connectionId: 'src', connectionRevision: 'r1', bucket: 'b1', prefix: '' },
        destination: { type: 'local', nodeId: 'desktop', path: localRoot }
      };
      const digest = createCopyExecutionSpec(reqSpec, context).digest;
      let activeRunId = '';
      for (let i = 0; i < 60; i++) {
        const appId = 'app-' + i;
        store.recordApproval({ actorId: 'desktop', approvalId: appId, previewId: 'p-' + i, specDigest: digest, expiresAt: Date.now() + 600000, request: reqSpec, context });
        const seeds = i === 59 ? Array.from({ length: 200 }, (_, k) => ({ relPath: 'item-' + k + '.bin', size: 1024, plannedAction: 'add' })) : undefined;
        const run = store.acceptCopy({ actorId: 'desktop', requestId: 'req-' + i, approvalId: appId, specDigest: digest, ...(seeds ? { seedItems: seeds } : {}) });
        store.claimQueued({ actorId: 'desktop', runId: run.runId });
        store.markSubmitted({ actorId: 'desktop', runId: run.runId, engineJobId: 'j-' + i });
        store.markRunning({ actorId: 'desktop', runId: run.runId });
        if (i < 59) store.markFinished({ actorId: 'desktop', runId: run.runId, status: 'succeeded', errorCode: null });
        else activeRunId = run.runId;
      }
      const tProg0 = performance.now();
      for (let i = 0; i < 500; i++) {
        store.markProgress({ actorId: 'desktop', runId: activeRunId, stats: { bytes: i * 1024, transfers: 1, checks: 0, errors: 0, speed: 2048, eta: 5, elapsed: 1 } });
      }
      const markProgress500Ms = Math.round((performance.now() - tProg0) * 100) / 100;

      const tList0 = performance.now();
      for (let i = 0; i < 200; i++) {
        store.listRuns({ actorId: 'desktop', limit: 50 });
      }
      const listRuns200Ms = Math.round((performance.now() - tList0) * 100) / 100;

      const batch = Array.from({ length: 50 }, (_, k) => ({ relPath: 'item-' + k + '.bin', size: 1024, outcome: 'succeeded', bytesTransferred: 1024 }));
      const tLedUp0 = performance.now();
      for (let i = 0; i < 100; i++) {
        store.upsertLedgerItems({ actorId: 'desktop', runId: activeRunId, items: batch, totalObservedCount: 200 });
      }
      const upsertLedger100Ms = Math.round((performance.now() - tLedUp0) * 100) / 100;

      const tLedList0 = performance.now();
      for (let i = 0; i < 200; i++) {
        store.listLedger({ actorId: 'desktop', runId: activeRunId, filter: 'all', limit: 200, offset: 0 });
      }
      const listLedger200Ms = Math.round((performance.now() - tLedList0) * 100) / 100;
      store.close();
      console.log('SQLITE_BENCH=' + JSON.stringify({ markProgress500Ms, listRuns200Ms, upsertLedger100Ms, listLedger200Ms }));
    `);
    const sqliteRes = spawnSync(electronExecutable, [runnerScript], {
      cwd: root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      encoding: 'utf8',
    });
    if (sqliteRes.status !== 0) {
      throw new Error(`SQLite bench failed: ${sqliteRes.stderr}`);
    }
    const sqliteLine = sqliteRes.stdout.split(/\r?\n/).find(l => l.startsWith('SQLITE_BENCH='));
    const sqliteStats = sqliteLine ? JSON.parse(sqliteLine.slice('SQLITE_BENCH='.length)) : {};

    return {
      localRootsList1000: {
        medianMs: median(listSamples),
        p95Ms: p95(listSamples),
        statCallsPerList: Math.round(statCalls / 20),
        realpathCallsPerList: Math.round(realpathCalls / 20),
      },
      directoryCluster1000: {
        medianMs: median(clusterSamples),
        p95Ms: p95(clusterSamples),
      },
      sqlite: sqliteStats,
    };
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  }
}

const mainBundleBytes = fs.statSync(path.join(root, 'dist-electron/main/index.js')).size;
const preloadBundleBytes = fs.statSync(path.join(root, 'dist-electron/preload/index.js')).size;
const workerBundleBytes = fs.statSync(path.join(root, 'dist-electron/main/copy-store-worker.cjs')).size;
const indexPayload = measureEntryPayload(path.join(root, 'dist/index.html'));
const previewPayload = measureEntryPayload(path.join(root, 'dist/preview.html'));
const coldStart = await measureColdStart(3);
const hotPaths = measureHotPaths();

console.log(JSON.stringify({
  platform: process.platform,
  arch: process.arch,
  electronBundles: {
    mainBytes: mainBundleBytes,
    preloadBytes: preloadBundleBytes,
    workerBytes: workerBundleBytes,
  },
  indexEntryPayload: indexPayload,
  previewEntryPayload: previewPayload,
  coldStart,
  hotPaths,
}, null, 2));
