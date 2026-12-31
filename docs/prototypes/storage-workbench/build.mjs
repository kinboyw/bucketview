import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, extname, sep } from 'node:path';
import { render, screens } from './prototype.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const css = await readFile(resolve(root, 'prototype.css'), 'utf8');
const staticControls = markup => markup.replace(/<input\b[^>]*>/g, input => {
  if (input.includes('type="checkbox"')) return '<span class="check ' + (/\schecked(?:[\s>])/.test(input) ? 'on' : '') + '">' + (/\schecked(?:[\s>])/.test(input) ? '✓' : '') + '</span>';
  const value = input.match(/value="([^"]*)"/)?.[1] || input.match(/placeholder="([^"]*)"/)?.[1] || '';
  return '<span class="static-input">' + value + '</span>';
}).replace(/<select[^>]*>([\s\S]*?)<\/select>/g, (match, options) => '<span class="static-input">' + (options.match(/<option[^>]*>(.*?)<\/option>/)?.[1] || '') + '</span>');
await mkdir(resolve(root, 'screens'), { recursive: true });
for (const screen of screens) {
  const document = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=1440"><title>UI-' + screen.id + ' · ' + screen.title + '</title><style>' + css + '\nbody{background:#fff}.app{margin:0}</style></head><body>' + staticControls(render(screen.key)) + '</body></html>';
  await writeFile(resolve(root, 'screens', screen.id + '-' + screen.key + '.html'), document, 'utf8');
}
console.log('Built ' + screens.length + ' self-contained artboards. All data is fictional.');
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
  }).listen(4317, '127.0.0.1', () => console.log('Prototype: http://127.0.0.1:4317/'));
}
