import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const playwrightRequire = createRequire(path.join(root, 'tools/ui-lab/package.json'));
const { chromium } = playwrightRequire('playwright-core');
const electronExecutable = require('electron');

const distIndex = path.join(root, 'dist/index.html');
const mainEntry = path.join(root, 'dist-electron/main/index.js');
await access(distIndex);
await access(mainEntry);

const temporary = await mkdtemp(path.join(root, '.tmp', 'electron-workbench-ui-'));
const userDataDir = path.join(temporary, 'user-data');
const localRootDir = path.join(temporary, 'local-root');
const subDir = path.join(localRootDir, 'nested');
const cancelBatchDir = path.join(localRootDir, 'cancel-batch');
await mkdir(userDataDir, { recursive: true });
await mkdir(subDir, { recursive: true });
await mkdir(cancelBatchDir, { recursive: true });
await writeFile(path.join(localRootDir, 'root-note.txt'), 'bucketview-root-file\n', 'utf8');
await writeFile(path.join(localRootDir, 'item-b [1].txt'), 'literal-glob-item\n', 'utf8');
await writeFile(path.join(subDir, 'child-report.csv'), 'id,name\n1,alpha\n', 'utf8');
await Promise.all(
  Array.from({ length: 120 }, (_, idx) =>
    writeFile(path.join(cancelBatchDir, `f-${String(idx).padStart(3, '0')}.txt`), `cancel-payload-${idx}\n`.repeat(200), 'utf8')
  )
);

function tryLoadMinioCredentials() {
  const url = process.env.BUCKETVIEW_E2E_MINIO_URL?.trim();
  const accessKey = process.env.BUCKETVIEW_E2E_MINIO_AK?.trim();
  const secretKey = process.env.BUCKETVIEW_E2E_MINIO_SK?.trim();
  const bucket = process.env.BUCKETVIEW_E2E_MINIO_BUCKET?.trim() || 'vod-mcptest01';
  if (url && accessKey && secretKey) {
    return { url, accessKey, secretKey, bucket };
  }
  return null;
}

async function isReachable(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    await fetch(url, { method: 'HEAD', signal: controller.signal });
    clearTimeout(timer);
    return true;
  } catch {
    return false;
  }
}

const checks = [];
const pageErrors = [];
const consoleErrors = [];
let sessionHandle = null;

const record = label => {
  checks.push(label);
  console.log('PASS ' + label);
};

async function waitForCdp(dir) {
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 150; i += 1) {
    try {
      const content = await readFile(portFile, 'utf8');
      const [portText] = content.trim().split(/\r?\n/);
      const port = Number(portText);
      if (Number.isInteger(port) && port > 0) {
        const httpUrl = `http://127.0.0.1:${port}`;
        const res = await fetch(`${httpUrl}/json/list`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          const targets = await res.json();
          if (Array.isArray(targets) && targets.some(t => t.type === 'page' && t.url.includes('index.html'))) {
            return httpUrl;
          }
        }
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for Electron CDP DevToolsActivePort');
}

async function launchApp() {
  const env = { ...process.env, BUCKETVIEW_CDP: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV_SERVER_URL;
  const child = spawn(
    electronExecutable,
    [mainEntry, `--user-data-dir=${userDataDir}`],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString(); if (chunk.toString().includes('ERROR')) process.stderr.write(`[MAIN ERR] ${chunk}`); });
  let httpUrl;
  try {
    httpUrl = await waitForCdp(userDataDir);
  } catch (err) {
    try { child.kill('SIGKILL'); } catch {}
    throw new Error(`${err.message}\nstderr: ${stderr}`);
  }
  const browser = await chromium.connectOverCDP(httpUrl);
  let win = null;
  for (let i = 0; i < 50 && !win; i += 1) {
    for (const ctx of browser.contexts()) {
      const found = ctx.pages().find(p => p.url().includes('index.html'));
      if (found) { win = found; break; }
    }
    if (!win) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(win, 'Main workbench window did not appear over CDP');
  win.setDefaultTimeout(15000);
  win.on('pageerror', error => pageErrors.push(error.message));
  win.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
      console.error('[RENDERER CONSOLE ERROR]', msg.text());
    }
  });
  await win.waitForLoadState('domcontentloaded');
  return { child, browser, win };
}

async function closeApp(handle) {
  if (!handle) return;
  try {
    const cdp = await handle.browser.newBrowserCDPSession().catch(() => null);
    if (cdp) await cdp.send('Browser.close').catch(() => {});
  } catch {}
  try { await handle.browser.close().catch(() => {}); } catch {}
  if (handle.child && handle.child.exitCode === null) {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 4000);
      handle.child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    if (handle.child.exitCode === null && !handle.child.killed) {
      try { handle.child.kill('SIGKILL'); } catch {}
    }
  }
}

try {
  // 1. Cold start on isolated profile -> AT-121
  sessionHandle = await launchApp();
  let page = sessionHandle.win;

  await page.locator('.workbench-shell').waitFor();
  const bodyText = await page.locator('.workbench-shell').innerText();
  for (const banned of ['Mockup', 'Demo 模式', 'mock', '模拟数据']) {
    assert.equal(bodyText.toLowerCase().includes(banned.toLowerCase()), false, `Unexpected demo text: ${banned}`);
  }
  assert.equal(await page.locator('.connection-item').count(), 0);
  assert.equal(await page.locator('.source-tab').count(), 0);
  record('AT-121a: Default "/" mounts WorkbenchApp with clean state and zero demo banners.');

  // AT-167/AT-168 runtime check: crisp 16px logo-mark titlebar icon, About modal favicon.svg, and native setThemeMode
  const brandMeta = await page.evaluate(() => {
    const tbLogo = document.querySelector('.titlebar-logo');
    const tbRect = tbLogo?.getBoundingClientRect();
    return {
      tbSrc: tbLogo?.getAttribute('src') || '',
      tbComplete: Boolean(tbLogo?.complete && tbLogo?.naturalWidth > 0),
      tbWidth: Math.round(tbRect?.width || 0),
      tbHeight: Math.round(tbRect?.height || 0),
      hasSetThemeMode: typeof window.native?.setThemeMode === 'function',
      lightBg: getComputedStyle(document.body).backgroundColor,
    };
  });
  assert.equal(brandMeta.tbSrc.endsWith('/logo-mark.svg'), true, `Expected /logo-mark.svg in titlebar, got ${brandMeta.tbSrc}`);
  assert.equal(brandMeta.tbComplete, true, 'Titlebar logo-mark.svg must load cleanly');
  assert.equal(brandMeta.tbWidth === 16 && brandMeta.tbHeight === 16, true, `Expected 16x16 titlebar logo, got ${brandMeta.tbWidth}x${brandMeta.tbHeight}`);
  assert.equal(brandMeta.hasSetThemeMode, true, 'window.native.setThemeMode must be exposed');
  assert.equal(brandMeta.lightBg, 'rgb(241, 243, 246)', `Expected light background rgb(241, 243, 246), got ${brandMeta.lightBg}`);
  await page.locator('.titlebar-version').click();
  const aboutDlg = page.getByRole('dialog', { name: '关于 BucketView' });
  await aboutDlg.waitFor();
  const aboutLogoOk = await aboutDlg.locator('.about-logo').evaluate(img => (img.getAttribute('src') || '').endsWith('/favicon.svg') && img.complete && img.naturalWidth > 0);
  assert.equal(aboutLogoOk, true, 'About dialog must render pure vector favicon.svg cleanly');
  await aboutDlg.getByRole('button', { name: '关闭关于弹窗' }).click();
  await aboutDlg.waitFor({ state: 'detached' });
  record('AT-167/AT-168: Titlebar 16px logo-mark.svg, About favicon.svg, light pre-paint #f1f3f6 & setThemeMode verified.');

  // Verify preload bridge isolation: storage queues unused, workbench* exposed
  const bridges = await page.evaluate(() => ({
    browse: typeof window.workbenchBrowse?.connections === 'function',
    browseSearch: typeof window.workbenchBrowse?.search === 'function',
    bookmarks: typeof window.workbenchBookmarks?.list === 'function',
    connSave: typeof window.workbenchConnections?.save === 'function',
    connRemove: typeof window.workbenchConnections?.remove === 'function',
    creds: typeof window.workbenchCredentials?.list === 'function',
    runs: typeof window.workbenchRuns?.preview === 'function',
    rootsList: typeof window.workbenchLocalRoots?.list === 'function',
    rootsEntries: typeof window.workbenchLocalRoots?.listEntries === 'function',
    rootsPreview: typeof window.workbenchLocalRoots?.resolvePreviewFile === 'function',
    defaultDownloadSet: typeof window.workbenchLocalRoots?.setDefaultDownloadDir === 'function',
    s3Create: typeof window.workbenchS3Ops?.createDirectory === 'function',
    s3PreviewDel: typeof window.workbenchS3Ops?.previewDelete === 'function',
    s3ExecDel: typeof window.workbenchS3Ops?.executeDelete === 'function',
    s3SignRead: typeof window.workbenchS3Ops?.signReadUrl === 'function',
    s3HeadObject: typeof window.workbenchS3Ops?.headObject === 'function',
    s3RenameObject: typeof window.workbenchS3Ops?.renameObject === 'function',
    s3UpdateMeta: typeof window.workbenchS3Ops?.updateObjectMetadata === 'function',
    s3PutText: typeof window.workbenchS3Ops?.putTextObject === 'function',
    tasks: typeof window.workbenchTasks?.listTasks === 'function',
    authorizePaths: typeof window.workbenchLocalRoots?.authorizePaths === 'function',
    previewOpen: typeof window.previewWindow?.open === 'function',
  }));
  assert.deepEqual(bridges, {
    browse: true,
    browseSearch: true,
    bookmarks: true,
    connSave: true,
    connRemove: true,
    creds: true,
    runs: true,
    rootsList: true,
    rootsEntries: true,
    rootsPreview: true,
    defaultDownloadSet: true,
    s3Create: true,
    s3PreviewDel: true,
    s3ExecDel: true,
    s3SignRead: true,
    s3HeadObject: true,
    s3RenameObject: true,
    s3UpdateMeta: true,
    s3PutText: true,
    tasks: true,
    authorizePaths: true,
    previewOpen: true,
  });
  record('AT-121b: All workbench IPC bridges including s3Ops, bookmarks, search & previewWindow are exposed.');

  // Seed legacy localStorage BEFORE reloading to verify NO auto-import occurs on startup
  await page.evaluate(() => {
    localStorage.setItem('config', JSON.stringify({
      connections: [{
        id: 'legacy-1',
        endpoint: 'http://127.0.0.1:9999',
        accessKeyId: 'AKIALEGACYTEST',
        accessKeySecret: 'SecretLegacyTest123',
        region: 'us-east-1',
        bucket: 'legacy-bucket',
        useSSL: false,
        pathStyle: true,
        enabled: true,
      }],
    }));
  });
  await page.reload();
  await page.locator('.workbench-shell').waitFor();
  assert.equal(await page.locator('.connection-item').count(), 0);
  record('AT-121c: Legacy localStorage config does not auto-import on reload.');

  // Verify sidebar drag-to-resize, snap-to-collapse, button restore, reload persistence, and double-click reset
  {
    const sidebar = page.locator('aside.connection-sidebar');
    const handle = page.locator('[data-testid="sidebar-resize-handle"]');
    await handle.waitFor();
    const initialSidebarBox = await sidebar.boundingBox();
    assert.ok(initialSidebarBox && Math.abs(initialSidebarBox.width - 176) <= 2, `Expected initial sidebar width ~176, got ${initialSidebarBox?.width}`);

    const dragSidebarTo = async targetX => {
      const box = await handle.boundingBox();
      assert.ok(box, 'Sidebar resize handle boundingBox missing');
      const startX = box.x + box.width / 2;
      const startY = box.y + Math.min(160, box.height / 2);
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(targetX, startY, { steps: 6 });
      await page.mouse.up();
    };

    // Drag right from 176 -> 264
    await dragSidebarTo(264);
    const widenedBox = await sidebar.boundingBox();
    assert.ok(widenedBox && Math.abs(widenedBox.width - 264) <= 3, `Expected widened sidebar width ~264, got ${widenedBox?.width}`);

    // Drag far left (< 96px) -> snaps to collapsed (60px) without losing saved 264px preference
    await dragSidebarTo(44);
    await page.waitForFunction(() => {
      const el = document.querySelector('aside.connection-sidebar');
      return !!el && el.classList.contains('collapsed') && Math.abs(el.getBoundingClientRect().width - 60) <= 2;
    });

    // Expand via toggle button -> restores custom 264px width
    await page.getByRole('button', { name: '展开连接侧栏', exact: true }).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('aside.connection-sidebar');
      return !!el && !el.classList.contains('collapsed') && Math.abs(el.getBoundingClientRect().width - 264) <= 3;
    });

    // Drag from collapsed state out to 242px -> auto-expands and persists across reload
    await page.getByRole('button', { name: '收起连接侧栏', exact: true }).click();
    await page.waitForFunction(() => Math.abs(document.querySelector('aside.connection-sidebar').getBoundingClientRect().width - 60) <= 2);
    await dragSidebarTo(242);
    await page.waitForFunction(() => {
      const el = document.querySelector('aside.connection-sidebar');
      return !!el && !el.classList.contains('collapsed') && Math.abs(el.getBoundingClientRect().width - 242) <= 3;
    });

    await page.reload();
    await page.locator('.workbench-shell').waitFor();
    const persistedBox = await sidebar.boundingBox();
    assert.ok(persistedBox && Math.abs(persistedBox.width - 242) <= 3, `Expected persisted sidebar width ~242 after reload, got ${persistedBox?.width}`);

    // Verify slim custom scrollbar gutter on .connection-groups AND body-teleported .bv-peek-list (<= 8px / <= 6px vs legacy 15-17px Win32 scrollbar)
    const scrollbarMetrics = await page.evaluate(() => {
      const el = document.querySelector('.connection-groups');
      const peekProbe = document.createElement('div');
      peekProbe.className = 'bv-peek-popup';
      peekProbe.innerHTML = '<div class="bv-peek-list" style="height:60px;overflow-y:scroll"><div style="height:240px">x</div></div>';
      document.body.appendChild(peekProbe);
      const peekList = peekProbe.querySelector('.bv-peek-list');
      const peekGutter = peekList.offsetWidth - peekList.clientWidth;
      peekProbe.remove();
      return {
        sidebarGutter: el ? el.offsetWidth - el.clientWidth : 999,
        peekGutter,
      };
    });
    assert.ok(scrollbarMetrics.sidebarGutter <= 8, `Expected slim custom scrollbar gutter <= 8px on .connection-groups, got ${scrollbarMetrics.sidebarGutter}px`);
    assert.ok(scrollbarMetrics.peekGutter <= 6, `Expected slim custom scrollbar gutter <= 6px on teleported .bv-peek-list, got ${scrollbarMetrics.peekGutter}px`);

    // Verify search input with remote toggle retains >= 72px readable width even under <= 1180px narrow viewport
    const narrowSearchInputWidth = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.className = 'pane-toolbar single-toolbar';
      probe.style.width = '760px';
      probe.innerHTML = '<div class="search-field has-remote-toggle"><input /><div class="bv-search-seg"><button>当前列表</button><button>远端检索</button></div></div>';
      document.querySelector('.workbench-shell').appendChild(probe);
      const w = probe.querySelector('input').getBoundingClientRect().width;
      probe.remove();
      return w;
    });
    assert.ok(narrowSearchInputWidth >= 72, `Expected readable search input width >= 72px with remote toggle, got ${narrowSearchInputWidth}px`);

    // Simulate stale Pinia HMR singleton lacking setSidebarWidth -> local ref drag + localStorage fallback still work
    await page.evaluate(() => {
      const pinia = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia;
      const store = pinia?._s?.get('setting');
      if (store) delete store.setSidebarWidth;
    });
    await dragSidebarTo(280);
    const hmrBox = await sidebar.boundingBox();
    assert.ok(hmrBox && Math.abs(hmrBox.width - 280) <= 3, `Expected HMR-resilient sidebar drag ~280, got ${hmrBox?.width}`);
    const savedWidthInStorage = await page.evaluate(() => JSON.parse(localStorage.getItem('setting') || '{}').sidebarWidth);
    assert.ok(Math.abs(savedWidthInStorage - 280) <= 3, `Expected localStorage sidebarWidth ~280, got ${savedWidthInStorage}`);

    // Double-click handle -> resets back to default 176px
    await handle.dblclick();
    await page.waitForFunction(() => Math.abs(document.querySelector('aside.connection-sidebar').getBoundingClientRect().width - 176) <= 2);
    record('AT-121e: Connection sidebar drag-resize (incl. HMR store fallback), snap-collapse/expand, slim scrollbar, reload persistence & double-click reset verified.');
  }

  // Verify /legacy fallback and return via titlebar
  await page.getByRole('button', { name: '配置中心', exact: true }).click();
  await page.getByRole('button', { name: '运行环境与组件' }).click();
  await page.getByRole('button', { name: '打开旧版兼容界面（/legacy）', exact: true }).click();
  await page.locator('.titlebar-switch-btn').waitFor();
  await page.locator('.titlebar-switch-btn').click();
  await page.locator('.workbench-shell').waitFor();
  record('AT-121d: Explicit /legacy fallback and return to workbench work cleanly.');

  // 2. AT-122 & AT-157: Flattened 4-Nav Settings, Vendor Quick Cards, Plugins, Controlled Local Root, Connection Save/Delete & Legacy Import
  await page.getByRole('button', { name: '配置中心', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '配置中心' });
  await settings.waitFor();
  const settingsBox = await settings.boundingBox();
  const doneBtnBox = await settings.getByRole('button', { name: '完成', exact: true }).boundingBox();
  assert.ok(settingsBox && settingsBox.y >= 31, `Expected SettingsDialog below 32px titlebar, got y=${settingsBox?.y}`);
  assert.ok(doneBtnBox && doneBtnBox.y >= 38, `Expected SettingsDialog 完成 button clear of 32px window titleBarOverlay, got y=${doneBtnBox?.y}`);
  assert.equal(await settings.locator('.wb-flat-nav .wb-flat-nav-item').count(), 3);
  assert.equal(await settings.locator('.wb-flat-nav').filter({ hasText: '磁盘挂载' }).count(), 0);

  // Check General & Download Settings & Theme sync
  await settings.getByRole('button', { name: '下载与通用设置' }).click();
  await settings.getByLabel('界面主题').selectOption('dark');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await settings.getByLabel('界面主题').selectOption('light');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
  record('AT-122a: System settings theme mode syncs documentElement data-theme.');

  // Add controlled local root inside 下载与通用设置
  await settings.getByLabel('本地目录绝对路径').fill(localRootDir);
  await settings.getByLabel('本地目录别名').fill('TestRoot');
  await settings.getByRole('button', { name: '添加目录' }).click();
  await settings.getByText(`已登记：${localRootDir}`).waitFor();
  record('AT-122c: Controlled local root registered via UI.');

  // Check Environment & Plugins
  await settings.getByRole('button', { name: '运行环境与组件' }).click();
  await settings.getByRole('heading', { name: '本地虚拟驱动器 (rclone)' }).waitFor();
  record('AT-122b: Plugins tab renders real PluginManager statuses.');

  // AT-157: Verify 5 vendor quick cards & shared credential store subview inside 连接与凭据
  await settings.getByRole('button', { name: /连接与凭据/ }).click();
  assert.equal(await settings.locator('.wb-vendor-card').count(), 5);
  await settings.locator('.wb-vendor-card', { hasText: '阿里云 OSS' }).click();
  assert.equal(await settings.getByLabel('连接 Endpoint').inputValue(), 'https://oss-cn-hangzhou.aliyuncs.com');
  await settings.getByRole('button', { name: /共享凭据库/ }).click();
  await settings.getByRole('heading', { name: '共享凭据库（多连接复用与原子轮换）' }).waitFor();
  await settings.getByRole('button', { name: '返回连接编辑', exact: true }).click();

  // Create & Verify Unlock Challenge, History Restore, Tombstone & Delete on S3 Connection (AT-122d / AT-137 / AT-138)
  await settings.getByRole('button', { name: '新建', exact: true }).click();
  await settings.getByLabel('连接名称').fill('TempS3');
  await settings.getByLabel('连接 Endpoint').fill('https://127.0.0.1:9443');
  await settings.getByLabel('配置 Bucket', { exact: true }).fill('bucket-alpha');
  await settings.getByLabel('Access Key ID').fill('AKIATEMPKEY');
  await settings.getByLabel('Access Key Secret').fill('SecretTempKey1234');
  await settings.getByRole('button', { name: '保存配置', exact: true }).click();
  await settings.getByText(/连接已加密持久化保存/).waitFor();
  assert.equal(await settings.getByRole('button', { name: '验证解锁编辑' }).isVisible(), true);

  // Verify name challenge unlock -> edit -> auto-relock on save
  await settings.getByRole('button', { name: '验证解锁编辑' }).click();
  await settings.getByLabel('确认连接名称').fill('WrongName');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByText(/与目标不一致/).waitFor();
  await settings.getByLabel('确认连接名称').fill('TempS3');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByRole('button', { name: /立即重锁/ }).waitFor();
  await settings.getByLabel('连接分组').fill('edited-grp');
  await settings.getByRole('button', { name: '保存配置', exact: true }).click();
  await settings.getByText(/自动重锁配置/).waitFor();

  // Verify history entry (default-collapsed <details>) + restore increments revision & stays locked
  await settings.locator('[data-testid="connection-history-fold"] summary').click();
  await settings.getByRole('button', { name: '恢复此版本' }).last().click();
  await settings.getByLabel('确认连接名称').fill('TempS3');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByText(/已恢复为新建递增修订/).waitFor();

  // Verified delete into tombstone + purge
  await settings.getByRole('button', { name: '删除连接', exact: true }).click();
  await settings.getByLabel('确认连接名称').fill('TempS3');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByText(/归档至回收站/).waitFor();
  await settings.getByRole('button', { name: /已删除回收站（1）/ }).click();
  await settings.getByRole('button', { name: '彻底清除', exact: true }).click();
  await settings.getByLabel('确认连接名称').fill('TempS3');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByText('已永久清除回收站记录。').waitFor();
  await settings.getByRole('button', { name: '返回连接编辑', exact: true }).click();
  record('AT-122d/AT-137/AT-138: Controlled unlock challenge, edit auto-relock, history restore, and tombstone purge verified via UI.');

  // Open explicit legacy import modal -> verify item.id -> name repair preview/commit -> delete
  await settings.getByRole('button', { name: '导入旧版配置…' }).click();
  const legacyDialog = page.getByRole('dialog', { name: '从旧版配置导入连接' });
  await legacyDialog.waitFor();
  await legacyDialog.getByText('legacy-1').waitFor();
  await legacyDialog.getByRole('button', { name: '加密导入选中项' }).click();
  try {
    await legacyDialog.waitFor({ state: 'detached' });
  } catch (err) {
    const dialogText = await legacyDialog.innerText().catch(() => '<unavailable>');
    throw new Error(`${err.message}\nlegacyDialog text:\n${dialogText}`);
  }
  assert.equal(await settings.locator('.wb-connection-card').count(), 1);
  // Test 旧版命名回填 UI scan & preview against localStorage legacy item
  await settings.locator('.wb-connection-card').first().click();
  await settings.getByRole('button', { name: '验证解锁编辑' }).click();
  await settings.getByLabel('确认连接名称').fill('legacy-1');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByLabel('连接名称').fill('legacy-bucket');
  await settings.getByRole('button', { name: '保存配置', exact: true }).click();
  await settings.getByText(/自动重锁配置/).waitFor();

  await settings.getByRole('button', { name: '旧版命名回填', exact: true }).click();
  await settings.getByRole('button', { name: '原子确认回填（1）', exact: true }).waitFor();
  await settings.getByRole('button', { name: '原子确认回填（1）', exact: true }).click();
  await settings.getByText(/已原子回填 1 条连接名称/).waitFor();

  await settings.getByRole('button', { name: '返回连接编辑', exact: true }).click();
  await settings.locator('.wb-connection-card', { hasText: 'legacy-1' }).click();
  await settings.getByRole('button', { name: '删除连接', exact: true }).click();
  await settings.getByLabel('确认连接名称').fill('legacy-1');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByRole('button', { name: /已删除回收站/ }).click();
  await settings.getByRole('button', { name: '彻底清除', exact: true }).click();
  await settings.getByLabel('确认连接名称').fill('legacy-1');
  await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  record('AT-122e/AT-139: Legacy item.id import and controlled 1-to-1 name repair backfill verified via UI.');

  // Browse controlled local root in source pane
  await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).click();
  const sourcePane = page.locator('[data-side="source"]');
  await sourcePane.getByText('root-note.txt').waitFor();
  await sourcePane.getByRole('button', { name: 'nested', exact: true }).click();
  await sourcePane.getByText('child-report.csv').waitFor();
  await sourcePane.getByRole('button', { name: '源存储上一级' }).click();
  await sourcePane.getByText('root-note.txt').waitFor();
  record('AT-122f: Controlled local root directory browse, subfolder enter, and parent navigation verified.');

  // WP-25-A (AT-126a): Concurrent multi-tab + dual-pane rapid switch race check
  await page.getByRole('button', { name: '打开目标视图', exact: true }).click();
  await page.locator('[data-side="target"]').waitFor();
  await page.getByRole('button', { name: '以当前存储新建标签页', exact: true }).click();
  assert.equal(await page.locator('.source-tab').count() >= 2, true);
  await sourcePane.getByRole('button', { name: 'nested', exact: true }).click();
  await sourcePane.getByRole('button', { name: '源存储上一级' }).click();
  await sourcePane.getByText('root-note.txt').waitFor();
  assert.equal(await sourcePane.getByText('child-report.csv').count(), 0);
  await page.getByRole('button', { name: '关闭目标存储', exact: true }).click();
  await page.locator('.source-tab .tab-close').last().click();
  record('AT-126a: Concurrent multi-tab & dual-pane rapid navigation retains coherent pane state.');

  // Helper to locate & observe independent preview.html window
  async function waitForPreviewWindow() {
    for (let i = 0; i < 80; i += 1) {
      for (const ctx of sessionHandle.browser.contexts()) {
        const found = ctx.pages().find(p => p.url().includes('preview.html'));
        if (found) {
          found.setDefaultTimeout(15000);
          found.on('pageerror', error => pageErrors.push(`preview: ${error.message}`));
          found.on('console', msg => {
            if (msg.type() === 'error') consoleErrors.push(`preview: ${msg.text()}`);
          });
          await found.waitForLoadState('domcontentloaded');
          found.on('close', () => console.error('[PREVIEW PAGE CLOSED]'));
          found.on('crash', () => console.error('[PREVIEW PAGE CRASHED]'));
          return found;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Timed out waiting for preview.html window');
  }

  // WP-25-A & WP-25-D (AT-126b, AT-130 local): Read-only preview of local-root file + theme sync
  await sourcePane.getByRole('button', { name: '预览 root-note.txt', exact: true }).click();
  const localPreviewPage = await waitForPreviewWindow();
  await localPreviewPage.getByText('只读预览').waitFor();
  assert.equal(await localPreviewPage.getByText(/Ctrl\+S 保存|⌘S 保存/).count(), 0);
  if (process.platform === 'darwin') {
    const paddingLeft = await localPreviewPage.locator('.preview-titlebar-content').evaluate(el => getComputedStyle(el).paddingLeft);
    assert.equal(paddingLeft, '78px', 'macOS preview titlebar must reserve 78px traffic-light inset');
    const mainPaddingLeft = await page.locator('.app-custom-titlebar').evaluate(el => getComputedStyle(el).paddingLeft);
    assert.equal(mainPaddingLeft, '78px', 'macOS main titlebar must reserve 78px traffic-light inset');
  }
  await page.getByRole('button', { name: '切换深色外观', exact: true }).click();
  await localPreviewPage.locator('html[data-theme="dark"]').waitFor();
  await page.getByRole('button', { name: '切换浅色外观', exact: true }).click();
  await localPreviewPage.locator('html[data-theme="light"]').waitFor();
  await localPreviewPage.close();
  record('AT-126b/AT-130a: Controlled local-root read-only preview (canSaveText=false) & live theme sync verified.');

  // WP-25-A (AT-126c): Exit confirmation modal when closeBehavior === 'exit'
  await page.getByRole('button', { name: '配置中心', exact: true }).click();
  await settings.waitFor();
  await settings.getByRole('button', { name: '下载与通用设置' }).click();
  await settings.getByLabel('关闭主窗口行为').selectOption('exit');
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await page.evaluate(() => window.close());
  const exitModal = page.getByRole('dialog', { name: '退出 BucketView？' });
  await exitModal.waitFor();
  await exitModal.getByRole('button', { name: /取\s*消/ }).click();
  await exitModal.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '配置中心', exact: true }).click();
  await settings.waitFor();
  await settings.getByRole('button', { name: '下载与通用设置' }).click();
  await settings.getByLabel('关闭主窗口行为').selectOption('hide');
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  record('AT-126c: Window close exit confirmation dialog and cancel recovery verified.');

  // 3. AT-123 & AT-132: Visual Transfer Pipeline inside Unified Transfer Center, retired TransferDrawer/node field, & local->local guard
  assert.equal(await page.locator('.sidebar-footer').getByRole('button', { name: /传输列表/ }).count(), 0);
  await page.locator('[data-testid="nav-transfer-center"]').click();
  const transferCenter = page.locator('[data-testid="transfer-center"]');
  await transferCenter.waitFor();
  await transferCenter.locator('[data-testid="transfer-tab-create"]').click();
  const copyView = transferCenter.locator('[data-testid="transfer-pipeline-creator"]');
  await copyView.waitFor();
  assert.equal(await copyView.getByLabel('执行节点').count(), 0, 'Disabled execution node field must be omitted');
  assert.equal(await copyView.locator('[data-testid="mode-copy"]').isDisabled(), false);
  assert.equal(await copyView.locator('[data-testid="mode-move"]').isDisabled(), false);
  assert.equal(await copyView.locator('[data-testid="mode-sync"]').isDisabled(), false);

  // local -> local rejected fail-closed with clean human prose + data-error-code
  const rootOptionVal = await copyView.getByLabel('源存储入口').locator('optgroup[label="已授权本地目录"] option').first().getAttribute('value');
  await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
  await copyView.getByLabel('目标存储入口').selectOption(rootOptionVal);
  const unsupportedWarn = copyView.locator('.wb-warning[data-error-code="UNSUPPORTED_OPERATION"]');
  await unsupportedWarn.waitFor();
  assert.equal((await unsupportedWarn.innerText()).includes('UNSUPPORTED_OPERATION'), false);
  assert.equal(await copyView.locator('[data-testid="pipeline-preview-btn"]').isDisabled(), true);
  assert.equal(await copyView.locator('[data-testid="pipeline-smart-start-btn"]').isDisabled(), true);
  record('AT-123: Visual pipeline omits disabled node field and local->local copy fails closed.');

  // Verify top-level Mount Center navigation in left rail (no footer mount button, no SettingsDialog modal jump)
  assert.equal(await page.locator('.sidebar-footer').getByRole('button', { name: /磁盘挂载/ }).count(), 0);
  await page.locator('[data-testid="nav-mount-center"]').click();
  assert.equal(await settings.count(), 0, 'Clicking 磁盘挂载 must not open SettingsDialog');
  await page.locator('[data-testid="mounts-manager"]').waitFor();
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  record('AT-123b: Top-level 磁盘挂载 navigation switches main workspace without opening SettingsDialog.');

  // 4. AT-124: Live MinIO S3 <-> LocalRoot E2E if reachable
  const minioCred = tryLoadMinioCredentials();
  const minioUrl = minioCred?.url || '';
  const minioReachable = minioCred && minioUrl ? await isReachable(minioUrl) : false;
  if (minioReachable && minioCred) {
    const remotePrefix = `bucketview-ui-e2e-${Date.now()}/`;
    const bucket = minioCred.bucket || 'vod-mcptest01';
    const resolveRcloneForCleanup = () => {
      if (process.env.BUCKETVIEW_RCLONE_BIN) return process.env.BUCKETVIEW_RCLONE_BIN;
      const candidate = path.join(
        root,
        'bin',
        process.platform === 'win32' ? 'rclone-win32-x64.exe' : `rclone-${process.platform}-${process.arch}`,
      );
      try {
        execFileSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true });
        return candidate;
      } catch {
        return 'rclone';
      }
    };
    const rcloneBin = resolveRcloneForCleanup();
    try {
      await page.getByRole('button', { name: '配置中心', exact: true }).click();
      await settings.waitFor();
      await settings.getByRole('button', { name: /连接与凭据/ }).click();
      await settings.getByRole('button', { name: '新建', exact: true }).click();
      await settings.getByLabel('凭据绑定方式').selectOption('inline');
      await settings.getByLabel('连接名称').fill('MinIO-E2E');
      await settings.getByLabel('连接 Endpoint').fill(minioUrl);
      await settings.getByLabel('连接区域').fill('cn-changsha-test');
      await settings.getByLabel('访问范围').selectOption('prefix');
      await settings.getByLabel('配置 Bucket', { exact: true }).fill(bucket);
      await settings.getByLabel('允许前缀').fill(remotePrefix);
      await settings.getByLabel('Access Key ID').fill(minioCred.accessKey);
      await settings.getByLabel('Access Key Secret').fill(minioCred.secretKey);
      await settings.getByRole('button', { name: '保存配置', exact: true }).click();
      await settings.getByText(/连接已加密持久化保存/).waitFor();
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      await settings.waitFor({ state: 'detached' });

      async function openPipelineEditor() {
        await page.locator('[data-testid="nav-transfer-center"]').click();
        await transferCenter.waitFor({ timeout: 10000 });
        await transferCenter.locator('[data-testid="transfer-tab-create"]').click();
        await copyView.waitFor({ timeout: 10000 });
        if (await copyView.getByRole('button', { name: '返回调整管道', exact: true }).first().isVisible().catch(() => false)) {
          await copyView.getByRole('button', { name: '返回调整管道', exact: true }).first().click();
        }
      }

      async function setPipelineSubpath(side, value) {
        const triggerTestId = side === 'source' ? 'source-manual-path-btn' : 'dest-manual-path-btn';
        const cardTestId = side === 'source' ? 'pipeline-source-card' : 'pipeline-dest-card';
        const card = copyView.locator(`[data-testid="${cardTestId}"]`);
        await card.locator(`[data-testid="${triggerTestId}"]`).click();
        const input = card.locator('input.bv-ep-path-input');
        await input.waitFor();
        await input.fill(value);
        await input.press('Enter');
      }

      const runsStage = transferCenter.locator('[data-testid="transfer-runs-stage"]');

      // Configure copy: localRoot nested/ -> S3 remotePrefix via inline folder click + manual dest subpath
      await openPipelineEditor();
      const s3OptionVal = await copyView.getByLabel('目标存储入口').locator('option', { hasText: 'MinIO-E2E' }).getAttribute('value');
      await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
      await setPipelineSubpath('source', '');
      await copyView.locator('[data-testid="source-picker-row"] button.bv-ep-entry-btn', { hasText: 'nested/' }).click();
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', remotePrefix);

      await copyView.locator('[data-testid="pipeline-preview-btn"]').click();
      await copyView.locator('[data-testid="pipeline-diff-review"]').waitFor();
      await copyView.getByRole('cell', { name: 'child-report.csv', exact: true }).waitFor();
      await copyView.getByLabel('批准本次预演执行').check();
      await copyView.locator('[data-testid="pipeline-confirm-start-btn"]').click();

      await runsStage.waitFor();
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });

      // Verify uploaded object appears via real S3 browse in UI
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByText('child-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      record('AT-124: Real MinIO S3 <-> LocalRoot copy preview, start, completion & S3 browse verified in UI.');

      // WP-25-C (AT-128): Create S3 folder, verify __XLDIR__ is hidden, and verify configLocked blocks S3 mutations
      await sourcePane.getByRole('button', { name: '源存储新建文件夹', exact: true }).click();
      const createFolderDialog = page.getByRole('dialog', { name: '新建文件夹（S3）' });
      await createFolderDialog.waitFor();
      await createFolderDialog.getByLabel('新文件夹名称').fill('wp25-folder');
      await createFolderDialog.getByRole('button', { name: '创建文件夹', exact: true }).click();
      await createFolderDialog.waitFor({ state: 'detached' });
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).waitFor();
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).click();
      await sourcePane.getByText('空目录', { exact: true }).waitFor();
      assert.equal(await sourcePane.getByText('__XLDIR__').count(), 0);
      await sourcePane.getByRole('button', { name: '源存储上一级' }).click();
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).waitFor();

      await page.getByRole('button', { name: '配置中心', exact: true }).click();
      await settings.waitFor();
      await settings.getByRole('button', { name: /连接与凭据/ }).click();
      await settings.getByRole('button', { name: '新建', exact: true }).click();
      await settings.getByLabel('凭据绑定方式').selectOption('inline');
      await settings.getByLabel('连接生命周期').selectOption('session');
      await settings.getByLabel('连接名称').fill('MinIO-ReadOnly');
      await settings.getByLabel('连接 Endpoint').fill(minioUrl);
      await settings.getByLabel('连接区域').fill('cn-changsha-test');
      await settings.getByLabel('访问范围').selectOption('prefix');
      await settings.getByLabel('配置 Bucket', { exact: true }).fill(bucket);
      await settings.getByLabel('允许前缀').fill(remotePrefix);
      await settings.getByLabel('Access Key ID').fill(minioCred.accessKey);
      await settings.getByLabel('Access Key Secret').fill(minioCred.secretKey);
      await settings.getByLabel(/数据只读保护/).check();
      await settings.getByRole('button', { name: '保存配置', exact: true }).click();
      await settings.getByText(/配置保持默认锁定/).waitFor();
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      await settings.waitFor({ state: 'detached' });

      // AT-157: Distinct configLocked lock icon vs dataReadOnly amber pill in sidebar
      const e2eConnBtn = page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true });
      const roConnBtn = page.getByRole('button', { name: '选择连接 MinIO-ReadOnly', exact: true });
      assert.equal(await e2eConnBtn.locator('.bv-conn-lock-icon').count(), 1);
      assert.equal(await e2eConnBtn.locator('.bv-conn-readonly-pill').count(), 0);
      assert.equal(await roConnBtn.locator('.bv-conn-readonly-pill', { hasText: '只读' }).count(), 1);
      record('AT-157: Flattened 4-nav SettingsDialog, 5 vendor quick cards, shared credential subview & sidebar lock/readonly badges verified.');

      await page.getByRole('button', { name: '选择连接 MinIO-ReadOnly', exact: true }).click();
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).waitFor();
      assert.equal(await sourcePane.getByRole('button', { name: '源存储新建文件夹', exact: true }).isDisabled(), true);

      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).waitFor();
      assert.equal(await sourcePane.getByRole('button', { name: '源存储新建文件夹', exact: true }).isDisabled(), false);
      record('AT-128/AT-136: S3 directory creation, __XLDIR__ hiding, configLocked write-allowed, and dataReadOnly write guard verified.');

      // WP-25-B (AT-127a): Multi-item current-directory copy (local -> S3) including literal [1] item + local<->local guard
      await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).click();
      await sourcePane.getByLabel('选择 root-note.txt', { exact: true }).check();
      await sourcePane.getByLabel('选择 item-b [1].txt', { exact: true }).check();
      await page.getByRole('button', { name: '创建复制任务', exact: true }).click();
      await copyView.getByText(/已勾选.*等 2 项/).waitFor();
      await copyView.getByLabel('目标存储入口').selectOption(rootOptionVal);
      await copyView.locator('.wb-warning[data-error-code="UNSUPPORTED_OPERATION"]').waitFor();
      assert.equal(await copyView.locator('[data-testid="pipeline-preview-btn"]').isDisabled(), true);

      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', remotePrefix);
      await copyView.locator('[data-testid="pipeline-preview-btn"]').click();
      await copyView.getByRole('cell', { name: 'item-b [1].txt', exact: true }).first().waitFor();
      await copyView.getByRole('cell', { name: 'root-note.txt', exact: true }).waitFor();
      assert.equal(await copyView.getByRole('cell', { name: 'child-report.csv', exact: true }).count(), 0);
      await copyView.getByLabel('批准本次预演执行').check();
      await copyView.locator('[data-testid="pipeline-confirm-start-btn"]').click();
      await runsStage.waitFor();
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });

      // WP-25-D (AT-130b): Read-only S3 preview on dataReadOnly connection + verify no secret key exposure
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('button', { name: '选择连接 MinIO-ReadOnly', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.getByText('item-b [1].txt', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: '预览 item-b [1].txt', exact: true }).click();
      const s3PreviewPage = await waitForPreviewWindow();
      await s3PreviewPage.getByText('只读预览').waitFor();
      assert.equal(await s3PreviewPage.getByRole('button', { name: '保存回写' }).count(), 0);
      const s3PreviewText = await s3PreviewPage.locator('.preview-root').innerText();
      assert.equal(s3PreviewText.includes(minioCred.secretKey), false, 'Preview leaked S3 secret key');
      await s3PreviewPage.close();
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.getByText('item-b [1].txt', { exact: true }).waitFor({ timeout: 15000 });
      record('AT-130b: S3 presigned read-only preview on dataReadOnly connection verified with zero credential leak.');

      // WP-25-B (AT-127b): Single-file copy (S3 -> local) via smart additive start
      await sourcePane.getByRole('button', { name: '复制 item-b [1].txt', exact: true }).click();
      await copyView.getByText('单文件：item-b [1].txt').waitFor();
      await setPipelineSubpath('destination', 'downloaded/');
      await copyView.locator('[data-testid="pipeline-smart-start-btn"]').click();
      await runsStage.waitFor({ timeout: 15000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });
      const copiedContent = await readFile(path.join(localRootDir, 'downloaded', 'item-b [1].txt'), 'utf8');
      assert.equal(copiedContent, 'literal-glob-item\n');
      record('AT-127: Multi-item current-directory copy & single-file smart-start copy (with [1] escaping) verified E2E.');

      // WP-25-A (AT-126d): Mid-flight transfer cancellation via TransferCenterView (throttle via bwlimitKbps=64)
      await openPipelineEditor();
      await copyView.locator('[data-testid="mode-copy"]').click();
      await copyView.locator('[data-testid="toggle-advanced-policy"]').click();
      await copyView.getByLabel('并发传输数').fill('1');
      await copyView.getByLabel('带宽上限').fill('64');
      await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
      await setPipelineSubpath('source', 'cancel-batch/');
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', `${remotePrefix}cancel-out/`);
      await copyView.locator('[data-testid="pipeline-smart-start-btn"]').click();
      await runsStage.waitFor({ timeout: 20000 });
      const cancelBtn = runsStage.locator('[data-testid="cancel-run-btn"]');
      await cancelBtn.waitFor({ timeout: 10000 });
      await cancelBtn.click();
      await page.getByRole('dialog', { name: '停止当前传输任务？' }).getByRole('button', { name: '确认', exact: true }).click();
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已取消').waitFor({ timeout: 25000 });
      record('AT-126d: Mid-flight run cancel via unified Transfer Center verified -> cancelled.');

      // AT-057 (R1 UI): Resume cancelled run directly from Transfer Center -> skipExisting preview -> succeeded
      await runsStage.locator('[data-testid="transfer-run-card"]').first().click();
      await runsStage.locator('[data-testid="resume-run-btn"]').click();
      await copyView.getByText(/本次任务将继续上次未完成的传输/).waitFor({ timeout: 15000 });
      await copyView.getByLabel('批准本次预演执行').check();
      await copyView.locator('[data-testid="pipeline-confirm-start-btn"]').click();
      await runsStage.waitFor({ timeout: 15000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().click();
      const resumedDetailText = await runsStage.innerText();
      assert.equal(resumedDetailText.includes('续传未完成项'), true);
      for (const bannedJargon of ['WP-22', 'WP-13', 'adHoc', 'savedDefinition', 'R1 续传', 'SQLite', '（快照）', '(快照)']) {
        assert.equal(resumedDetailText.includes(bannedJargon), false, `TransferCenter leaked banned jargon: ${bannedJargon}`);
      }
      record('AT-057-UI: Transfer Center resume preview, parentRunId tracking, and child run completion verified E2E.');

      // WP-25-C (AT-129): Two-phase S3 delete via UI (previewDelete -> confirm -> executeDelete)
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.locator('[aria-label="源存储刷新"]:not([disabled])').waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByLabel('选择 wp25-folder', { exact: true }).check();
      await sourcePane.getByLabel('选择 item-b [1].txt', { exact: true }).check();
      await sourcePane.getByText('已选 2').waitFor();
      await page.getByRole('button', { name: '删除选中对象', exact: true }).click();
      const deleteDialog = page.getByRole('dialog', { name: '永久删除确认（S3）' });
      await deleteDialog.waitFor();
      try {
        await deleteDialog.getByRole('cell', { name: `${remotePrefix}wp25-folder/__XLDIR__`, exact: true }).waitFor();
      } catch (err) {
        const text = await deleteDialog.innerText().catch(() => '<none>');
        throw new Error(`${err.message}\ndeleteDialog text:\n${text}`);
      }
      await deleteDialog.getByRole('cell', { name: `${remotePrefix}item-b [1].txt`, exact: true }).waitFor();
      await deleteDialog.getByLabel('确认永久删除以上 S3 对象').check();
      await deleteDialog.getByRole('button', { name: '确认永久删除', exact: true }).click();
      try {
        await deleteDialog.waitFor({ state: 'detached', timeout: 20000 });
      } catch (err) {
        const text = await deleteDialog.innerText().catch(() => '<none>');
        throw new Error(`${err.message}\ndeleteDialog text after confirm:\n${text}`);
      }
      await sourcePane.getByRole('button', { name: 'wp25-folder', exact: true }).waitFor({ state: 'detached', timeout: 10000 });
      await sourcePane.getByText('item-b [1].txt', { exact: true }).waitFor({ state: 'detached', timeout: 10000 });
      record('AT-129: Two-phase S3 delete preview, explicit confirm & UI cleanup verified.');

      // WP-26-B (AT-132/AT-133): Empty-source sync block & non-empty sync delete highlight + transfer options
      const emptyLocalDir = path.join(localRootDir, 'empty-sync-src');
      await mkdir(emptyLocalDir, { recursive: true });
      await openPipelineEditor();
      await copyView.locator('[data-testid="mode-sync"]').click();
      if (!(await copyView.locator('[data-testid="advanced-policy-panel"]').isVisible())) {
        await copyView.locator('[data-testid="toggle-advanced-policy"]').click();
      }
      await copyView.getByLabel('并发传输数').fill('6');
      await copyView.getByLabel('带宽上限').fill('4096');
      await copyView.getByRole('radio', { name: '仅更新较新文件', exact: true }).click();
      await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
      await setPipelineSubpath('source', 'empty-sync-src/');
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', remotePrefix);
      await copyView.locator('[data-testid="pipeline-smart-start-btn"]').click();
      const emptySyncWarn = copyView.locator('.wb-warning[data-error-code="SYNC_EMPTY_SOURCE_BLOCKED"]');
      await emptySyncWarn.waitFor();
      assert.equal((await emptySyncWarn.innerText()).includes('SYNC_EMPTY_SOURCE_BLOCKED'), false);
      assert.equal(await copyView.locator('[data-testid="pipeline-confirm-start-btn"]').isDisabled(), true);
      record('AT-132/AT-133: Empty-source sync is blocked in diff confirmation and start button remains disabled.');

      // WP-26-C (AT-134): Policy preset + saved TaskDefinition creation & attributed execution
      await copyView.getByRole('button', { name: '返回调整管道', exact: true }).first().click();
      await copyView.locator('[data-testid="mode-copy"]').click();
      await setPipelineSubpath('source', 'nested/');
      if (!(await copyView.locator('[data-testid="advanced-policy-panel"]').isVisible())) {
        await copyView.locator('[data-testid="toggle-advanced-policy"]').click();
      }
      await copyView.getByLabel('策略预设名称').fill('E2E预设');
      await copyView.getByRole('button', { name: '保存策略预设', exact: true }).click();
      await copyView.getByText('E2E预设（6 并发）').waitFor();
      await copyView.locator('[data-testid="toggle-save-template"]').click();
      await copyView.getByLabel('任务定义名称').fill('E2E持久任务');
      await copyView.getByRole('button', { name: '保存模板', exact: true }).click();
      await page.locator('.bv-toast').filter({ hasText: /E2E持久任务/ }).waitFor();

      await transferCenter.locator('[data-testid="transfer-tab-templates"]').click();
      const tplStage = transferCenter.locator('[data-testid="transfer-templates-stage"]');
      await tplStage.getByText('E2E持久任务', { exact: true }).waitFor();
      await tplStage.getByRole('button', { name: '运行模板 E2E持久任务', exact: true }).click();
      // If child-report.csv is new or updated, either smart-started directly into runsStage or opened diff review
      if (await copyView.locator('[data-testid="pipeline-diff-review"]').isVisible().catch(() => false)) {
        await copyView.getByLabel('批准本次预演执行').check();
        await copyView.locator('[data-testid="pipeline-confirm-start-btn"]').click();
      }
      await runsStage.waitFor({ timeout: 15000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('E2E持久任务').waitFor();
      record('AT-134: Saved policy preset and TaskDefinition template run with human template title.');

      // WP-28 (AT-143/AT-144/AT-145): Non-blocking multi-level chain fold, triggered peek popover, and divergence focus
      const wp28Root = path.join(localRootDir, 'wp28-ux');
      await mkdir(path.join(wp28Root, 'chain-a', 'chain-b', 'chain-c', 'chain-d'), { recursive: true });
      await writeFile(path.join(wp28Root, 'chain-a', 'chain-b', 'chain-c', 'chain-d', 'leaf.txt'), 'chain-leaf\n');
      await mkdir(path.join(wp28Root, 'fold-peek-a', 'fold-peek-b', 'fold-peek-c', 'branch-alpha'), { recursive: true });
      await writeFile(path.join(wp28Root, 'fold-peek-a', 'fold-peek-b', 'fold-peek-c', 'branch-alpha', 'x.txt'), 'alpha\n');
      await mkdir(path.join(wp28Root, 'fold-peek-a', 'fold-peek-b', 'fold-peek-c', 'branch-beta'), { recursive: true });
      await writeFile(path.join(wp28Root, 'fold-peek-a', 'fold-peek-b', 'fold-peek-c', 'branch-beta', 'y.txt'), 'beta\n');
      await mkdir(path.join(wp28Root, 'peek-parent', 'tmp'), { recursive: true });
      await writeFile(path.join(wp28Root, 'peek-parent', 'tmp', 't.txt'), 'tmp\n');
      await mkdir(path.join(wp28Root, 'peek-parent', 'service-prod-cluster-east-node-01-archive-2026'), { recursive: true });
      await writeFile(path.join(wp28Root, 'peek-parent', 'service-prod-cluster-east-node-01-archive-2026', 'a.txt'), 'a\n');
      await mkdir(path.join(wp28Root, 'peek-parent', 'service-prod-cluster-east-node-02-archive-2026'), { recursive: true });
      await writeFile(path.join(wp28Root, 'peek-parent', 'service-prod-cluster-east-node-02-archive-2026', 'b.txt'), 'b\n');

      await openPipelineEditor();
      await copyView.locator('[data-testid="mode-copy"]').click();
      if (!(await copyView.locator('[data-testid="advanced-policy-panel"]').isVisible())) {
        await copyView.locator('[data-testid="toggle-advanced-policy"]').click();
      }
      await copyView.getByLabel('并发传输数').fill('4');
      await copyView.getByLabel('带宽上限').fill('');
      await copyView.getByRole('radio', { name: '覆盖同名文件', exact: true }).click();
      await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
      await setPipelineSubpath('source', 'wp28-ux/');
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', `${remotePrefix}wp28-ux/`);
      await copyView.locator('[data-testid="pipeline-smart-start-btn"]').click();
      await runsStage.waitFor({ timeout: 15000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });

      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.locator('[aria-label="源存储刷新"]:not([disabled])').waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: 'wp28-ux', exact: true }).click();
      const chainBtn = sourcePane.locator('.file-name button.bv-text-button', { hasText: 'chain-a' });
      await chainBtn.waitFor({ timeout: 15000 });
      await chainBtn.locator('.bv-folded-tail', { hasText: '/chain-b/chain-c/chain-d' }).waitFor({ timeout: 15000 });
      const chainCheckbox = sourcePane.getByLabel('选择 chain-a', { exact: true });
      assert.equal(await chainCheckbox.count(), 1, 'underlying checkbox label must remain real node chain-a');
      await chainBtn.dblclick();
      await sourcePane.getByText('leaf.txt', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.locator('nav.breadcrumbs').getByRole('button', { name: 'chain-b', exact: true }).click();
      await sourcePane.locator('.file-name button.bv-text-button', { hasText: 'chain-c' }).waitFor({ timeout: 15000 });
      await sourcePane.locator('nav.breadcrumbs').getByRole('button', { name: 'wp28-ux', exact: true }).click();
      await chainBtn.waitFor({ timeout: 15000 });

      // Regression: peeking '>' on a folded chain row (/fold-peek-b/fold-peek-c) must open children of c (branch-alpha/beta), not b
      const foldPeekBtn = sourcePane.locator('.file-name button.bv-text-button', { hasText: 'fold-peek-a' });
      await foldPeekBtn.locator('.bv-folded-tail', { hasText: '/fold-peek-b/fold-peek-c' }).waitFor({ timeout: 15000 });
      const foldedTrigger = sourcePane.getByRole('button', { name: '展开子目录 fold-peek-a', exact: true });
      await foldedTrigger.click({ force: true });
      const foldedPopup = page.locator('.bv-peek-popup').first();
      await foldedPopup.waitFor({ timeout: 15000 });
      await foldedPopup.getByText('branch-alpha', { exact: true }).waitFor({ timeout: 10000 });
      await foldedPopup.getByText('branch-beta', { exact: true }).waitFor({ timeout: 10000 });
      assert.equal(await foldedPopup.getByText('fold-peek-b', { exact: true }).count(), 0);
      await page.keyboard.press('Escape');
      await foldedPopup.waitFor({ state: 'detached' });

      // Hovering folder name text must NOT trigger peek popup; clicking/hovering peek '>' button opens it
      const peekParentTextBtn = sourcePane.locator('.file-name button.bv-text-button', { hasText: 'peek-parent' });
      await peekParentTextBtn.hover();
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.bv-peek-popup').count(), 0);
      const peekBtn = sourcePane.getByRole('button', { name: '展开子目录 peek-parent', exact: true });
      await peekBtn.click({ force: true });
      const peekPopup = page.locator('.bv-peek-popup').first();
      await peekPopup.waitFor({ timeout: 15000 });
      await peekPopup.getByText('tmp', { exact: true }).waitFor({ timeout: 10000 });
      assert.ok((await peekPopup.locator('.bv-dir-diff').count()) >= 2, 'cluster divergence mark must highlight sibling diffs');
      await peekPopup.locator('[role="menuitem"][title="service-prod-cluster-east-node-01-archive-2026"]').click();
      await peekPopup.waitFor({ state: 'detached' });
      await sourcePane.getByText('a.txt', { exact: true }).waitFor({ timeout: 15000 });
      record('AT-143/AT-144/AT-145: Non-blocking chain fold, triggered peek popover, and divergence formatting verified E2E.');

      // WP-30 (AT-151): LocalRoot context menu excludes S3-only capabilities and uses non-blocking toast
      await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).click();
      await sourcePane.getByText('root-note.txt', { exact: true }).waitFor({ timeout: 10000 });
      await sourcePane.locator('[role="columnheader"]', { hasText: '后缀' }).waitFor();
      await sourcePane.locator('.bv-ext-pill', { hasText: '.txt' }).first().waitFor();
      await sourcePane.getByRole('button', { name: '后缀', exact: true }).click();
      assert.equal(await sourcePane.locator('[role="columnheader"]', { hasText: '后缀' }).getAttribute('aria-sort'), 'ascending');
      await sourcePane.getByLabel('选择 item-b [1].txt', { exact: true }).uncheck().catch(() => {});
      await sourcePane.getByText('root-note.txt', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '复制文件路径', exact: true }).waitFor();
      assert.equal(await page.getByRole('menuitem', { name: '分享（生成预签名链接）…', exact: true }).count(), 0);
      assert.equal(await page.getByRole('menuitem', { name: '对象详情 / 元数据…', exact: true }).count(), 0);
      assert.equal(await page.getByRole('menuitem', { name: '重命名…', exact: true }).count(), 0);
      assert.equal(await page.getByRole('menuitem', { name: /^复制/, exact: false }).filter({ hasText: 'ObjectKey' }).count(), 0);
      await page.getByRole('menuitem', { name: '复制文件路径', exact: true }).click();
      await page.locator('.bv-toast').filter({ hasText: '已复制路径。' }).waitFor();
      await page.getByRole('button', { name: '打开目标视图', exact: true }).click();
      await page.locator('[data-side="target"] [role="columnheader"]', { hasText: '后缀' }).waitFor();
      await sourcePane.getByLabel('选择 root-note.txt', { exact: true }).check();
      await page.locator('.copy-direction').getByText('已选择 1 项', { exact: true }).waitFor();
      await sourcePane.getByLabel('选择 root-note.txt', { exact: true }).uncheck();
      await page.locator('[data-side="target"]').getByRole('button', { name: '关闭目标存储', exact: true }).click();
      record('AT-151: LocalRoot context menu, extension column & format icons, and dual-pane footer count verified.');

      // WP-30 (AT-152): S3 Presigned Share Modal with TTL preset (900s) and attachment disposition verified via HTTP
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByText('a.txt', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByText('a.txt', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '分享（生成预签名链接）…', exact: true }).click();
      const shareDialog = page.getByRole('dialog', { name: '生成预签名分享链接' });
      await shareDialog.waitFor();
      await page.waitForFunction(
        () => {
          const el = document.querySelector('textarea[aria-label="预签名链接"]');
          return Boolean(el && el instanceof HTMLTextAreaElement && el.value.startsWith('http') && el.value.includes('X-Amz-Expires=3600'));
        },
        { timeout: 10000 }
      );
      await shareDialog.getByRole('radio', { name: '15 分钟', exact: true }).click();
      await page.waitForFunction(
        () => {
          const el = document.querySelector('textarea[aria-label="预签名链接"]');
          return Boolean(el && el instanceof HTMLTextAreaElement && el.value.includes('X-Amz-Expires=900'));
        },
        { timeout: 10000 }
      );
      await shareDialog.getByRole('radio', { name: '强制下载附件', exact: true }).click();
      await page.waitForFunction(
        () => {
          const el = document.querySelector('textarea[aria-label="预签名链接"]');
          return Boolean(el && el instanceof HTMLTextAreaElement && el.value.includes('X-Amz-Expires=900') && el.value.toLowerCase().includes('response-content-disposition=attachment'));
        },
        { timeout: 10000 }
      );
      const signedShareUrl = await shareDialog.getByLabel('预签名链接', { exact: true }).inputValue();
      const signedFetch = await fetch(signedShareUrl);
      assert.equal(signedFetch.status, 200);
      assert.equal((signedFetch.headers.get('content-disposition') || '').includes('attachment'), true);
      assert.equal(await signedFetch.text(), 'a\n');
      await shareDialog.getByRole('button', { name: '复制链接', exact: true }).click();
      await page.locator('.bv-toast').filter({ hasText: '已复制预签名链接。' }).waitFor();
      await shareDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await shareDialog.waitFor({ state: 'detached' });
      record('AT-152: S3 presigned share modal supports TTL presets (900s) and attachment disposition verified via HTTP.');

      // WP-30 (AT-153a): Single & multi-select structured copy submenu + toast
      async function selectContextSubmenuItem(rightClickTarget, trigger, childItem) {
        for (let attempt = 0; attempt < 4; attempt += 1) {
          if (!(await trigger.isVisible().catch(() => false))) {
            await rightClickTarget.click({ button: 'right' });
            await trigger.waitFor({ timeout: 5000 });
          }
          await trigger.focus().catch(() => {});
          await page.keyboard.press('ArrowRight');
          try {
            await childItem.waitFor({ state: 'visible', timeout: 1500 });
            await childItem.focus();
            await page.keyboard.press('Enter');
            return;
          } catch {}
          await page.waitForTimeout(120);
        }
        await childItem.click({ force: true });
      }

      const singleCopyTarget = sourcePane.getByText('a.txt', { exact: true });
      const singleCopySub = page.getByRole('menuitem', { name: '复制', exact: true });
      const copyKeyItem = page.getByRole('menuitem', { name: '复制完整 ObjectKey', exact: true });
      await selectContextSubmenuItem(singleCopyTarget, singleCopySub, copyKeyItem);
      await page.locator('.bv-toast').filter({ hasText: '已复制 ObjectKey。' }).waitFor();
      for (let step = 0; step < 3; step += 1) {
        await sourcePane.getByRole('button', { name: '源存储上一级' }).click();
        await sourcePane.locator('[aria-label="源存储刷新"]:not([disabled])').waitFor({ timeout: 15000 });
      }
      await sourcePane.getByText('child-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByLabel('选择 wp28-ux', { exact: true }).check();
      await sourcePane.getByLabel('选择 child-report.csv', { exact: true }).check();
      const multiCopyTarget = sourcePane.getByText('child-report.csv', { exact: true });
      const multiCopySub = page.getByRole('menuitem', { name: '复制（已选 2 项）', exact: true });
      const copyUriItem = page.getByRole('menuitem', { name: '复制 s3:// 完整 URI', exact: true });
      await selectContextSubmenuItem(multiCopyTarget, multiCopySub, copyUriItem);
      await page.locator('.bv-toast').filter({ hasText: '已复制 2 项 s3:// URI。' }).waitFor();
      await sourcePane.getByLabel('选择 wp28-ux', { exact: true }).uncheck();
      await sourcePane.getByLabel('选择 child-report.csv', { exact: true }).uncheck();

      // WP-30 (AT-154): headObject metadata modal, safe S3 rename + dataReadOnly gating
      await sourcePane.locator('.bv-ext-pill', { hasText: '.csv' }).first().waitFor();
      await sourcePane.getByText('child-report.csv', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '对象详情 / 元数据…', exact: true }).click();
      const detailDialog = page.getByRole('dialog', { name: '对象详情 / 元数据' });
      await detailDialog.waitFor();
      await detailDialog.getByRole('cell', { name: `${remotePrefix}child-report.csv`, exact: true }).waitFor();
      await detailDialog.getByRole('cell', { name: /16 B/ }).waitFor();
      await detailDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await detailDialog.waitFor({ state: 'detached' });

      await sourcePane.getByText('child-report.csv', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '重命名…', exact: true }).click();
      const renameDialog = page.getByRole('dialog', { name: '重命名对象（S3）' });
      await renameDialog.waitFor();
      await renameDialog.getByLabel('新文件名', { exact: true }).fill('bad/name.csv');
      await renameDialog.getByRole('button', { name: '确认重命名', exact: true }).click();
      await renameDialog.getByRole('alert').waitFor();
      await renameDialog.getByLabel('新文件名', { exact: true }).fill('renamed-report.csv');
      await renameDialog.getByRole('button', { name: '确认重命名', exact: true }).click();
      await renameDialog.waitFor({ state: 'detached', timeout: 15000 });
      await page.locator('.bv-toast').filter({ hasText: '已重命名为“renamed-report.csv”。' }).waitFor();
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      assert.equal(await sourcePane.getByText('child-report.csv', { exact: true }).count(), 0);

      await page.getByRole('button', { name: '选择连接 MinIO-ReadOnly', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.locator('[aria-label="源存储刷新"]:not([disabled])').waitFor({ timeout: 15000 });
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByText('renamed-report.csv', { exact: true }).click({ button: 'right' });
      const roShareItem = page.getByRole('menuitem', { name: '分享（生成预签名链接）…', exact: true });
      const roRenameItem = page.getByRole('menuitem', { name: '重命名…', exact: true });
      assert.equal(await roShareItem.getAttribute('aria-disabled'), null);
      assert.equal(await roRenameItem.getAttribute('aria-disabled'), 'true');
      await page.keyboard.press('Escape');
      record('AT-154: headObject metadata, safe S3 rename (Copy+Delete), and dataReadOnly menu gating verified E2E.');

      // WP-30 (AT-153b): Virtual bucket row context menu -> mount preset shortcut
      await page.getByRole('button', { name: '配置中心', exact: true }).click();
      await settings.waitFor();
      await settings.getByRole('button', { name: /连接与凭据/ }).click();
      await settings.getByRole('button', { name: '新建', exact: true }).click();
      await settings.getByLabel('凭据绑定方式').selectOption('inline');
      await settings.getByLabel('连接生命周期').selectOption('session');
      await settings.getByLabel('连接名称').fill('MinIO-Buckets');
      await settings.getByLabel('连接 Endpoint').fill(minioUrl);
      await settings.getByLabel('连接区域').fill('cn-changsha-test');
      await settings.getByLabel('访问范围').selectOption('all');
      await settings.getByLabel('Access Key ID').fill(minioCred.accessKey);
      await settings.getByLabel('Access Key Secret').fill(minioCred.secretKey);
      await settings.getByRole('button', { name: '保存配置', exact: true }).click();
      await settings.getByText(/配置保持默认锁定/).waitFor();
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      await settings.waitFor({ state: 'detached' });

      await page.getByRole('button', { name: '选择连接 MinIO-Buckets', exact: true }).click();
      await sourcePane.getByRole('button', { name: bucket, exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: bucket, exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '上传文件到此 Bucket…', exact: true }).waitFor();
      await page.getByRole('menuitem', { name: '复制 Bucket 名称', exact: true }).waitFor();
      await page.getByRole('menuitem', { name: '配置挂载此 Bucket…', exact: true }).click();
      assert.equal(await settings.count(), 0, 'Mount bucket shortcut must switch to Mount Center instead of SettingsDialog');
      const mountPanelFromShortcut = page.locator('[data-testid="mounts-manager"]');
      await mountPanelFromShortcut.waitFor();
      assert.equal(await mountPanelFromShortcut.getByRole('combobox', { name: '挂载 Bucket', exact: true }).inputValue(), bucket);
      const selectedMountConnLabel = await mountPanelFromShortcut.getByLabel('挂载连接', { exact: true }).evaluate(el => el.selectedOptions[0]?.textContent || '');
      assert.equal(selectedMountConnLabel.includes('MinIO-Buckets'), true);
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      record('AT-153: Structured copy submenu and virtual bucket mount preset shortcut verified E2E.');

      // WP-26-D (AT-135) & WP-28 (AT-146): S3 provider catalog diff check, allowlisted advanced fields, and read-only probe
      await page.getByRole('button', { name: '配置中心', exact: true }).click();
      await settings.waitFor();
      await settings.getByRole('button', { name: /连接与凭据/ }).click();
      await settings.locator('.wb-connection-card', { hasText: 'MinIO-E2E' }).click();
      await settings.getByRole('button', { name: '验证解锁编辑' }).click();
      await settings.getByLabel('确认连接名称').fill('MinIO-E2E');
      await settings.getByRole('button', { name: '确认授权并继续', exact: true }).click();
      await settings.getByLabel('S3 服务提供商').selectOption('AWS');
      await settings.getByText('提供商模板存在已自定义字段差异（未自动覆盖）').waitFor();
      await settings.getByRole('button', { name: '保留当前值', exact: true }).click();
      await settings.getByLabel('S3 服务提供商').selectOption('Minio');
      await settings.getByText('高级传输与 S3 兼容参数（11 项可选覆盖）').click();
      await settings.getByLabel('S3 chunk_size').fill('16Mi');
      await settings.getByLabel('S3 storage_class').selectOption('STANDARD');
      assert.equal(await settings.locator('fieldset[disabled] legend', { hasText: '暂未开放的高风险兼容项' }).count(), 1);
      await settings.getByRole('button', { name: '保存配置', exact: true }).click();
      await settings.getByText(/连接已加密持久化保存/).waitFor();
      await settings.getByRole('button', { name: '只读测试连通', exact: true }).click();
      await settings.getByText('只读连通正常').waitFor({ timeout: 15000 });
      await settings.getByText(/不代表具备写入权限/).waitFor();
      assert.equal((await settings.innerText()).includes(minioCred.secretKey), false);
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      await settings.waitFor({ state: 'detached' });
      record('AT-135/AT-146: S3 provider diff, allowlisted fields, and read-only reachability probe verified.');

      // WP-26-A & WP-29-B (AT-131 / AT-148): SessionLocalGrant authorizePaths for file & folder preserving outer folder name
      const sessionUploadDir = path.join(temporary, 'session-upload-drop');
      await mkdir(sessionUploadDir, { recursive: true });
      const sessionUploadFile = path.join(sessionUploadDir, 'quick-drop.txt');
      await writeFile(sessionUploadFile, 'quick-session-upload\n');
      const grantRes = await page.evaluate(async (filePath) => {
        return await window.workbenchLocalRoots.authorizePaths({ paths: [filePath], access: 'read' });
      }, sessionUploadFile);
      assert.equal(grantRes.success, true);
      assert.equal(grantRes.value.access, 'read');
      const dropFolderDir = path.join(temporary, 'drop-folder-batch');
      await mkdir(path.join(dropFolderDir, 'sub'), { recursive: true });
      await writeFile(path.join(dropFolderDir, 'sub', 'nested-drop.txt'), 'nested-drop-payload\n');
      const folderGrantRes = await page.evaluate(async (folderPath) => {
        return await window.workbenchLocalRoots.authorizePaths({ paths: [folderPath], access: 'read' });
      }, dropFolderDir);
      assert.equal(folderGrantRes.success, true);
      assert.equal(folderGrantRes.value.selection.kind, 'items');
      assert.deepEqual(folderGrantRes.value.selection.items, [{ name: 'drop-folder-batch', kind: 'directory' }]);
      const rootsAfterGrant = await page.evaluate(() => window.workbenchLocalRoots.list());
      assert.equal(rootsAfterGrant.success, true);
      assert.equal(rootsAfterGrant.value.roots.some(r => r.path.includes('session-upload-drop')), false);
      record('AT-131/AT-148: SessionLocalGrant authorized single file & outer-folder preservation without polluting localRoots.');

      // WP-29-C (AT-149): Auto ListBuckets fuzzy ComboBox in TransferPipelineCreator & Mount Settings
      await openPipelineEditor();
      await copyView.getByLabel('源存储入口').waitFor({ timeout: 10000 });
      await copyView.getByLabel('源存储入口').selectOption(s3OptionVal);
      const srcBucketCombo = copyView.getByRole('combobox', { name: '源 Bucket', exact: true });
      await copyView.getByRole('button', { name: '刷新 源 Bucket 列表', exact: true }).click();
      await srcBucketCombo.click();
      await srcBucketCombo.fill(bucket.slice(0, Math.min(4, bucket.length)));
      await copyView.getByRole('option', { name: bucket, exact: true }).waitFor({ timeout: 15000 });
      await copyView.getByRole('option', { name: bucket, exact: true }).click();
      assert.equal(await srcBucketCombo.inputValue(), bucket);
      record('AT-149: Auto ListBuckets and fuzzy substring ComboBox verified in TransferPipelineCreator.');

      // WP-29-D (AT-150): Sidebar right-click add to new group with theme color + empty custom group
      const sidebar = page.getByRole('complementary', { name: '连接侧栏' });
      const sidebarConnTarget = sidebar.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true });
      const addToGroupTrigger = page.getByRole('menuitem', { name: '添加到分组' });
      const createGroupAndMoveItem = page.getByRole('menuitem', { name: '新建分组并移入…', exact: true });
      await selectContextSubmenuItem(sidebarConnTarget, addToGroupTrigger, createGroupAndMoveItem);
      const groupDialog = page.getByRole('dialog', { name: '新建连接分组' });
      await groupDialog.waitFor();
      await groupDialog.getByLabel('分组名称', { exact: true }).fill('E2E主题组');
      await groupDialog.getByRole('radio', { name: '分组颜色 翡翠绿', exact: true }).click();
      await groupDialog.getByRole('button', { name: '保存分组', exact: true }).click();
      await groupDialog.waitFor({ state: 'detached' });
      await sidebar.locator('section.connection-group[data-group-color="emerald"]', { hasText: 'E2E主题组' })
        .getByRole('button', { name: '选择连接 MinIO-E2E', exact: true })
        .waitFor({ timeout: 10000 });

      await sidebar.getByRole('button', { name: '新建连接分组', exact: true }).click();
      await groupDialog.waitFor();
      await groupDialog.getByLabel('分组名称', { exact: true }).fill('E2E空分组');
      await groupDialog.getByRole('radio', { name: '分组颜色 紫罗兰', exact: true }).click();
      await groupDialog.getByRole('button', { name: '保存分组', exact: true }).click();
      await groupDialog.waitFor({ state: 'detached' });
      await sidebar.locator('section.connection-group[data-group-color="violet"][aria-label="E2E空分组"]').waitFor();
      record('AT-150: Sidebar context menu group creation, assignment, and theme color verified.');

      // WP-22 & WP-19 Live E2E: Settings Diagnostics + Quota + Retired Unsafe Preload Contracts
      await page.getByRole('button', { name: '配置中心', exact: true }).click();
      await settings.waitFor();
      await settings.getByRole('button', { name: /连接与凭据/ }).click();
      await settings.locator('.wb-connection-card', { hasText: 'MinIO-E2E' }).click();
      await settings.getByText('存储空间配额查询').click();
      await settings.getByRole('button', { name: '刷新配额', exact: true }).click();
      await settings.getByText(/支持状态：|服务端未提供配额接口/).waitFor({ timeout: 10000 });

      await settings.getByRole('button', { name: '运行环境与组件' }).click();
      const diagPanel = settings.locator('[data-testid="diagnostics-panel"]');
      await diagPanel.waitFor();
      const settingsFullText = await settings.innerText();
      for (const banned of ['WP-22', 'WP-13', '5Hz 环形缓冲', 'safeStorage', 'SQLite']) {
        assert.equal(settingsFullText.includes(banned), false, `SettingsDialog leaked banned jargon: ${banned}`);
      }
      await diagPanel.getByRole('button', { name: '打开诊断与指标', exact: true }).click();
      await diagPanel.getByText(/s3\.|browse\.list/).first().waitFor({ timeout: 10000 });
      const diagText = await diagPanel.innerText();
      assert.equal(diagText.includes(minioCred.secretKey), false, 'Diagnostics UI leaked S3 secret key');
      assert.equal(diagText.includes(minioCred.accessKey), false, 'Diagnostics UI leaked S3 access key');
      await diagPanel.getByRole('button', { name: /开启限时详细采样/ }).click();
      await diagPanel.getByRole('button', { name: /关闭限时详细采样/ }).waitFor();
      const bundleCheck = await page.evaluate(async () => {
        const bundle = await window.workbenchDiagnostics.exportBundle({ limit: 50 });
        return JSON.stringify(bundle);
      });
      assert.equal(bundleCheck.includes(minioCred.secretKey), false, 'Diagnostic export leaked secret key');
      await diagPanel.getByRole('button', { name: '传输指标与速率' }).click();
      await diagPanel.getByText(/节点载荷速率/).waitFor();
      await diagPanel.getByRole('button', { name: '关闭实时诊断流', exact: true }).click();
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      await settings.waitFor({ state: 'detached' });

      // WP-13: First-class top-level Mount Center workspace (no SettingsDialog jump, single-line compact status pills, zero lifecycle jargon)
      await page.locator('[data-testid="nav-mount-center"]').click();
      assert.equal(await settings.count(), 0, 'Clicking 磁盘挂载 must not jump into SettingsDialog');
      const mountMgr = page.locator('[data-testid="mounts-manager"]');
      await mountMgr.waitFor();
      await mountMgr.getByLabel('挂载名称').fill('E2E只读挂载');
      const roOptVal = await mountMgr.getByLabel('挂载连接').locator('option', { hasText: 'MinIO-ReadOnly' }).getAttribute('value');
      await mountMgr.getByLabel('挂载连接').selectOption(roOptVal);
      if (process.platform === 'win32') {
        const availOpts = await mountMgr.getByLabel('挂载盘符').locator('option').allInnerTexts();
        const driveChoice = availOpts.find(t => /^[A-Z]:$/.test(t.trim()));
        if (driveChoice) {
          await mountMgr.getByLabel('挂载盘符').selectOption(driveChoice.trim());
          await mountMgr.getByRole('button', { name: '保存挂载目标', exact: true }).click();
          await mountMgr.getByText('E2E只读挂载', { exact: true }).waitFor();
          await mountMgr.locator('.bv-mount-status-row').getByText('只读', { exact: true }).waitFor();
          assert.equal((await mountMgr.innerText()).includes('受控独立生命周期'), false);
          await mountMgr.getByRole('button', { name: '删除' }).first().click();
          await mountMgr.getByText(/尚未配置任何本地挂载点/).waitFor();
        }
      } else {
        const prefilledMountPoint = await mountMgr.getByLabel('挂载点').inputValue();
        assert.equal(
          prefilledMountPoint.endsWith('/BucketMounts/E2E只读挂载'),
          true,
          `Expected defaultMountRoot prefill ending with /BucketMounts/E2E只读挂载, got: ${prefilledMountPoint}`,
        );
        if (process.platform === 'darwin') {
          const mountHeaderText = await mountMgr.innerText();
          assert.equal(mountHeaderText.includes('系统原生挂载已就绪'), true, 'macOS Mount Center must report 系统原生挂载已就绪');
          assert.equal(mountHeaderText.includes('macFUSE'), false, 'macOS Mount Center must not prompt for macFUSE');
        }
        await mountMgr.getByLabel('挂载点').fill(path.join(temporary, 'posix-mount-target'));
        await mountMgr.getByRole('button', { name: '保存挂载目标', exact: true }).click();
        await mountMgr.getByText('E2E只读挂载', { exact: true }).waitFor();
        await mountMgr.locator('.bv-mount-status-row').getByText('只读', { exact: true }).waitFor();
        assert.equal((await mountMgr.innerText()).includes('受控独立生命周期'), false);
        await mountMgr.getByRole('button', { name: '删除' }).first().click();
        await mountMgr.getByText(/尚未配置任何本地挂载点/).waitFor();

        if (process.platform === 'darwin') {
          // AT-164 live macOS nfsmount E2E: non-empty folder guard + zero-driver live S3 mount/write/unmount
          const nonEmptyDir = path.join(temporary, 'darwin-non-empty-guard');
          await mkdir(nonEmptyDir, { recursive: true });
          await writeFile(path.join(nonEmptyDir, 'existing-local.txt'), 'do-not-shadow\n', 'utf8');
          const rwOptVal = await mountMgr.getByLabel('挂载连接', { exact: true }).locator('option', { hasText: 'MinIO-E2E' }).getAttribute('value');
          await mountMgr.getByLabel('挂载连接', { exact: true }).selectOption(rwOptVal);
          assert.equal(
            await mountMgr.getByLabel('VFS 缓存模式', { exact: true }).locator('option[value="off"]').evaluate(el => el.disabled),
            true,
            'Writable macOS nfsmount must disable off cache option in UI',
          );
          await mountMgr.getByLabel('挂载名称', { exact: true }).fill('E2E非空目录拦截');
          await mountMgr.getByRole('combobox', { name: '挂载 Bucket', exact: true }).fill(bucket);
          await mountMgr.getByLabel('挂载点', { exact: true }).fill(nonEmptyDir);
          await mountMgr.getByRole('button', { name: '保存挂载目标', exact: true }).click();
          await mountMgr.getByText('E2E非空目录拦截', { exact: true }).waitFor();
          await mountMgr.getByRole('button', { name: '挂载', exact: true }).first().click();
          await mountMgr.getByText(/目标挂载目录非空/).waitFor({ timeout: 10000 });
          assert.equal(await readFile(path.join(nonEmptyDir, 'existing-local.txt'), 'utf8'), 'do-not-shadow\n');
          await mountMgr.getByRole('button', { name: '删除' }).first().click();
          await mountMgr.getByText(/尚未配置任何本地挂载点/).waitFor();

          const liveMountDir = path.join(temporary, 'darwin-live-nfsmount');
          await mountMgr.getByLabel('挂载连接', { exact: true }).selectOption(rwOptVal);
          await mountMgr.getByLabel('挂载名称', { exact: true }).fill('E2E原生NFS读写');
          await mountMgr.getByRole('combobox', { name: '挂载 Bucket', exact: true }).fill(bucket);
          await mountMgr.getByLabel('挂载路径前缀', { exact: true }).fill(remotePrefix.replace(/\/+$/, ''));
          await mountMgr.getByLabel('挂载点', { exact: true }).fill(liveMountDir);
          await mountMgr.getByRole('button', { name: '保存挂载目标', exact: true }).click();
          await mountMgr.getByText('E2E原生NFS读写', { exact: true }).waitFor();
          await mountMgr.getByRole('button', { name: '挂载', exact: true }).first().click();
          await mountMgr.locator('.bv-mount-status-row').getByText('已挂载', { exact: true }).waitFor({ timeout: 25000 });
          await mountMgr.locator('.bv-mount-status-row').getByText('可读写', { exact: true }).waitFor();

          const mountedProbeFile = path.join(liveMountDir, 'nfsmount-probe.txt');
          await writeFile(mountedProbeFile, 'macos-nfsmount-live-ok\n', 'utf8');
          assert.equal(await readFile(mountedProbeFile, 'utf8'), 'macos-nfsmount-live-ok\n');

          // Wait for VFS writeback cache (~5s default) to flush to live MinIO S3 before unmounting
          const deadline = Date.now() + 20000;
          let uploadedToS3 = false;
          while (Date.now() < deadline) {
            let remoteBody = '';
            try {
              remoteBody = execFileSync(
                rcloneBin,
                ['--config', '/dev/null', 'cat', `BVE2EVERIFY:${bucket}/${remotePrefix}nfsmount-probe.txt`],
                {
                  encoding: 'utf8',
                  stdio: ['ignore', 'pipe', 'ignore'],
                  env: {
                    ...process.env,
                    RCLONE_CONFIG_BVE2EVERIFY_TYPE: 's3',
                    RCLONE_CONFIG_BVE2EVERIFY_PROVIDER: 'Minio',
                    RCLONE_CONFIG_BVE2EVERIFY_ACCESS_KEY_ID: minioCred.accessKey,
                    RCLONE_CONFIG_BVE2EVERIFY_SECRET_ACCESS_KEY: minioCred.secretKey,
                    RCLONE_CONFIG_BVE2EVERIFY_ENDPOINT: minioUrl,
                    RCLONE_CONFIG_BVE2EVERIFY_FORCE_PATH_STYLE: 'true',
                  },
                },
              );
            } catch {}
            const mountClean = await page.evaluate(async () => {
              const res = await window.workbenchMounts.list();
              if (!res.success) return false;
              const active = res.value.entries.find(e => e.config.name === 'E2E原生NFS读写');
              if (!active) return false;
              const s = active.vfsStats;
              return !s || (s.uploadsInProgress === 0 && s.uploadsQueued === 0);
            });
            if (remoteBody === 'macos-nfsmount-live-ok\n' && mountClean) {
              uploadedToS3 = true;
              break;
            }
            await new Promise(r => setTimeout(r, 500));
          }
          assert.equal(uploadedToS3, true, 'File written into macOS nfsmount must sync to live MinIO S3');

          await mountMgr.getByRole('button', { name: '卸载', exact: true }).first().click();
          await mountMgr.locator('.bv-mount-status-row').getByText('未挂载', { exact: true }).waitFor({ timeout: 15000 });
          await mountMgr.getByRole('button', { name: '删除' }).first().click();
          await mountMgr.getByText(/尚未配置任何本地挂载点/).waitFor();
        }
      }
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      record('AT-030/AT-031/WP-13: Top-level Mount Center workspace, compact single-line status pills, and dataReadOnly enforcement verified live.');

      assert.equal(await page.locator('nav').filter({ hasText: '诊断与指标' }).count(), 0);
      const wp19Snapshot = await page.evaluate(async () => {
        const snap = await window.fuse.getDriveSnapshot();
        const available = window.fuse.availableDriveLetters();
        let preMountRetired = false;
        try {
          await window.fuse.preMountCleanup({ id: 'probe-id', name: 'p', connectionId: 'c', bucket: 'b', mountPoint: 'Z:' });
        } catch (err) {
          preMountRetired = String(err?.message || err).includes('RETIRED_UNSAFE_OPERATION');
        }
        return {
          status: snap.status,
          hasDrives: Array.isArray(snap.drives),
          hasAvailable: Array.isArray(available),
          preMountRetired,
          hasGetMountConfig: typeof (window.fuse).getMountConfig === 'function',
        };
      });
      assert.equal(['complete', 'unavailable'].includes(wp19Snapshot.status), true);
      assert.equal(wp19Snapshot.hasDrives, true);
      assert.equal(wp19Snapshot.hasAvailable, true);
      assert.equal(wp19Snapshot.preMountRetired, true);
      assert.equal(wp19Snapshot.hasGetMountConfig, false);
      record('AT-070..075 / AT-105..111: WP-22 Settings diagnostics/quota UI & WP-19 drive snapshot/retirements verified live.');

      // WP-32 (AT-155): Quick Download to authorized Default Download Dir -> silent queue into MiniTransferBar; second download (conflict) -> 440px QuickTransferPreflightDrawer
      const defaultDlDir = path.join(temporary, 'default-download-dir');
      await mkdir(defaultDlDir, { recursive: true });
      const setDefDlRes = await page.evaluate(async (dir) => {
        return await window.workbenchLocalRoots.setDefaultDownloadDir({ path: dir });
      }, defaultDlDir);
      assert.equal(setDefDlRes.success, true);
      assert.equal(setDefDlRes.value.roots.some(r => r.path === defaultDlDir), false, 'Default download dir must not pollute localRoots');

      await page.getByRole('navigation', { name: '工作台导航' }).getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });

      // 1st click: zero conflict -> silent start into MiniTransferBar without leaving .file-workbench
      await sourcePane.getByRole('button', { name: '下载 renamed-report.csv', exact: true }).click();
      const miniBar = page.locator('[data-testid="mini-transfer-bar"]');
      await miniBar.waitFor({ timeout: 15000 });
      await miniBar.getByText('传输已完成').waitFor({ timeout: 30000 });
      assert.equal(await page.locator('.file-workbench').isVisible(), true);
      assert.equal(await page.locator('[data-testid="quick-preflight-drawer"]').count(), 0);
      assert.equal(await readFile(path.join(defaultDlDir, 'renamed-report.csv'), 'utf8'), 'id,name\n1,alpha\n');

      // 2nd click on same file: overwriteCount === 1 -> opens 440px slide-over QuickTransferPreflightDrawer without leaving .file-workbench
      await sourcePane.getByRole('button', { name: '下载 renamed-report.csv', exact: true }).click();
      const preflightDrawer = page.locator('[data-testid="quick-preflight-drawer"]');
      await preflightDrawer.waitFor({ timeout: 15000 });
      assert.equal(await page.locator('.file-workbench').isVisible(), true);
      await preflightDrawer.getByText('确认传输计划').waitFor();
      await preflightDrawer.getByText('覆盖', { exact: true }).waitFor({ timeout: 15000 });
      await preflightDrawer.getByRole('button', { name: '开始传输', exact: true }).click();
      await preflightDrawer.waitFor({ state: 'detached', timeout: 15000 });
      await miniBar.getByText('传输已完成').waitFor({ timeout: 30000 });
      record('AT-155: Quick download silent queue into MiniTransferBar, conflict slide-over drawer, and de-jargoned copy verified E2E.');

      // WP-33 (AT-156): Dual-pane compare mode + sync diffs, bounded remote search, and persisted path bookmarks
      await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).click();
      await sourcePane.getByText('root-note.txt', { exact: true }).waitFor({ timeout: 10000 });
      await page.getByRole('button', { name: '打开目标视图', exact: true }).click();
      const targetPane = page.locator('[data-side="target"]');
      await targetPane.waitFor();
      const targetConnOpt = await targetPane.getByLabel('目标存储', { exact: true }).locator('option', { hasText: 'MinIO-E2E' }).getAttribute('value');
      await targetPane.getByLabel('目标存储', { exact: true }).selectOption(targetConnOpt);
      await targetPane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });

      const compareBar = page.locator('[data-testid="dual-compare-bar"]');
      await compareBar.waitFor();
      await compareBar.getByRole('button', { name: '对比差异', exact: true }).click();
      await compareBar.getByRole('button', { name: /仅源端/ }).click();
      await sourcePane.locator('.bv-diff-pill', { hasText: '仅源端' }).first().waitFor();
      await compareBar.getByRole('button', { name: /全部/ }).click();

      // Cross-pane diff sync for a unique local file into MinIO-E2E via silent/drawer flow
      const crossDropFile = path.join(localRootDir, 'cross-pane-only.txt');
      await writeFile(crossDropFile, 'cross-pane-sync-body\n', 'utf8');
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.getByText('cross-pane-only.txt', { exact: true }).waitFor({ timeout: 10000 });
      await sourcePane.getByLabel('选择 cross-pane-only.txt', { exact: true }).check();
      await compareBar.getByRole('button', { name: '同步差异到目标', exact: true }).click();
      await miniBar.getByText('传输已完成').waitFor({ timeout: 30000 });
      await targetPane.getByText('cross-pane-only.txt', { exact: true }).waitFor({ timeout: 15000 });
      await targetPane.getByRole('button', { name: '关闭目标存储', exact: true }).click();

      // Bounded remote recursive search on MinIO-E2E from root prefix finding deep leaf.txt
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByRole('group', { name: '源存储检索范围' }).getByRole('button', { name: '远端检索', exact: true }).click();
      const remoteInput = sourcePane.getByLabel('源存储远端检索关键字', { exact: true });
      await remoteInput.fill('leaf.txt');
      await remoteInput.press('Enter');
      await sourcePane.locator('[data-testid="remote-search-bar"]').getByText(/匹配 1 项/).waitFor({ timeout: 15000 });
      await sourcePane.getByText('wp28-ux/chain-a/chain-b/chain-c/chain-d/leaf.txt', { exact: true }).waitFor({ timeout: 10000 });
      await sourcePane.locator('[data-testid="remote-search-bar"]').getByRole('button', { name: '返回当前列表', exact: true }).click();
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 10000 });

      // Path bookmark toggle + sidebar quick jump
      await sourcePane.getByRole('button', { name: 'wp28-ux', exact: true }).click();
      await sourcePane.locator('.file-name button.bv-text-button', { hasText: 'chain-a' }).waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: '源存储收藏当前路径', exact: true }).click();
      const bookmarksSection = sidebar.locator('section.bv-bookmarks-section');
      await bookmarksSection.waitFor({ timeout: 10000 });
      await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).click();
      await sourcePane.getByText('root-note.txt', { exact: true }).waitFor({ timeout: 10000 });
      await bookmarksSection.locator('button.connection-main').first().click();
      await sourcePane.locator('.file-name button.bv-text-button', { hasText: 'chain-a' }).waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: '源存储上一级' }).click();
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      record('AT-156: Dual-pane compare bar & diff sync, bounded remote recursive search, and persisted path bookmarks verified E2E.');

      // WP-35 (AT-158): Editable S3 object metadata, PreviewApp text save-back + ETAG_CONFLICT guard, batch presigned share, and copy filter presets
      // 1) Editable S3 headers & custom metadata on MinIO-E2E vs read-only on MinIO-ReadOnly
      await sourcePane.getByText('renamed-report.csv', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '对象详情 / 元数据…', exact: true }).click();
      const editMetaDialog = page.getByRole('dialog', { name: '对象详情 / 元数据' });
      await editMetaDialog.waitFor();
      await editMetaDialog.getByLabel('对象 Content-Type', { exact: true }).fill('text/csv; charset=utf-8');
      await editMetaDialog.getByLabel('对象 Cache-Control', { exact: true }).fill('public, max-age=600');
      await editMetaDialog.getByRole('button', { name: '+ 添加属性', exact: true }).click();
      await editMetaDialog.getByLabel('自定义元数据键 1', { exact: true }).fill('owner');
      await editMetaDialog.getByLabel('自定义元数据值 1', { exact: true }).fill('bucketview-v1');
      await editMetaDialog.getByRole('button', { name: '保存对象属性', exact: true }).click();
      await page.locator('.bv-toast').filter({ hasText: '已更新对象属性头与元数据。' }).waitFor({ timeout: 15000 });
      await editMetaDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await editMetaDialog.waitFor({ state: 'detached' });

      await page.getByRole('button', { name: '选择连接 MinIO-ReadOnly', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.getByText('renamed-report.csv', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByText('renamed-report.csv', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '对象详情 / 元数据…', exact: true }).click();
      await editMetaDialog.waitFor();
      await editMetaDialog.getByRole('cell', { name: 'public, max-age=600', exact: true }).waitFor({ timeout: 10000 });
      await editMetaDialog.getByRole('cell', { name: 'bucketview-v1', exact: true }).waitFor({ timeout: 10000 });
      assert.equal(await editMetaDialog.getByRole('button', { name: '保存对象属性', exact: true }).count(), 0);
      await editMetaDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await editMetaDialog.waitFor({ state: 'detached' });

      // 2) PreviewApp text save-back + external modification ETAG_CONFLICT guard on MinIO-E2E
      await page.getByRole('button', { name: '选择连接 MinIO-E2E', exact: true }).click();
      await sourcePane.getByRole('button', { name: '源存储刷新', exact: true }).click();
      await sourcePane.getByText('cross-pane-only.txt', { exact: true }).waitFor({ timeout: 15000 });
      await sourcePane.getByRole('button', { name: '预览 cross-pane-only.txt', exact: true }).click();
      const editablePreviewPage = await waitForPreviewWindow();
      const saveBackBtn = editablePreviewPage.getByRole('button', { name: '保存回写', exact: true });
      await saveBackBtn.waitFor({ timeout: 15000 });
      await editablePreviewPage.locator('.monaco-editor').waitFor({ timeout: 15000 });
      await editablePreviewPage.waitForFunction(() => typeof window.__bvPreviewSetText === 'function', { timeout: 15000 });
      await editablePreviewPage.waitForTimeout(500);
      await editablePreviewPage.evaluate(() => window.__bvPreviewSetText('edited-from-preview-v1\n'));
      await editablePreviewPage.waitForFunction(
        () => !document.querySelector('button[aria-label="保存回写"]')?.hasAttribute('disabled'),
        { timeout: 10000 }
      );
      await saveBackBtn.click();
      await editablePreviewPage.getByText('已保存回写到云端').waitFor({ timeout: 15000 });

      // Externally overwrite object in MinIO to change its ETag, then attempt a stale save -> must fail with ETAG_CONFLICT
      const externalConflictSrc = path.join(temporary, 'external-conflict.txt');
      await writeFile(externalConflictSrc, 'externally-modified-on-s3\n', 'utf8');
      const rcloneConflictEnv = {
        ...process.env,
        RCLONE_CONFIG: '',
        RCLONE_S3_PROVIDER: 'Other',
        RCLONE_S3_ENDPOINT: minioUrl,
        RCLONE_S3_REGION: 'cn-changsha-test',
        RCLONE_S3_ACCESS_KEY_ID: minioCred.accessKey,
        RCLONE_S3_SECRET_ACCESS_KEY: minioCred.secretKey,
        RCLONE_S3_FORCE_PATH_STYLE: 'true',
      };
      execFileSync(
        rcloneBin,
        ['copyto', externalConflictSrc, `:s3:${bucket}/${remotePrefix}cross-pane-only.txt`],
        { encoding: 'utf8', env: rcloneConflictEnv, windowsHide: true }
      );

      await editablePreviewPage.evaluate(() => window.__bvPreviewSetText('stale-save-attempt-v2\n'));
      await saveBackBtn.click();
      await editablePreviewPage.locator('.text-save-error[data-error-code="ETAG_CONFLICT"]').waitFor({ timeout: 15000 });
      await editablePreviewPage.evaluate(() => window.close());
      await editablePreviewPage.getByRole('button', { name: /放弃\s*修改/ }).click({ noWaitAfter: true }).catch(err => {
        if (!String(err?.message || err).includes('closed')) throw err;
      });
      await page.waitForTimeout(300);

      // 3) Multi-select batch presigned share (2 S3 files -> 2 newline-joined valid URLs)
      await sourcePane.getByLabel('选择 renamed-report.csv', { exact: true }).check();
      await sourcePane.getByLabel('选择 cross-pane-only.txt', { exact: true }).check();
      await sourcePane.getByText('cross-pane-only.txt', { exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '批量分享（生成 2 条预签名链接）…', exact: true }).click();
      const batchShareDialog = page.getByRole('dialog', { name: '批量生成预签名分享链接（2 项）' });
      await batchShareDialog.waitFor();
      await page.waitForFunction(
        () => {
          const el = document.querySelector('textarea[aria-label="预签名链接"]');
          if (!(el instanceof HTMLTextAreaElement)) return false;
          const lines = el.value.trim().split(/\r?\n/).filter(l => l.startsWith('http'));
          return lines.length === 2;
        },
        { timeout: 10000 }
      );
      const batchUrls = (await batchShareDialog.getByLabel('预签名链接', { exact: true }).inputValue()).trim().split(/\r?\n/);
      assert.equal(batchUrls.length, 2);
      const batchRes1 = await fetch(batchUrls[0]);
      const batchRes2 = await fetch(batchUrls[1]);
      assert.equal(batchRes1.status, 200);
      assert.equal(batchRes2.status, 200);
      const batchBodies = new Set([await batchRes1.text(), await batchRes2.text()]);
      assert.equal(batchBodies.has('externally-modified-on-s3\n'), true);
      assert.equal(batchBodies.has('id,name\n1,alpha\n'), true);
      await batchShareDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await batchShareDialog.waitFor({ state: 'detached' });
      await sourcePane.getByLabel('选择 renamed-report.csv', { exact: true }).uncheck();
      await sourcePane.getByLabel('选择 cross-pane-only.txt', { exact: true }).uncheck();

      // 4) Transfer exclude filter presets (.DS_Store & *.tmp) in TransferPipelineCreator
      const filterSrcDir = path.join(localRootDir, 'filter-batch');
      await mkdir(filterSrcDir, { recursive: true });
      await writeFile(path.join(filterSrcDir, 'keep-data.json'), '{"ok":true}\n', 'utf8');
      await writeFile(path.join(filterSrcDir, '.DS_Store'), 'mac-junk', 'utf8');
      await writeFile(path.join(filterSrcDir, 'scratch.tmp'), 'temp-junk', 'utf8');

      await openPipelineEditor();
      await copyView.locator('[data-testid="mode-copy"]').click();
      await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
      await setPipelineSubpath('source', 'filter-batch/');
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', `${remotePrefix}filtered-out/`);
      if (!(await copyView.locator('[data-testid="advanced-policy-panel"]').isVisible())) {
        await copyView.locator('[data-testid="toggle-advanced-policy"]').click();
      }
      await copyView.getByLabel('排除过滤规则').fill('');
      await copyView.getByRole('button', { name: '排除 .DS_Store', exact: true }).click();
      await copyView.getByRole('button', { name: '排除 *.tmp', exact: true }).click();
      await copyView.locator('[data-testid="pipeline-preview-btn"]').click();
      await copyView.getByRole('cell', { name: 'keep-data.json', exact: true }).waitFor({ timeout: 15000 });
      assert.equal(await copyView.getByRole('cell', { name: '.DS_Store', exact: true }).count(), 0);
      assert.equal(await copyView.getByRole('cell', { name: 'scratch.tmp', exact: true }).count(), 0);
      await copyView.getByLabel('批准本次预演执行').check();
      await copyView.locator('[data-testid="pipeline-confirm-start-btn"]').click();
      await runsStage.waitFor();
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });
      record('AT-158: S3 metadata editing, PreviewApp text save-back with ETAG_CONFLICT guard, batch presigned share & transfer filter presets verified E2E.');

      // DS-25 (WP-36..38 / AT-159..162): Enriched Run Summaries, Schema v6 Per-File Ledger + CSV Formula Guard, Zero-Jargon Master-Detail & Visual Pipeline
      // 1) AT-160: Transfer formula-prefixed filename under default verification -> ledger shows '✓ 已完成' (never '校验通过') & CSV neutralizes '=1+1'
      const ledgerSrcDir = path.join(localRootDir, 'ledger-csv-batch');
      await mkdir(ledgerSrcDir, { recursive: true });
      await writeFile(path.join(ledgerSrcDir, '=1+1-formula.txt'), 'safe-ledger-csv\n', 'utf8');
      await writeFile(path.join(ledgerSrcDir, 'plain-ok.txt'), 'plain-ok-body\n', 'utf8');

      await openPipelineEditor();
      await copyView.locator('[data-testid="mode-copy"]').click();
      if (!(await copyView.locator('[data-testid="advanced-policy-panel"]').isVisible())) {
        await copyView.locator('[data-testid="toggle-advanced-policy"]').click();
      }
      await copyView.getByLabel('排除过滤规则').fill('');
      await copyView.getByLabel('传输校验策略').selectOption('default');
      await copyView.getByLabel('源存储入口').selectOption(rootOptionVal);
      await setPipelineSubpath('source', 'ledger-csv-batch/');
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', `${remotePrefix}ledger-out/`);
      await copyView.locator('[data-testid="pipeline-smart-start-btn"]').click();
      await runsStage.waitFor({ timeout: 15000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });

      await runsStage.locator('[data-testid="transfer-run-card"]').first().click();
      const ledgerSection = runsStage.locator('[data-testid="run-ledger-section"]');
      await ledgerSection.getByText('=1+1-formula.txt', { exact: true }).waitFor({ timeout: 10000 });
      await ledgerSection.getByText('plain-ok.txt', { exact: true }).waitFor({ timeout: 10000 });
      const ledgerText = await ledgerSection.innerText();
      assert.equal(ledgerText.includes('✓ 已完成'), true, 'Default verification ledger must display 已完成');
      assert.equal(ledgerText.includes('校验通过'), false, 'Default verification ledger must never claim cryptographic 校验通过');

      const topRunId = await page.evaluate(async () => {
        const res = await window.workbenchRuns.list({ limit: 5 });
        return res.success && res.value.items[0] ? res.value.items[0].runId : '';
      });
      assert.ok(topRunId);
      const csvExport = await page.evaluate(async (rid) => {
        return await window.workbenchRuns.exportLedgerCsv({ runId: rid });
      }, topRunId);
      assert.equal(csvExport.success, true);
      assert.equal(csvExport.value.rowCount, 2);
      assert.equal(csvExport.value.csv.startsWith('\uFEFF序号,文件相对路径,'), true);
      assert.equal(csvExport.value.csv.includes('"\'=1+1-formula.txt"'), true, 'CSV export must neutralize leading = formula prefix');
      record('AT-160: Schema v6 per-file ledger reconciliation, honest verification label, and formula-safe CSV export verified E2E.');

      // 2) AT-159: Every run summary card displays deterministic human title & route (zero bare "传输任务") + terminal single-row deletion
      const runTitles = await runsStage.locator('[data-testid="transfer-run-card"] .bv-tc-run-title').allInnerTexts();
      assert.equal(runTitles.length >= 5, true);
      for (const title of runTitles) {
        assert.notEqual(title.trim(), '传输任务', `Run card fell back to bare '传输任务': ${title}`);
        assert.equal(title.includes(':'), false, `Run card leaked raw conn:bucket syntax: ${title}`);
      }
      const beforeDelCount = await runsStage.locator('[data-testid="transfer-run-card"]').count();
      await runsStage.locator('[data-testid="transfer-run-card"]').last().locator('[data-testid="delete-run-btn"]').click();
      await page.locator('.bv-toast').filter({ hasText: '已移除该条传输记录。' }).waitFor({ timeout: 10000 });
      assert.equal(await runsStage.locator('[data-testid="transfer-run-card"]').count(), beforeDelCount - 1);
      record('AT-159: Enriched CopyRunSummary human titles, zero bare "传输任务" rows, and terminal run record deletion verified E2E.');

      // 3) AT-161: Primary surface zero-UUID/zero-JSON/zero-jargon audit, ⋯ technical drawer, MiniTransferBar 查看详情, and 打开目标位置
      assert.equal(await runsStage.locator('[data-testid="transfer-tech-drawer"]').count(), 0);
      const primaryRunsText = await runsStage.innerText();
      assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(primaryRunsText), false, 'Primary Transfer Center surface leaked a raw UUID');
      for (const forbiddenToken of ['"schemaVersion"', '（快照）', '(快照)', 'adHoc', 'savedDefinition', 'INSTANCE_LOST', 'ENGINE_FAILED', 'SQLite', 'WP-22']) {
        assert.equal(primaryRunsText.includes(forbiddenToken), false, `Primary Transfer Center leaked technical token: ${forbiddenToken}`);
      }
      await runsStage.locator('[data-testid="toggle-tech-drawer"]').click();
      const techDrawer = runsStage.locator('[data-testid="transfer-tech-drawer"]');
      await techDrawer.waitFor();
      const techText = await techDrawer.innerText();
      assert.equal(techText.includes(topRunId), true, 'Secondary technical drawer must expose runId');
      assert.equal(techText.includes(minioCred.secretKey), false, 'Technical drawer must never leak S3 secret');
      await techDrawer.getByRole('button', { name: '关闭技术面板', exact: true }).click();
      await techDrawer.waitFor({ state: 'detached' });

      // Click 打开目标位置 on S3-destination run -> jumps straight to 文件浏览 at ledger-out/
      await runsStage.locator('[data-testid="open-run-destination"]').click();
      await page.locator('.file-workbench').waitFor({ timeout: 10000 });
      await sourcePane.getByText('plain-ok.txt', { exact: true }).waitFor({ timeout: 15000 });

      // Click 查看详情 on MiniTransferBar -> jumps straight back to 传输中心 -> 运行与台账
      await page.locator('[data-testid="mini-bar-open-detail"]').click();
      await runsStage.waitFor({ timeout: 10000 });
      record('AT-161: Zero-UUID/JSON/jargon primary Transfer Center, ⋯ technical drawer, MiniTransferBar 查看详情 & 打开目标位置 verified E2E.');

      // 4) AT-162: Visual pipeline "从当前文件浏览页一键带入", inline + 新建文件夹 on writable S3 target, conflict pill, and direct additive start
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).click();
      await sourcePane.getByText('root-note.txt', { exact: true }).waitFor({ timeout: 10000 });
      await sourcePane.getByLabel('选择 cross-pane-only.txt', { exact: true }).uncheck().catch(() => {});
      await sourcePane.getByLabel('选择 item-b [1].txt', { exact: true }).uncheck().catch(() => {});
      await sourcePane.getByLabel('选择 root-note.txt', { exact: true }).check();

      await openPipelineEditor();
      await copyView.locator('[data-testid="import-from-browser-btn"]').click();
      await copyView.getByText('单文件：root-note.txt').waitFor({ timeout: 10000 });
      await copyView.getByLabel('目标存储入口').selectOption(s3OptionVal);
      await copyView.getByRole('combobox', { name: '目标 Bucket', exact: true }).fill(bucket);
      await setPipelineSubpath('destination', remotePrefix);
      await copyView.locator('[data-testid="dest-inline-mkdir-toggle"]').click();
      await copyView.getByLabel('目标新建文件夹名称').fill('pipeline-inline-dir');
      await copyView.getByRole('button', { name: '创建并进入', exact: true }).click();
      await copyView.locator('[data-testid="dest-breadcrumb-trigger"]').getByRole('button', { name: 'pipeline-inline-dir', exact: true }).waitFor({ timeout: 10000 });
      await copyView.getByRole('radio', { name: '跳过已存在', exact: true }).click();
      await copyView.locator('[data-testid="pipeline-smart-start-btn"]').click();
      await runsStage.waitFor({ timeout: 15000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('已完成').waitFor({ timeout: 45000 });
      await runsStage.locator('[data-testid="transfer-run-card"]').first().getByText('上传 root-note.txt').waitFor();
      record('AT-162: Visual 3-column pipeline browser import, inline target mkdir, conflict pills & smart additive start verified E2E.');
    } finally {
      const cleanupEnv = {
        ...process.env,
        RCLONE_CONFIG: '',
        RCLONE_S3_PROVIDER: 'Other',
        RCLONE_S3_ENDPOINT: minioUrl,
        RCLONE_S3_REGION: 'cn-changsha-test',
        RCLONE_S3_ACCESS_KEY_ID: minioCred.accessKey,
        RCLONE_S3_SECRET_ACCESS_KEY: minioCred.secretKey,
        RCLONE_S3_FORCE_PATH_STYLE: 'true',
      };
      try {
        execFileSync(rcloneBin, ['purge', `:s3:${bucket}/${remotePrefix}`], { encoding: 'utf8', env: cleanupEnv, windowsHide: true });
      } catch {}
    }
  } else {
    console.log('SKIP AT-124 live MinIO S3 transfer (MinIO endpoint or credentials unavailable in this environment).');
  }

  // 5. AT-125: Restart cleans workspace tabs/drafts while keeping durable connections/roots/run history
  await closeApp(sessionHandle);
  sessionHandle = null;
  sessionHandle = await launchApp();
  page = sessionHandle.win;
  await page.locator('.workbench-shell').waitFor();
  assert.equal(await page.locator('.source-tab').count() <= 1, true);
  // Check local root, custom connection groups & durable TaskDefinitions survived restart while session grants are gone
  await page.getByRole('button', { name: '选择本地目录 TestRoot', exact: true }).waitFor();
  if (minioReachable && minioCred) {
    const sidebarAfterRestart = page.getByRole('complementary', { name: '连接侧栏' });
    await sidebarAfterRestart.locator('section.connection-group[data-group-color="emerald"]', { hasText: 'E2E主题组' })
      .getByRole('button', { name: '选择连接 MinIO-E2E', exact: true })
      .waitFor({ timeout: 10000 });
    await sidebarAfterRestart.locator('section.connection-group[data-group-color="violet"][aria-label="E2E空分组"]').waitFor();
    await sidebarAfterRestart.locator('section.bv-bookmarks-section').waitFor({ timeout: 10000 });
    const persistedBookmarks = await page.evaluate(() => window.workbenchBookmarks.list());
    assert.equal(persistedBookmarks.success, true);
    assert.equal(persistedBookmarks.value.length >= 1, true);
    const persistedTasks = await page.evaluate(() => window.workbenchTasks.listTasks());
    assert.equal(persistedTasks.success, true);
    assert.equal(persistedTasks.value.some(t => t.name === 'E2E持久任务'), true);
    const rootsAfterRestart = await page.evaluate(() => window.workbenchLocalRoots.list());
    assert.equal(rootsAfterRestart.success, true);
    assert.equal(rootsAfterRestart.value.roots.some(r => r.path.includes('session-upload-drop')), false);
  }
  record('AT-125: Restart starts clean session without workspace/draft recovery while preserving local roots, runs & tasks.');

  assert.deepEqual(pageErrors, [], `Unhandled page errors: ${pageErrors.join(' | ')}`);
  assert.deepEqual(consoleErrors, [], `Unhandled console errors: ${consoleErrors.join(' | ')}`);
  console.log(`Electron workbench UI verification: ${checks.length} checks passed.`);
} finally {
  await closeApp(sessionHandle);
  await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
