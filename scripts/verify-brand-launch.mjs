import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pubDir = path.join(root, 'public');

function readPngSize(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${filePath} must be a PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function readIcoSizes(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.readUInt16LE(0), 0, 'ICO reserved must be 0');
  assert.equal(buf.readUInt16LE(2), 1, 'ICO type must be 1');
  const count = buf.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    const offset = 6 + i * 16;
    const w = buf[offset] || 256;
    const h = buf[offset + 1] || 256;
    assert.equal(w, h, `ICO frame ${i} must be square`);
    sizes.push(w);
  }
  return sizes.sort((a, b) => a - b);
}

// AT-167: pure vector SVGs, derived assets, and legacy duplicate cleanup
const faviconSvgPath = path.join(pubDir, 'favicon.svg');
const logoMarkSvgPath = path.join(pubDir, 'logo-mark.svg');
const faviconSvg = fs.readFileSync(faviconSvgPath, 'utf8');
const logoMarkSvg = fs.readFileSync(logoMarkSvgPath, 'utf8');

assert.equal(fs.statSync(faviconSvgPath).size < 4096, true, 'favicon.svg must be < 4 KiB');
assert.equal(fs.statSync(logoMarkSvgPath).size < 2048, true, 'logo-mark.svg must be < 2 KiB');
for (const [name, svg] of [['favicon.svg', faviconSvg], ['logo-mark.svg', logoMarkSvg]]) {
  assert.equal(svg.includes('<image'), false, `${name} must not embed <image>`);
  assert.equal(svg.includes('data:image/'), false, `${name} must not embed base64 raster data`);
}
assert.equal(faviconSvg.includes('viewBox="0 0 1024 1024"'), true, 'favicon.svg must use 1024x1024 viewBox');
assert.equal(logoMarkSvg.includes('viewBox="0 0 24 24"'), true, 'logo-mark.svg must use 24x24 viewBox');

assert.deepEqual(readPngSize(path.join(pubDir, 'favicon.png')), { width: 1024, height: 1024 });
assert.deepEqual(readPngSize(path.join(pubDir, 'tray-icon.png')), { width: 64, height: 64 });
assert.deepEqual(readIcoSizes(path.join(pubDir, 'favicon.ico')), [16, 24, 32, 48, 64, 128, 256]);

const icnsBuf = fs.readFileSync(path.join(pubDir, 'favicon.icns'));
assert.equal(icnsBuf.subarray(0, 4).toString('ascii'), 'icns', 'favicon.icns must have valid icns magic header');
assert.equal(icnsBuf.length > 50_000, true, 'favicon.icns must contain multi-resolution icon frames');

for (const obsolete of ['favicon_b.icns', 'favicon_b.ico', 'favicon_b.png', 'favicon_w.icns', 'favicon_w.ico', 'favicon_w.png']) {
  assert.equal(fs.existsSync(path.join(pubDir, obsolete)), false, `${obsolete} must be removed`);
}
console.log('PASS AT-167: Pure vector SVG assets, derived PNG/ICO/ICNS frames, and obsolete icon cleanup verified.');

// AT-168: zero-splash launch hygiene & theme background sync
assert.equal(fs.existsSync(path.join(root, 'electron/main/loading.ts')), false, 'electron/main/loading.ts must be deleted');
const mainIndex = fs.readFileSync(path.join(root, 'electron/main/index.ts'), 'utf8');
assert.equal(mainIndex.includes('loadingWin'), false, 'electron/main/index.ts must not construct loadingWin');
assert.equal(mainIndex.includes('splash-ready'), false, 'electron/main/index.ts must not log splash-ready');
assert.equal(mainIndex.includes("ipcMain.on('set-theme-mode'"), true, 'electron/main/index.ts must listen for set-theme-mode');
assert.equal(mainIndex.includes('tray-icon.png'), true, 'Tray must use crisp tray-icon.png');
assert.equal(mainIndex.includes('#f1f3f6') && mainIndex.includes('#181d25'), true, 'Main window background colors must match tokens.css');
assert.equal(/if\s*\(!Platform\.macos\(\)\)\s*\{\s*win\.setTitleBarOverlay/.test(mainIndex), true, 'darwin must skip win.setTitleBarOverlay');

const appVue = fs.readFileSync(path.join(root, 'src/App.vue'), 'utf8');
assert.equal(appVue.includes('src="/logo-mark.svg"'), true, 'App.vue titlebar must use logo-mark.svg');
assert.equal(appVue.includes('src="/favicon.svg"'), true, 'App.vue About dialog must use favicon.svg');
assert.equal(appVue.includes('--bv-bg'), false, 'App.vue must not use stale --bv-bg variable');
assert.equal(appVue.includes('--bv-text-secondary'), false, 'App.vue must not use undefined --bv-text-secondary variable');
assert.equal(appVue.includes('--bv-text-muted'), false, 'App.vue must not use undefined --bv-text-muted variable');
assert.equal(appVue.includes('#141414'), false, 'App.vue must not use stale #141414 background');
assert.equal(appVue.includes('prefers-reduced-motion'), true, 'App.vue fade-in must honor prefers-reduced-motion');

const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.equal(indexHtml.includes('#f1f3f6') && indexHtml.includes('#181d25'), true, 'index.html must pre-paint theme background');

console.log('PASS AT-168: Zero-splash launch, theme-synced backgroundColor, darwin guard & token hygiene verified.');
console.log('Brand & launch verification: 2 checks passed.');
