import assert from 'node:assert/strict';

export async function verifyDualStorageRenderer(page, url) {
  const checks = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  const record = (name, details = {}) => checks.push({ name, ...details, pass: true });
  const source = page.locator('[data-side="source"]');
  const target = page.locator('[data-side="target"]');
  const label = (pane, name) => pane.locator('.directory-label').filter({ hasText: new RegExp('^' + name + '$') });
  const expand = (pane, name) => pane.getByRole('button', { name: '展开 ' + name, exact: true }).click();
  const chooseTarget = async (name, root = 'alpha') => {
    await page.locator('.target-heading .ant-select').click();
    await page.locator('.ant-select-item-option-content').getByText(name, { exact: true }).click();
    await label(target, root).waitFor();
  };
  const newSourceTab = async () => {
    await page.locator('.hotbar-item').filter({ hasText: 'fixture-a' }).click({ button: 'right' });
    await page.getByText('在新标签页打开', { exact: true }).click();
  };
  await page.goto(url);
  await page.locator('.hotbar-item').filter({ hasText: 'fixture-a' }).click();
  await label(source, 'alpha').waitFor();
  await chooseTarget('fixture-b');
  assert.equal(await page.locator('.storage-view > .directory-navigation').count(), 2);
  assert.notEqual(await source.getAttribute('data-pane-id'), await target.getAttribute('data-pane-id'));
  assert.equal(await page.locator('.hotbar-sidebar .directory-navigation').count(), 0);
  record('two complete views own separate local navigation trees');

  await expand(source, 'alpha'); await expand(source, 'nested'); await label(source, 'deep').click();
  await source.getByPlaceholder('搜索文件名').fill('sample');
  await expand(target, 'beta'); await label(target, 'child').click();
  await target.getByPlaceholder('搜索文件名').fill('target');
  await target.getByText('target-fixture-b.txt', { exact: true }).click();
  assert.match(await source.locator('.directory-navigation-row.selected').innerText(), /deep/);
  assert.match(await target.locator('.directory-navigation-row.selected').innerText(), /child/);
  record('paths filters and selections remain pane-local');

  const targetPaneId = await target.getAttribute('data-pane-id');
  await newSourceTab();
  await label(source, 'alpha').waitFor();
  assert.equal(await target.getAttribute('data-pane-id'), targetPaneId);
  assert.equal(await target.getByRole('textbox', { name: '目标目录路径' }).inputValue(), 'beta/child/');
  assert.equal(await target.getByPlaceholder('搜索文件名').inputValue(), 'target');
  assert.equal(await target.locator('tr.ant-table-row-selected').count(), 1);
  await page.getByRole('tab').nth(0).click();
  assert.match(await source.locator('.directory-navigation-row.selected').innerText(), /deep/);
  assert.equal(await source.getByPlaceholder('搜索文件名').inputValue(), 'sample');
  record('same-connection source tabs preserve the target identity and complete state');

  const width = (await source.boundingBox()).width;
  await target.getByRole('button', { name: '隐藏目录导航', exact: true }).click();
  assert.equal(await target.locator('.directory-navigation').count(), 0);
  assert.equal(await source.locator('.directory-navigation').count(), 1);
  assert.ok(Math.abs((await source.boundingBox()).width - width) < 1);
  await page.getByRole('tab').nth(1).click();
  assert.equal(await target.locator('.directory-navigation').count(), 0);
  await target.getByRole('button', { name: '显示目录导航', exact: true }).click();
  assert.match(await target.locator('.directory-navigation-row.selected').innerText(), /child/);
  record('target tree visibility survives source switching without resizing the source');

  await target.getByRole('button', { name: '后退', exact: true }).click();
  assert.equal(await target.getByRole('textbox', { name: '目标目录路径' }).inputValue(), '');
  await target.getByRole('button', { name: '前进', exact: true }).click();
  assert.equal(await target.getByRole('textbox', { name: '目标目录路径' }).inputValue(), 'beta/child/');
  await target.getByRole('textbox', { name: '目标目录路径' }).fill('alpha/nested/deep');
  await target.getByRole('textbox', { name: '目标目录路径' }).press('Enter');
  await label(target, 'deep').waitFor();
  assert.match(await target.locator('.directory-navigation-row.selected').innerText(), /deep/);
  record('target history and direct path reveal work independently');

  await expand(target, 'failed');
  await target.getByRole('button', { name: '没有访问权限，点击重试', exact: true }).waitFor();
  await page.evaluate(() => { window.__directoryFixture.fail = false; });
  await target.getByRole('button', { name: '没有访问权限，点击重试', exact: true }).click();
  await label(target, 'recovered').waitFor();
  record('target denied branch retries without resetting source');

  await page.evaluate(() => { window.__directoryFixture.delay = true; });
  await expand(target, 'delayed');
  await page.waitForFunction(() => window.__directoryFixture.pending.length === 1);
  await page.getByRole('tab').nth(0).click();
  await page.evaluate(() => { window.__directoryFixture.pending.splice(0).forEach(resolve => resolve()); });
  await label(target, 'STALE').waitFor();
  record('source tab switch does not cancel an unchanged target request');

  await target.getByRole('button', { name: '刷新目录导航', exact: true }).click();
  await label(target, 'STALE').waitFor();
  await chooseTarget('fixture-a');
  await expand(target, 'delayed');
  await page.waitForFunction(() => window.__directoryFixture.pending.length === 1);
  await chooseTarget('fixture-b');
  await page.evaluate(() => {
    window.__directoryFixture.delay = false;
    window.__directoryFixture.pending.splice(0).forEach(resolve => resolve());
  });
  assert.equal(await label(target, 'STALE').count(), 0);
  assert.equal(await target.getByPlaceholder('搜索文件名').inputValue(), '');
  assert.match(await source.locator('.directory-navigation-row.selected').innerText(), /deep/);
  record('target replacement closes the old session and rejects its late branch response');

  await target.getByRole('textbox', { name: '目标目录路径' }).fill('big');
  await target.getByRole('textbox', { name: '目标目录路径' }).press('Enter');
  await target.getByText('file-000000.txt', { exact: true }).waitFor();
  await target.getByText('file-000000.txt', { exact: true }).click();
  for (let index = 1; index <= 6; index += 1) {
    const before = await page.evaluate(() => window.__dualStorageFixture.requests.length);
    await target.getByRole('button', { name: '加载下一批', exact: true }).click();
    await page.waitForFunction(count => window.__dualStorageFixture.requests.length > count, before);
    await target.getByText(`第 ${Math.max(1, index - 3)}–${index + 1} 批，缓存 ${Math.min(1000, (index + 1) * 200)} 项 / 上限 1000`, { exact: true }).waitFor();
  }
  assert.ok(await target.locator('tbody tr').count() <= 200);
  await target.locator('.ant-table-body').evaluate(element => { element.scrollTop = 900; element.dispatchEvent(new Event('scroll')); });
  const scrollTop = await target.locator('.ant-table-body').evaluate(element => element.scrollTop);
  await page.getByRole('tab').nth(1).click(); await page.getByRole('tab').nth(0).click();
  await target.getByText('第 3–7 批，缓存 1000 项 / 上限 1000', { exact: true }).waitFor();
  assert.equal(await target.locator('.ant-table-body').evaluate(element => element.scrollTop), scrollTop);
  assert.match(await target.locator('.status-selected').innerText(), /1 项不在当前缓存/);
  record('target pagination remains bounded and survives source tabs', { cacheLimit: 1000, domRows: await target.locator('tbody tr').count() });

  await page.evaluate(() => {
    const provides = document.querySelector('#app').__vue_app__._context.provides;
    const pinia = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?._s?.has('setting'));
    pinia._s.get('setting').listLoadMode = 'pagination';
  });
  await target.locator('.ant-pagination-item-3').click();
  await target.getByPlaceholder('搜索文件名').fill('file-000400');
  await target.getByText('file-000400.txt', { exact: true }).waitFor();
  assert.equal(await target.locator('.ant-pagination-item-active').getAttribute('title'), '1');
  assert.equal(await source.getByPlaceholder('搜索文件名').inputValue(), 'sample');
  await target.getByPlaceholder('搜索文件名').fill('');
  await page.evaluate(() => {
    const provides = document.querySelector('#app').__vue_app__._context.provides;
    const pinia = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?._s?.has('setting'));
    pinia._s.get('setting').listLoadMode = 'waterfall';
  });
  record('traditional target paging resets its page after a local filter without changing source search');

  assert.equal(await target.getByRole('columnheader', { name: '操作', exact: true }).count(), 0);
  await source.dispatchEvent('dragenter', { bubbles: true });
  assert.equal(await source.locator('.drag-overlay').count(), 1);
  assert.ok((await source.locator('.drag-overlay').boundingBox()).x + (await source.locator('.drag-overlay').boundingBox()).width <= (await source.boundingBox()).x + (await source.boundingBox()).width + 1);
  await page.evaluate(() => {
    const source = document.querySelector('[data-side="source"]');
    const target = document.querySelector('[data-side="target"]');
    source.dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: target }));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['fixture'], 'must-not-upload.txt'));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
  });
  assert.equal(await page.locator('.drag-overlay').count(), 0);
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.uploadPathReads), 0);
  await target.getByPlaceholder('搜索文件名').focus();
  const sourceReads = await page.evaluate(() => window.__dualStorageFixture.sourceRequests.length);
  const targetReads = await page.evaluate(() => window.__dualStorageFixture.requests.length);
  await target.getByPlaceholder('搜索文件名').press('F5');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.sourceRequests.length), sourceReads);
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.requests.length), targetReads + 1);
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.writes), 0);
  record('target has no mutation actions and handles drop and refresh locally', { writes: 0 });

  await page.evaluate(() => { window.__fileListFixture.delayedCursor = 'page-1'; });
  await target.getByRole('button', { name: '加载下一批', exact: true }).click();
  await page.waitForFunction(() => window.__fileListFixture.pending.length === 1);
  await chooseTarget('fixture-a');
  await page.evaluate(() => {
    window.__fileListFixture.delayedCursor = null;
    window.__fileListFixture.pending.splice(0).forEach(resolve => resolve());
  });
  await target.getByText('target-fixture-a.txt', { exact: true }).waitFor();
  assert.equal(await target.getByText('file-000200.txt', { exact: true }).count(), 0);
  record('late target file page cannot replace a new target connection');

  const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  assert.ok(layout.scrollWidth <= layout.width);
  record('1440px workbench does not overflow the page', layout);
  const lightButtonColor = await target.locator('.target-path .ant-btn:not(:disabled)').first().evaluate(element => getComputedStyle(element).color);
  await page.locator('.sidebar-theme-btn').click();
  await page.waitForTimeout(100);
  const darkButtonColor = await target.locator('.target-path .ant-btn:not(:disabled)').first().evaluate(element => getComputedStyle(element).color);
  assert.notEqual(lightButtonColor, darkButtonColor);
  assert.notEqual(darkButtonColor, 'rgb(0, 0, 0)');
  record('both views remain mounted with readable target controls in dark theme', { views: await page.locator('.storage-view').count(), lightButtonColor, darkButtonColor });
  await page.locator('.sidebar-theme-btn').click();
  await target.getByRole('button', { name: '返回连接根目录', exact: true }).click();
  await label(target, 'alpha').waitFor();
  await page.getByRole('button', { name: '关闭目标视图', exact: true }).click();
  assert.equal(await target.count(), 0);
  assert.match(await source.locator('.directory-navigation-row.selected').innerText(), /deep/);
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.opened.length - window.__dualStorageFixture.closed.length), 0);
  record('closing target releases its read-only client without changing the source');

  await chooseTarget('fixture-c', 'virtual-bucket');
  await label(target, 'virtual-bucket').click();
  await expand(target, 'virtual-bucket');
  await label(target, 'alpha').click();
  assert.equal(await target.getByRole('textbox', { name: '目标目录路径' }).inputValue(), 'alpha/');
  await target.getByRole('button', { name: '返回连接根目录', exact: true }).click();
  await target.getByRole('button', { name: '前进', exact: true }).waitFor();
  assert.equal(await target.locator('.target-bucket').count(), 0);
  record('virtual target browses buckets and returns to connection root');

  await chooseTarget('fixture-b');
  const targetBeforeRevision = await target.getAttribute('data-pane-id');
  await page.evaluate(() => {
    window.__directoryFixture.revision = 'revised';
    const provides = document.querySelector('#app').__vue_app__._context.provides;
    const pinia = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?._s?.has('config'));
    pinia._s.get('config').connections.find(connection => connection.id === 'fixture-b').endpoint = 'revised.fixture.invalid';
  });
  await label(target, 'revised').waitFor();
  assert.equal(await target.getAttribute('data-pane-id'), targetBeforeRevision);
  assert.match(await source.locator('.directory-navigation-row.selected').innerText(), /deep/);
  assert.equal(await label(source, 'revised').count(), 0);
  record('target connection revision reloads only target browse state');

  await expand(target, 'beta'); await label(target, 'child').click();
  await target.getByPlaceholder('搜索文件名').fill('target');
  while (await page.getByRole('tab').count()) await page.locator('.tab-close-icon').first().click();
  assert.equal(await source.count(), 0);
  assert.equal(await target.getAttribute('data-pane-id'), targetBeforeRevision);
  assert.equal(await target.getByRole('textbox', { name: '目标目录路径' }).inputValue(), 'beta/child/');
  await page.locator('.hotbar-item').filter({ hasText: 'fixture-a' }).click();
  await label(source, 'alpha').waitFor();
  assert.equal(await target.getAttribute('data-pane-id'), targetBeforeRevision);
  assert.equal(await target.getByPlaceholder('搜索文件名').inputValue(), 'target');
  record('closing and reopening the last source does not unmount the target');

  await page.evaluate(() => {
    const provides = document.querySelector('#app').__vue_app__._context.provides;
    const pinia = Reflect.ownKeys(provides).map(key => provides[key]).find(value => value?._s?.has('config'));
    pinia._s.get('config').connections.find(connection => connection.id === 'fixture-b').enabled = false;
  });
  await target.waitFor({ state: 'detached' });
  assert.equal(await source.count(), 1);
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.opened.length - window.__dualStorageFixture.closed.length), 0);
  record('disabling target connection closes its session without closing source');

  await chooseTarget('fixture-a');
  await expand(source, 'alpha'); await label(source, 'nested').click();
  await expand(target, 'beta'); await label(target, 'child').click();
  assert.notEqual(await source.getAttribute('data-pane-id'), await target.getAttribute('data-pane-id'));
  const requestCount = await page.evaluate(() => window.__dualStorageFixture.requests.length);
  assert.ok(await page.evaluate(() => window.__dualStorageFixture.requests.every(request => request.pageSize === 200 && request.target.connectionId)));
  assert.equal(await page.evaluate(() => window.__dualStorageFixture.writes), 0);
  record('same-connection source and target remain separate with explicit browse scope', { requestCount, writes: 0 });
  assert.deepEqual(pageErrors, []); assert.deepEqual(consoleErrors, []);
  return { checks, pageErrors, consoleErrors };
}
