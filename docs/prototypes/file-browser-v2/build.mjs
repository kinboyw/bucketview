import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, extname, sep } from 'node:path';
import { render, screens } from './prototype.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const css = await readFile(resolve(root, 'prototype.css'), 'utf8') + '\n' + await readFile(resolve(root, 'task.css'), 'utf8');
const bundledScript = await readFile(resolve(root, 'task-ui.mjs'), 'utf8') + '\n' + (await readFile(resolve(root, 'prototype.mjs'), 'utf8')).replace("import { createTaskUI } from './task-ui.mjs';", '');
const script = bundledScript.replace(/<\/script/gi, '<\\/script');
const offlineDocument = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>BucketView · 双存储独立导航 v0.4 · 离线交互原型</title><style>' + css + '</style></head><body><div id="app"></div><script type="module">' + script + '</script></body></html>';
await writeFile(resolve(root, 'preview.html'), offlineDocument, 'utf8');
const staticControls = markup => markup.replace(/<input\b[^>]*>/g, input => {
  if (input.includes('type="checkbox"')) return '<span class="check ' + (/\schecked(?:[\s>])/.test(input) ? 'on' : '') + '">' + (/\schecked(?:[\s>])/.test(input) ? '✓' : '') + '</span>';
  const value = input.includes('type="password"') ? '••••••••' : input.match(/value="([^"]*)"/)?.[1] || input.match(/placeholder="([^"]*)"/)?.[1] || '';
  return '<span class="static-input">' + value + '</span>';
}).replace(/<select[^>]*>([\s\S]*?)<\/select>/g, (match, options) => '<span class="static-input static-select"><span>' + (options.match(/<option\b[^>]*\bselected\b[^>]*>(.*?)<\/option>/)?.[1] || options.match(/<option[^>]*>(.*?)<\/option>/)?.[1] || '') + '</span><span aria-hidden="true">⌄</span></span>');
await mkdir(resolve(root, 'screens'), { recursive: true });
for (const screen of screens) {
  const document = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=1440"><title>BV-' + String(screens.indexOf(screen) + 1).padStart(2, '0') + ' · ' + screen.title + '</title><style>' + css + '\nbody{background:#fff}.app{margin:0;width:1440px;height:960px}.app-layout{height:920px}.breadcrumb-path{flex:1;overflow:visible}.static-select{display:flex;align-items:center;justify-content:space-between;gap:8px}.file-workspace{flex:0 0 1268px;width:1268px}.file-workspace>.data-view{flex:1 1 auto;width:1266px}.directory-content{flex:1 1 auto}.task-workspace{flex:0 0 1268px;width:1268px}.app-brand{width:110px;flex-shrink:0}.prototype-label{width:110px;flex-shrink:0}</style></head><body>' + staticControls(render(screen.key)) + '</body></html>';
  await writeFile(resolve(root, 'screens', String(screens.indexOf(screen) + 1).padStart(2, '0') + '-' + screen.key + '.html'), document, 'utf8');
}
console.log('Built ' + screens.length + ' self-contained artboards. All data is fictional.');
console.log('Offline interactive prototype: ' + resolve(root, 'preview.html'));
if (process.argv.includes('--serve')) {
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
  createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      const filename = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!filename.startsWith(root + sep)) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      const content = await readFile(filename);
      response.writeHead(200, { 'Content-Type': mime[extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(content);
    } catch {
      response.writeHead(404).end('Not found');
    }
  }).listen(4320, '127.0.0.1', () => console.log('Prototype: http://127.0.0.1:4320/'));
}
