import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = path.join(root, 'artifacts/completion');
await mkdir(artifacts, { recursive: true });
const server = await preview({ root, configFile: path.join(root, 'vite.config.ts'), preview: { host: '127.0.0.1', port: 0, strictPort: false } });
const browser = await chromium.launch({ headless: true, ...(process.env.BUCKETVIEW_UI_LAB_BROWSER ? { executablePath: process.env.BUCKETVIEW_UI_LAB_BROWSER } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(10000);
const checks = [];
const errors = [];
const external = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => { if (!/^(127\.0\.0\.1|localhost)$/.test(new URL(request.url()).hostname)) external.push(request.url()); });
const record = description => { checks.push(description); console.log('PASS ' + description); };
const source = () => page.locator('[data-side="source"]');
const target = () => page.locator('[data-side="target"]');
const button = name => page.getByRole('button', { name, exact: true });
const click = name => button(name).click();
const settings = () => page.getByRole('dialog', { name: '配置中心', exact: true });
const loaded = async (pane = source()) => {
  await pane.locator('.file-row').first().waitFor();
  await page.waitForFunction(side => document.querySelector(`[data-side="${side}"] [role="table"]`)?.getAttribute('aria-busy') === 'false', await pane.getAttribute('data-side'));
};
const pathTo = async (value, pane = source(), label = '源存储') => {
  await pane.getByRole('button', { name: label + '编辑目录路径', exact: true }).click();
  await pane.getByRole('textbox', { name: label + '目录路径', exact: true }).fill(value);
  await pane.getByRole('button', { name: label + '跳转目录', exact: true }).click();
  await loaded(pane);
};
const selectedPath = async (value, pane = source(), bucket = 'assets-production') => {
  const selected = pane.locator('[role="treeitem"][aria-selected="true"]');
  assert.equal(await selected.count(), 1);
  assert.deepEqual(JSON.parse(await selected.getAttribute('data-node-id')), [bucket, value]);
};
const save = async () => { await click('保存配置'); await settings().getByRole('status').filter({ hasText: '已保存到当前 Demo 会话' }).waitFor(); await click('完成'); await loaded(); };
const reset = async () => { await page.reload(); await loaded(); };
const screenshot = name => page.screenshot({ path: path.join(artifacts, name + '.png') });

try {
  await page.goto(server.resolvedUrls.local[0]); await loaded();
  await pathTo('//audit//'); await selectedPath('//audit//');
  await source().getByRole('button', { name: '源存储上一级', exact: true }).click(); await loaded(); await selectedPath('//audit/');
  await pathTo('projects//nested/');
  await source().getByRole('button', { name: '源存储上一级', exact: true }).click(); await loaded(); await selectedPath('projects//');
  await source().getByRole('navigation', { name: '源存储目录位置' }).getByRole('button', { name: '（空段）', exact: true }).click(); await selectedPath('projects//');
  await pathTo(' 项目 /空 格//'); await selectedPath(' 项目 /空 格//');
  await pathTo('//'); await selectedPath('//');
  await source().getByRole('button', { name: '源存储上一级', exact: true }).click(); await loaded(); await selectedPath('/');
  await source().getByRole('button', { name: '源存储上一级', exact: true }).click(); await loaded(); await selectedPath('');
  await pathTo('projects/../raw\\key*/'); await selectedPath('projects/../raw\\key*/');
  await screenshot('A-raw-prefix');
  record('AUD-01: raw prefixes retain leading, repeated and trailing separators and spaces; parent and breadcrumbs use exact ancestors.');

  await click('配置中心');
  await page.getByRole('textbox', { name: '默认打开路径', exact: true }).fill('projects/'); await save();
  await selectedPath('projects/');
  assert.deepEqual(JSON.parse(await source().getByRole('treeitem').first().getAttribute('data-node-id')), ['assets-production', '']);
  await source().getByRole('button', { name: '源存储上一级', exact: true }).click(); await loaded(); await selectedPath('');
  await click('新建当前连接源标签'); await loaded(); await selectedPath('projects/');
  await screenshot('A-scope-root');
  record('AUD-02: the scope root is separate from the default location; root selection and new tabs remain correct.');

  await click('配置中心');
  await page.getByRole('combobox', { name: '访问范围', exact: true }).selectOption('prefix');
  await page.getByRole('textbox', { name: '允许前缀', exact: true }).fill('projects//');
  await page.getByRole('textbox', { name: '默认打开路径', exact: true }).fill('projects//nested/'); await save();
  await selectedPath('projects//nested/');
  assert.deepEqual(JSON.parse(await source().getByRole('treeitem').first().getAttribute('data-node-id')), ['assets-production', 'projects//']);
  await source().getByRole('button', { name: '源存储上一级', exact: true }).click(); await loaded(); await selectedPath('projects//');
  assert.equal(await source().getByRole('button', { name: '源存储上一级', exact: true, includeHidden: true }).isDisabled(), true);
  await pathTo('outside/'); await selectedPath('projects//');
  await click('关闭提示');
  record('AUD-02: prefix scope blocks navigation above the access root and retains the original location after rejection.');

  await click('配置中心'); await page.getByRole('textbox', { name: '默认打开路径', exact: true }).fill(''); await save();
  await selectedPath('projects//');

  await click('配置中心');
  await page.getByRole('combobox', { name: '访问范围', exact: true }).selectOption('all');
  await page.getByRole('textbox', { name: '配置 Bucket', exact: true }).fill('');
  await page.getByRole('textbox', { name: '默认打开路径', exact: true }).fill(''); await save();
  await selectedPath('', source(), '');
  assert.equal(await button('上传').isDisabled(), true);
  assert.equal(await source().getByRole('button', { name: '源存储编辑目录路径', exact: true }).isDisabled(), true);
  await source().getByRole('button', { name: 'assets-backup', exact: true }).click(); await loaded(); await selectedPath('', source(), 'assets-backup');
  await source().getByRole('combobox', { name: '源存储选择 Bucket', exact: true }).selectOption('assets-sandbox'); await loaded(); await selectedPath('', source(), 'assets-sandbox');
  await click('打开目标视图'); await loaded(target());
  await target().getByRole('treeitem', { name: 'projects', exact: true }).click(); await loaded(target());
  await source().getByRole('combobox', { name: '源存储选择 Bucket', exact: true }).selectOption(''); await loaded();
  await selectedPath('', source(), ''); await selectedPath('projects/', target(), 'assets-backup');
  assert.equal(await button('预演复制').isDisabled(), true); assert.equal(await button('模拟比较').isDisabled(), true);
  await source().locator('.file-row').first().click({ button: 'right' });
  for (const name of ['上传文件…', '下载…', '删除所选项目…']) assert.equal(await page.getByRole('menuitem', { name, exact: true }).getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Escape'); assert.equal(await button('下载').isDisabled(), true);
  await screenshot('A-independent-buckets');
  record('AUD-03: all-bucket connections save without a default, open a virtual root, switch buckets per pane and disable file operations at the virtual root.');

  await reset(); await click('配置中心');
  await page.getByRole('combobox', { name: 'S3 寻址模式', exact: true }).selectOption('false');
  await page.getByRole('checkbox', { name: '锁定连接配置', exact: true }).check(); await save();
  await click('配置中心');
  assert.equal(await page.getByRole('textbox', { name: '连接名称', exact: true }).isDisabled(), true);
  assert.match(await settings().getByRole('region', { name: '连接模型（示例）' }).innerText(), /Virtual-hosted style/);
  await click('保存配置'); assert.match(await settings().getByRole('status').innerText(), /配置已锁定/);
  await click('解除配置锁定'); await click('确认操作');
  assert.equal(await page.getByRole('textbox', { name: '连接名称', exact: true }).isDisabled(), false);
  assert.equal(await page.getByRole('combobox', { name: 'S3 寻址模式', exact: true }).inputValue(), 'false');
  await screenshot('B-connection-options');
  await page.getByRole('checkbox', { name: '启用连接', exact: true }).uncheck();
  await click('保存配置'); await settings().getByRole('status').filter({ hasText: '已保存到当前 Demo 会话' }).waitFor(); await click('完成');
  assert.equal(await source().count(), 0); await click('新建源标签 Production S3');
  assert.equal(await source().count(), 0); assert.match(await page.getByRole('alert').innerText(), /已停用/);
  await click('配置中心'); await page.getByRole('checkbox', { name: '启用连接', exact: true }).check();
  await click('保存配置'); await click('完成'); await click('新建源标签 Production S3'); await loaded();
  record('AUD-04: addressing mode, enabled state and configuration lock round-trip; unlocking needs confirmation; disabled connections cannot open views.');

  await click('配置中心'); await click('系统设置');
  await page.getByRole('textbox', { name: '默认下载目录', exact: true }).fill('C:\\Demo\\Inbox');
  await page.getByRole('combobox', { name: '关闭主窗口', exact: true }).selectOption('exit');
  await page.getByRole('checkbox', { name: '退出前确认', exact: true }).uncheck();
  await click('查看日志'); assert.match(await page.getByLabel('示例日志').innerText(), /No storage backend/);
  await click('打开日志目录（模拟）'); assert.match(await settings().getByRole('status').innerText(), /不打开本机目录/);
  await screenshot('B-system-settings'); await click('完成'); await click('配置中心'); await click('系统设置');
  assert.equal(await page.getByRole('textbox', { name: '默认下载目录', exact: true }).inputValue(), 'C:\\Demo\\Inbox');
  assert.equal(await page.getByRole('combobox', { name: '关闭主窗口', exact: true }).inputValue(), 'exit');
  assert.equal(await page.getByRole('checkbox', { name: '退出前确认', exact: true }).isChecked(), false);
  record('AUD-05: download, close-window, exit-confirmation and log preferences survive settings reopen in the same session; native actions remain explicit simulations.');

  await click('扩展插件');
  for (const name of ['rclone', 'WinFsp', 'mpv']) {
    const field = page.getByRole('textbox', { name: name + ' 路径', exact: true });
    await field.fill('relative/path'); await click('模拟检测 ' + name);
    assert.match(await field.locator('xpath=ancestor::article').innerText(), /路径无效/);
    await field.fill('C:\\Demo\\' + name + '.exe'); await click('模拟检测 ' + name);
    assert.match(await field.locator('xpath=ancestor::article').innerText(), /示例可用 · 未检测本机/);
    await field.fill('C:\\Changed\\' + name + '.exe');
    assert.match(await field.locator('xpath=ancestor::article').innerText(), /待检测/);
  }
  await screenshot('B-plugin-paths'); await click('完成');
  await reset(); await click('配置中心'); await click('系统设置');
  assert.equal(await page.getByRole('checkbox', { name: '退出前确认', exact: true }).isChecked(), true);
  await click('扩展插件'); assert.equal(await page.getByRole('textbox', { name: 'rclone 路径', exact: true }).inputValue(), ''); await click('完成');
  record('AUD-05: all three plugin paths expose unconfigured, invalid, simulated and stale states; reload clears preferences and plugin state.');

  await reset();
  await source().locator('[data-entry="projects/"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '上传到此目录…', exact: true }).click();
  const upload = () => page.getByRole('dialog', { name: '上传文件', exact: true });
  assert.match(await upload().innerText(), /projects\//);
  const fixtureDirectory = path.join(artifacts, 'upload-fixture');
  await mkdir(path.join(fixtureDirectory, 'nested'), { recursive: true });
  await writeFile(path.join(fixtureDirectory, 'first.txt'), 'test metadata only');
  await writeFile(path.join(fixtureDirectory, 'nested/second.txt'), 'test metadata only');
  await page.getByLabel('选择上传目录', { exact: true }).setInputFiles(fixtureDirectory);
  assert.equal(await page.getByLabel('选择上传文件', { exact: true }).evaluate(element => element.files.length), 0);
  assert.match(await upload().innerText(), /upload-fixture\/nested\/second.txt/);
  await page.getByRole('checkbox', { name: '确认文件操作', exact: true }).check();
  await page.getByLabel('选择上传文件', { exact: true }).setInputFiles({ name: 'replacement.txt', mimeType: 'text/plain', buffer: Buffer.from('metadata') });
  assert.equal(await page.getByRole('checkbox', { name: '确认文件操作', exact: true }).isChecked(), false);
  await page.getByLabel('选择上传目录', { exact: true }).setInputFiles(fixtureDirectory);
  await screenshot('C-directory-upload');
  await page.getByRole('checkbox', { name: '确认文件操作', exact: true }).check(); await click('确认模拟上传');
  const drawer = page.getByRole('dialog', { name: '传输列表', exact: true });
  assert.match(await drawer.innerText(), /projects\//);
  await drawer.getByRole('button', { name: '文件结果', exact: true }).click();
  assert.match(await drawer.innerText(), /upload-fixture\/nested\/second.txt/); await click('关闭传输列表');
  record('AUD-06: uploading to a directory snapshots the destination, preserves folder-relative paths and requires renewed consent after file changes.');

  await source().locator('[data-entry="archive/"]').evaluate(element => {
    const transfer = new DataTransfer(); transfer.items.add(new File(['metadata'], 'dropped.txt', { type: 'text/plain' }));
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  assert.match(await upload().innerText(), /archive\//); assert.match(await upload().innerText(), /dropped.txt/);
  assert.equal(await button('确认模拟上传').isDisabled(), true);
  const excessiveFiles = Array.from({ length: 1001 }, (unused, index) => ({ name: `file-${index}.txt`, mimeType: 'text/plain', buffer: Buffer.alloc(0) }));
  await page.getByLabel('选择上传文件', { exact: true }).setInputFiles(excessiveFiles);
  assert.match(await upload().innerText(), /最多选择 1000/);
  await page.getByRole('checkbox', { name: '确认文件操作', exact: true }).check(); await click('确认模拟上传');
  assert.match(await upload().innerText(), /请先选择本地文件/); await click('取消');
  record('AUD-06: dropped files reuse the confirmation flow and directory destination; oversized file lists are rejected without partial submission.');

  await reset();
  await source().getByRole('checkbox', { name: '选择 asset-000005.json', exact: true }).check();
  for (let index = 0; index < 5; index += 1) { await source().getByRole('button', { name: '下一批', exact: true }).click(); await loaded(); }
  assert.match(await source().locator('.selection-count').innerText(), /缓存外 1/);
  await source().getByRole('textbox', { name: '源存储搜索当前缓存', exact: true }).fill('asset-00119');
  await source().locator('.file-header').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '反选当前筛选结果', exact: true }).click();
  assert.equal(await source().locator('.file-row input:checked').count(), 10);
  assert.match(await source().locator('.selection-count').innerText(), /已选 11.*缓存外 1/);
  await source().locator('.file-header').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '反选当前筛选结果', exact: true }).click();
  assert.match(await source().locator('.selection-count').innerText(), /已选 1.*缓存外 1/);
  record('AUD-06: invert-selection changes only the current cache filter, keeps off-cache selection and does not enumerate remote data.');

  await reset(); await click('新建当前连接源标签'); await loaded(); await click('新建源标签 Backup S3'); await loaded();
  await click('打开目标视图'); await loaded(target());
  const targetId = await target().getAttribute('data-pane-id');
  const tabIds = await page.getByRole('tab').evaluateAll(elements => elements.map(element => element.id));
  await page.getByRole('tab').nth(1).click({ button: 'right' }); await page.getByRole('menuitem', { name: '关闭右侧标签', exact: true }).click();
  assert.deepEqual(await page.getByRole('tab').evaluateAll(elements => elements.map(element => element.id)), tabIds.slice(0, 2));
  await page.getByRole('tab').nth(1).click({ button: 'right' }); await page.getByRole('menuitem', { name: '关闭其他标签', exact: true }).click();
  assert.equal(await page.getByRole('tab').count(), 1); assert.equal(await page.getByRole('tab').getAttribute('id'), tabIds[1]);
  assert.equal(await target().getAttribute('data-pane-id'), targetId);
  await page.getByRole('tab').click({ button: 'right' }); await page.getByRole('menuitem', { name: '关闭全部源标签', exact: true }).click();
  assert.equal(await page.getByRole('tab').count(), 0); assert.equal(await target().getAttribute('data-pane-id'), targetId);
  await button('选择连接 Production S3').click({ button: 'right' }); await page.getByRole('menuitem', { name: '编辑连接配置', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: '连接名称', exact: true }).inputValue(), '生产存储'); await click('完成');
  record('AUD-06: tab menus close by tab identity rather than connection; bulk closes preserve the target; connection context opens the correct editor.');

  await reset(); await source().getByRole('checkbox', { name: '选择 asset-000005.json', exact: true }).check();
  await source().getByRole('button', { name: '源存储按名称排序当前缓存', exact: true }).click();
  assert.equal(await source().locator('.file-row').first().getAttribute('data-entry'), 'archive/');
  await source().getByRole('button', { name: '源存储按大小排序当前缓存', exact: true }).click();
  await source().getByRole('button', { name: '源存储按大小排序当前缓存', exact: true }).click();
  assert.equal(await source().locator('.file-row').nth(3).getAttribute('data-entry'), 'asset-000200.json');
  assert.equal(await source().getByRole('columnheader').filter({ hasText: '大小' }).getAttribute('aria-sort'), 'descending');
  await click('打开目标视图'); await loaded(target());
  assert.equal(await target().getByRole('columnheader').filter({ hasText: '大小' }).getAttribute('aria-sort'), 'none');
  assert.equal(await source().getByRole('table').getAttribute('data-cache-count'), '200');
  await source().getByRole('button', { name: '下一批', exact: true }).click(); await loaded();
  assert.equal(await source().locator('.file-row').nth(3).getAttribute('data-entry'), 'asset-000400.png');
  assert.match(await source().locator('.selection-count').innerText(), /已选 1/);
  await screenshot('C-independent-sort');
  await click('关闭目标视图');
  await source().getByRole('button', { name: '源存储按修改时间排序当前缓存', exact: true }).click();
  assert.equal(await source().getByRole('columnheader').filter({ hasText: '最后修改' }).getAttribute('aria-sort'), 'ascending');
  record('AUD-07: name, size and modified-time sorts affect only the owning cache, preserve selection identity and keep the target order independent.');

  await page.setViewportSize({ width: 1024, height: 768 });
  await click('切换明暗主题'); await click('配置中心'); await click('扩展插件');
  assert.equal(await settings().evaluate(element => element.scrollWidth <= element.clientWidth), true);
  assert.match(await settings().getByRole('textbox', { name: 'rclone 路径', exact: true }).inputValue(), /^$/);
  await screenshot('D-compact-dark-plugins');
  await click('系统设置'); assert.equal(await settings().evaluate(element => element.scrollWidth <= element.clientWidth), true);
  await screenshot('D-compact-dark-system'); await click('完成');
  await source().locator('.file-header').click({ button: 'right' });
  const menuBox = await page.getByRole('menu').boundingBox();
  assert.ok(menuBox.x >= 0 && menuBox.y >= 0 && menuBox.x + menuBox.width <= 1025 && menuBox.y + menuBox.height <= 769);
  await screenshot('D-compact-dark-menu'); await page.keyboard.press('Escape');
  record('Phase D: expanded system/plugin settings and menus remain within the 1024px dark viewport; no browser errors or external calls.');

  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  await writeFile(path.join(artifacts, 'verification.json'), JSON.stringify({ date: new Date().toISOString(), checks, errors, external, browser: browser.version() }, null, 2));
  console.log(JSON.stringify({ status: 'passed', checks: checks.length, artifacts }, null, 2));
} catch (error) {
  await screenshot('failure').catch(() => {});
  throw error;
} finally { await browser.close(); await server.close(); }
