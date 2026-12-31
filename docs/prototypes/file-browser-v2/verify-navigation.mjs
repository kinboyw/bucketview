import assert from 'node:assert/strict';
import { render, screens } from './prototype.mjs';

const countNavigation = markup => [...markup.matchAll(/<aside class="directory-navigation"/g)].length;
let checks = 0;
for (const key of ['browse', 'navigation']) {
  const markup = render(key);
  assert.equal(countNavigation(markup), 1, key + ': one directory navigation');
  assert.ok(!markup.includes('class="pane storage-view'), key + ': retain single-storage layout');
  checks += 2;
}
for (const key of ['compare', 'compare-navigation', 'preflight']) {
  const markup = render(key);
  const sourceStart = markup.indexOf('data-side="source" aria-label="源存储视图"');
  const targetStart = markup.indexOf('data-side="target" aria-label="目标存储视图"');
  assert.equal(countNavigation(markup), 2, key + ': two directory navigations');
  assert.ok(sourceStart > 0 && targetStart > sourceStart, key + ': separate storage views');
  assert.ok(markup.slice(sourceStart, targetStart).includes('data-side="source" aria-label="源目录导航"'), key + ': source owns its tree');
  assert.ok(markup.slice(targetStart).includes('data-side="target" aria-label="目标目录导航"'), key + ': target owns its tree');
  assert.ok(markup.includes('aria-label="搜索源文件名"') && markup.includes('aria-label="搜索目标文件名"'), key + ': independent search controls');
  checks += 5;
}
const hiddenTarget = render('compare-target-hidden');
assert.equal(countNavigation(hiddenTarget), 1);
assert.ok(hiddenTarget.includes('data-side="source" aria-label="源目录导航"'));
assert.ok(hiddenTarget.includes('aria-label="展开目标目录导航"'));
checks += 3;
for (const screen of screens) {
  const markup = render(screen.key);
  assert.ok(!markup.includes('directory-pane') && !markup.includes('directory-scope'), screen.key + ': no shared navigation tabs');
  checks += 1;
}
assert.equal(screens.length, 15);
console.log('Navigation render checks: ' + checks + ' passed across ' + screens.length + ' scenes.');
console.log('Render structure only; browser interaction and native design evidence are recorded in review-report.json.');
