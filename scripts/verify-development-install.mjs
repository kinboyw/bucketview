import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const workspace = parse(readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8'));
const requiredBuilds = ['@vue-office/docx', '@vue-office/excel', '@vue-office/pptx', 'electron', 'better-sqlite3', 'koffi', 'esbuild', 'vue-demi'];
for (const name of requiredBuilds) {
  assert.ok(workspace.onlyBuiltDependencies?.includes(name), `${name} must be in the pnpm 10 build allowlist`);
}
console.log('PASS pnpm 10 build allowlist includes required dependencies');

for (const name of ['@vue-office/docx', '@vue-office/excel', '@vue-office/pptx']) {
  assert.ok(existsSync(require.resolve(name)), `${name} entry is missing; run pnpm rebuild`);
}
console.log('PASS Office preview entry files exist');

const pdfRequire = createRequire(require.resolve('vue3-pdfjs'));
assert.ok(existsSync(pdfRequire.resolve('pdfjs-dist')));
console.log('PASS PDF dependency resolves from its owning package');

const electron = require('electron');
assert.ok(existsSync(electron), 'Electron binary is missing; run pnpm rebuild electron');
const result = spawnSync(electron, ['-e', `
  const Database = require('better-sqlite3');
  const database = new Database(':memory:');
  if (database.prepare('SELECT 1 AS ok').get().ok !== 1) throw new Error('SQLite smoke check failed');
  database.close();
  require('koffi');
  console.log(JSON.stringify({ electron: process.versions.electron, abi: process.versions.modules, sqlite: 'ready', koffi: 'ready' }));
`], { cwd: root, encoding: 'utf8', timeout: 30000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
if (result.error) throw result.error;
assert.equal(result.status, 0, `Electron native dependencies failed. Run pnpm run rebuild:sqlite.\n${result.stderr}\n${result.stdout}`);
const details = JSON.parse(result.stdout.trim());
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.equal(details.electron, packageJson.devDependencies.electron);
console.log('PASS Electron binary, SQLite ABI and koffi: ' + JSON.stringify(details));
console.log('Development install: 4 checks passed. No application profile, storage network or transfer was opened.');
