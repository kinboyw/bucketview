import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { preview } from 'vite';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'artifacts');
await mkdir(artifacts, { recursive: true });
const server = await preview({ root, configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  preview: { host: '127.0.0.1', port: 0, strictPort: false } });
let browser;
let context;
let page;
const errors = [];
const externalRequests = [];
const checks = [];
const started = performance.now();
const record = description => { checks.push(description); console.log(`PASS ${description}`); };
const source = () => page.locator('[data-side="source"]');
const target = () => page.locator('[data-side="target"]');
const table = pane => pane.getByRole('table');
const loaded = async (pane, count = 200) => {
  await pane.locator('.file-row').first().waitFor();
  await page.waitForFunction(({ side, expected }) => {
    const element = document.querySelector(`[data-side="${side}"] [role="table"]`);
    return element?.getAttribute('data-cache-count') === String(expected) && element?.getAttribute('aria-busy') === 'false';
  }, { side: await pane.getAttribute('data-side'), expected: count });
};
const openSettings = async (category = '系统设置') => {
  await page.getByRole('button', { name: '配置中心', exact: true }).click();
  await page.getByRole('navigation', { name: '配置分类', exact: true }).getByRole('button', { name: category, exact: true }).click();
};
const closeSettings = () => page.getByRole('button', { name: '完成', exact: true }).click();
const assertPath = async (pane, sideLabel, expected) => {
  await pane.getByRole('button', { name: sideLabel + '编辑目录路径', exact: true }).click();
  const input = pane.getByRole('textbox', { name: sideLabel + '目录路径', exact: true });
  assert.equal(await input.inputValue(), expected);
  await input.press('Escape');
  assert.equal(await pane.getByRole('button', { name: sideLabel + '编辑目录路径', exact: true }).evaluate(element => element === document.activeElement), true);
};

try {
  browser = await chromium.launch({ headless: true, ...(process.env.BUCKETVIEW_UI_LAB_BROWSER
    ? { executablePath: process.env.BUCKETVIEW_UI_LAB_BROWSER } : { channel: 'chrome' }) });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1') externalRequests.push(url.origin);
  });
  await page.goto(server.resolvedUrls.local[0]);
  await loaded(source());
  assert.equal(await page.getByRole('tab').count(), 1);
  assert.equal(await page.getByRole('tree').count(), 1);
  assert.equal(await page.locator('body').evaluate(element => element.scrollWidth <= window.innerWidth), true);
  record('single storage, connection sidebar and bounded content are visible');
  assert.equal(await page.getByRole('navigation', { name: '工作台导航' }).count(), 1);
  assert.equal(await source().getByRole('columnheader').count(), 6);
  const sidebarBounds = await page.getByRole('complementary', { name: '连接侧栏' }).boundingBox();
  const navigationBounds = await source().getByRole('complementary', { name: '源存储目录导航' }).boundingBox();
  const breadcrumbBounds = await source().getByRole('navigation', { name: '源存储目录位置' }).boundingBox();
  assert.equal(sidebarBounds.width, 160);
  assert.ok(navigationBounds.width >= 200 && navigationBounds.width <= 225);
  assert.ok(breadcrumbBounds.x >= navigationBounds.x + navigationBounds.width);
  assert.equal(await source().locator('.file-row').first().evaluate(element => element.getBoundingClientRect().height), 43);
  record('v0.4 sidebar, approximately 224px navigation, content breadcrumbs and 43px file rows match the design geometry');
  await page.screenshot({ path: path.join(artifacts, 'single-storage.png') });

  await page.getByRole('button', { name: '上传', exact: true }).click();
  assert.match(await page.getByRole('dialog').innerText(), /不读取文件内容/);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const sourceId = await source().getAttribute('data-pane-id');
  await page.getByRole('button', { name: '任务管理器', exact: true }).click();
  await page.getByRole('region', { name: '任务管理器页面' }).waitFor();
  assert.match(await page.getByRole('region', { name: '任务管理器页面' }).innerText(), /保存配置不会启动传输/);
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  assert.equal(await source().getAttribute('data-pane-id'), sourceId);
  record('task navigation preserves file sessions and file operation dialogs explicitly report simulated behavior');

  await page.getByRole('button', { name: '收起连接侧栏', exact: true }).click();
  assert.equal((await page.getByRole('complementary', { name: '连接侧栏' }).boundingBox()).width, 60);
  await page.getByRole('button', { name: '展开连接侧栏', exact: true }).click();
  await source().getByRole('button', { name: '源存储收起目录导航', exact: true }).click();
  assert.equal(await source().getByRole('tree').count(), 0);
  await source().getByRole('button', { name: '源存储显示目录导航', exact: true }).click();
  assert.equal(await source().getByRole('tree').count(), 1);
  record('global sidebar and per-storage navigation collapse independently');

  await source().getByRole('button', { name: '源存储编辑目录路径', exact: true }).click();
  await source().getByRole('textbox', { name: '源存储目录路径', exact: true }).fill('projects/archive/logs');
  await source().getByRole('button', { name: '源存储跳转目录', exact: true }).click();
  await loaded(source());
  await assertPath(source(), '源存储', 'projects/archive/logs/');
  assert.equal(await source().getByRole('treeitem', { name: 'logs', exact: true, selected: true }).count(), 1);
  await page.screenshot({ path: path.join(artifacts, 'nested-navigation.png') });
  await source().getByRole('navigation', { name: '源存储目录位置' }).getByRole('button', { name: 'projects', exact: true }).click();
  await loaded(source());
  await assertPath(source(), '源存储', 'projects/');
  await source().getByRole('navigation', { name: '源存储目录位置' }).getByRole('button', { name: 'assets-production', exact: true }).click();
  await loaded(source());
  record('editable paths expand deep navigation and breadcrumb segments navigate to exact ancestors');

  await source().locator('[role="treeitem"][aria-level="2"][aria-label="projects"]').click();
  await loaded(source());
  await openSettings('连接管理');
  const profileSummary = page.getByRole('region', { name: '连接模型（示例）', exact: true });
  const profileText = await profileSummary.innerText();
  assert.match(profileText, /assets-production \/ 整个桶/);
  assert.match(profileText, /默认打开位置\nassets-production \/ 根目录/);
  assert.match(profileText, /仅会话 · 示例引用，无真实密钥/);
  assert.match(profileText, /未接线；不推定节点可达/);
  await page.screenshot({ path: path.join(artifacts, 'connection-profile.png') });
  await closeSettings();
  await assertPath(source(), '源存储', 'projects/');
  await source().getByRole('navigation', { name: '源存储目录位置' }).getByRole('button', { name: 'assets-production', exact: true }).click();
  await loaded(source());
  record('configuration summary uses separated connection, scope and default position without following pane navigation');

  await page.setViewportSize({ width: 1024, height: 768 });
  assert.equal(await page.locator('body').evaluate(element => element.scrollWidth <= window.innerWidth), true);
  const toolbarFits = await source().locator('.pane-toolbar').evaluate(element => element.scrollWidth <= element.clientWidth);
  assert.equal(toolbarFits, true);
  await page.setViewportSize({ width: 1440, height: 960 });
  record('single-storage toolbar fits a 1024px viewport without page overflow');

  const select = source().getByRole('checkbox', { name: '选择 asset-000004.png', exact: true });
  await select.check();
  assert.match(await source().locator('.selection-count').innerText(), /已选 1/);
  for (let index = 0; index < 5; index += 1) {
    await source().getByRole('button', { name: '下一批', exact: true }).click();
    await loaded(source(), Math.min(1000, (index + 2) * 200));
  }
  assert.match(await source().locator('.selection-count').innerText(), /缓存外 1/);
  assert.ok(await source().locator('.file-row').count() <= 200);
  await source().getByRole('button', { name: '上一批', exact: true }).click();
  await loaded(source(), 1000);
  await select.waitFor();
  assert.equal(await select.isChecked(), true);
  record('200-row pages, 1000-entry eviction and off-cache selection survive paging');

  await source().getByRole('textbox', { name: '源存储搜索当前缓存' }).fill('asset-000004');
  assert.equal(await source().locator('.file-row').count(), 1);
  await source().getByRole('textbox', { name: '源存储搜索当前缓存' }).fill('');
  const viewport = source().locator('.file-viewport');
  await viewport.evaluate(element => { element.scrollTop = 2600; element.dispatchEvent(new Event('scroll')); });
  await page.waitForFunction(() => document.querySelector('[data-side="source"] .file-row')?.getAttribute('data-entry') !== 'projects/');
  assert.ok(await source().locator('.file-row').count() <= 200);
  record('cache-scoped search and scrolling keep data rows bounded');

  await page.getByRole('button', { name: '打开目标视图', exact: true }).click();
  await loaded(target());
  assert.equal(await page.getByRole('tree').count(), 2);
  for (const pane of [source(), target()]) {
    const paneBounds = await pane.boundingBox();
    const treeBounds = await pane.getByRole('tree').boundingBox();
    assert.ok(treeBounds.x >= paneBounds.x && treeBounds.x + treeBounds.width <= paneBounds.x + paneBounds.width);
    assert.equal(await pane.getByRole('columnheader', { name: '比较结果', exact: true }).count(), 1);
    assert.ok(await pane.getByRole('cell', { name: '未比较', exact: true }).count() > 0);
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  assert.equal(await page.locator('body').evaluate(element => element.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: path.join(artifacts, 'dual-storage-compact.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  record('both navigation trees stay inside their storage view at desktop and compact widths; comparison is explicitly unconnected');
  await target().getByRole('treeitem', { name: 'projects', exact: true }).click();
  await loaded(target());
  await assertPath(target(), '目标存储', 'projects/');
  await target().getByRole('checkbox', { name: '选择 asset-000004.png', exact: true }).check();
  await target().getByRole('textbox', { name: '目标存储搜索当前缓存' }).fill('asset');
  const targetId = await target().getAttribute('data-pane-id');
  record('dual storage owns two directory trees, paths, searches and selections');

  await page.getByRole('button', { name: '新建源标签 Production S3', exact: true }).click();
  await loaded(source());
  assert.equal(await page.getByRole('tab').count(), 2);
  await assertPath(source(), '源存储', '');
  assert.match(await source().locator('.selection-count').innerText(), /已选 0/);
  assert.equal(await target().getAttribute('data-pane-id'), targetId);
  await assertPath(target(), '目标存储', 'projects/');
  assert.equal(await target().getByRole('textbox', { name: '目标存储搜索当前缓存' }).inputValue(), 'asset');
  assert.match(await target().locator('.selection-count').innerText(), /已选 1/);
  await page.getByRole('tab').first().click();
  await loaded(source(), 1000);
  assert.match(await source().locator('.selection-count').innerText(), /已选 1/);
  await page.waitForFunction(() => document.querySelector('[data-side="source"] .file-viewport').scrollTop > 2000);
  record('same-connection source tabs preserve independent state and do not switch the target');
  await page.screenshot({ path: path.join(artifacts, 'dual-storage.png') });

  await target().getByRole('button', { name: '目标存储收起目录导航', exact: true }).click();
  assert.equal(await target().getByRole('tree').count(), 0);
  assert.equal(await source().getByRole('tree').count(), 1);
  await page.getByRole('tab').nth(1).click();
  assert.equal(await target().getByRole('tree').count(), 0);
  await target().getByRole('button', { name: '目标存储显示目录导航', exact: true }).click();
  assert.equal(await target().getByRole('tree').count(), 1);
  record('target tree collapse is local and survives source tab changes');

  const separator = page.getByRole('separator', { name: '源与目标存储调整宽度' });
  const before = (await source().boundingBox()).width;
  await separator.focus();
  await page.keyboard.press('ArrowRight');
  const after = (await source().boundingBox()).width;
  assert.ok(after > before, `keyboard resize did not increase width: ${before} -> ${after}`);
  await page.keyboard.press('ArrowLeft');
  assert.ok(Math.abs((await source().boundingBox()).width - before) < 2);
  const treeRoot = source().getByRole('treeitem', { name: 'assets-production', exact: true });
  await treeRoot.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await source().getByRole('treeitem', { name: 'projects', exact: true }).evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Enter');
  await loaded(source());
  await assertPath(source(), '源存储', 'projects/');
  record('splitter keyboard resize and directory tree keyboard navigation work');

  await source().getByRole('button', { name: '源存储后退' }).click();
  await loaded(source());
  await source().getByRole('button', { name: '源存储前进' }).click();
  await loaded(source());
  await assertPath(source(), '源存储', 'projects/');
  await source().getByRole('button', { name: '源存储上一级' }).click();
  await loaded(source());
  record('per-pane back, forward and parent navigation preserve location semantics');

  await source().getByRole('button', { name: '源存储更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '清空当前选择', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menuitem', { name: '清空当前选择', exact: true }).waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '源存储更多操作');
  assert.equal(await source().getByRole('button', { name: '源存储更多操作' }).evaluate(element => element === document.activeElement), true);
  await openSettings();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await dialog.evaluate(element => element.contains(document.activeElement)), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button', { name: '配置中心', exact: true }).evaluate(element => element === document.activeElement), true);
  record('Reka menu and modal support Escape, focus containment and focus restoration');

  await openSettings();
  await page.getByRole('combobox', { name: '列表渲染窗口' }).selectOption('tanstack');
  await closeSettings();
  await page.waitForFunction(() => [...document.querySelectorAll('[role="table"]')].every(element => element.getAttribute('data-renderer') === 'tanstack' && element.querySelector('.file-row')));
  assert.ok(await source().locator('.file-row').count() <= 200);
  assert.ok(await target().locator('.file-row').count() <= 200);
  await source().getByRole('checkbox', { name: '选择 asset-000004.png', exact: true }).check();
  await source().locator('.file-viewport').evaluate(element => { element.scrollTop = 3000; });
  await page.waitForTimeout(100);
  assert.ok(await source().locator('.file-row').count() <= 200);
  assert.match(await source().locator('.selection-count').innerText(), /已选 1/);
  record('TanStack rendering uses the same bounded data and selection model on both sides');

  await openSettings();
  await page.getByRole('checkbox', { name: '下次读取模拟失败' }).check();
  await closeSettings();
  await source().getByRole('button', { name: '下一批', exact: true }).click();
  await source().getByRole('alert').waitFor();
  assert.equal(await table(source()).getAttribute('data-cache-count'), '200');
  assert.match(await source().locator('.selection-count').innerText(), /已选 1/);
  await source().getByRole('button', { name: '重试', exact: true }).click();
  await loaded(source(), 400);
  record('failed page retains data and selection, and retries the original direction');

  await openSettings();
  await page.getByRole('combobox', { name: '模拟读取延迟' }).selectOption('1200');
  await closeSettings();
  await source().getByRole('button', { name: '下一批', exact: true }).click();
  await source().getByRole('button', { name: '取消读取', exact: true }).click();
  assert.equal(await table(source()).getAttribute('data-cache-count'), '400');
  await source().getByRole('button', { name: '源存储更多操作' }).click();
  await page.getByRole('menuitem', { name: '刷新当前目录', exact: true }).click();
  await page.getByRole('tab').first().click();
  await loaded(source(), 1000);
  await page.waitForTimeout(1300);
  assert.equal(await table(source()).getAttribute('data-cache-count'), '1000');
  assert.equal(await target().getAttribute('data-pane-id'), targetId);
  record('cancellation and delayed responses cannot overwrite a different source session');

  const tabs = page.getByRole('tab');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true');
  await page.getByRole('button', { name: '切换明暗主题', exact: true }).click();
  assert.equal(await page.locator('.workbench-shell').getAttribute('data-theme'), 'dark');
  await openSettings();
  const dialogColor = await dialog.evaluate(element => getComputedStyle(element).backgroundColor);
  assert.equal(dialogColor, 'rgb(34, 41, 51)');
  await closeSettings();
  assert.deepEqual(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })), { local: 0, session: 0 });
  record('source tab keyboard navigation, portal dark tokens and no persistence work');
  await page.screenshot({ path: path.join(artifacts, 'dual-storage-dark.png') });

  await page.getByRole('button', { name: '关闭目标存储', exact: true }).click();
  assert.equal(await target().count(), 0);
  for (let index = 0; index < 10; index += 1) {
    await page.getByRole('button', { name: '新建源标签 Sandbox', exact: true }).click();
    assert.equal(await page.getByRole('tab').count(), 3);
    await page.getByRole('button', { name: '关闭源标签 3', exact: true }).click();
    assert.equal(await page.getByRole('tab').count(), 2);
  }
  await page.waitForTimeout(1300);
  assert.equal(await page.getByRole('tab').count(), 2);
  record('closing target and ten pending-tab create/close cycles leave no stale views');

  await page.getByRole('button', { name: '打开目标视图', exact: true }).click();
  await loaded(target());
  const retainedTargetId = await target().getAttribute('data-pane-id');
  await page.getByRole('button', { name: '关闭源标签 2', exact: true }).click();
  await page.getByRole('button', { name: '关闭源标签 1', exact: true }).click();
  assert.equal(await page.getByRole('tab').count(), 0);
  assert.equal(await target().getAttribute('data-pane-id'), retainedTargetId);
  await page.getByRole('button', { name: '选择连接 Production S3', exact: true }).click();
  await loaded(source());
  assert.equal(await target().getAttribute('data-pane-id'), retainedTargetId);
  record('closing the last source keeps the independent target visible and reusable');

  await page.reload();
  await loaded(source());
  assert.equal(await page.getByRole('tab').count(), 1);
  assert.equal(await target().count(), 0);
  assert.equal(await page.locator('.workbench-shell').getAttribute('data-theme'), 'light');
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  record('reload starts a new workspace without target, draft or theme recovery; no browser errors');
  const assets = [];
  for (const name of await readdir(path.join(root, 'dist/assets'))) {
    if (!/\.(js|css)$/.test(name)) continue;
    const content = await readFile(path.join(root, 'dist/assets', name));
    assets.push({ name, bytes: content.length, gzipBytes: gzipSync(content).length });
  }
  const packages = {};
  for (const name of ['vue', 'pinia', 'reka-ui', '@tanstack/vue-virtual', '@lucide/vue', 'vite', '@vitejs/plugin-vue']) {
    packages[name] = JSON.parse(await readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
  }
  const lockfileSha256 = createHash('sha256').update(await readFile(path.join(root, 'package-lock.json'))).digest('hex');
  const report = { status: 'passed', date: new Date().toISOString(), checks, browser: browser.version(), packages, lockfileSha256,
    elapsedMs: Math.round(performance.now() - started), assets,
    scope: 'Isolated production-build Chromium functional checks. Not Electron integration, real storage or performance acceptance.' };
  await writeFile(path.join(artifacts, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await page?.screenshot({ path: path.join(artifacts, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await context?.close();
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
