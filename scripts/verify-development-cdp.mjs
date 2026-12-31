import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, access, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const source = await readFile(new URL('../electron/main/development-cdp.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { resolveCdpEnabled, configureCdp, clearCdpDiscovery, parseCdpDiscovery, waitForCdpDiscovery } =
  await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
let checks = 0;
const run = async (name, check) => { await check(); checks += 1; console.log('PASS ' + name); };
await run('development enables CDP and packaged applications disable it by default', () => {
  assert.equal(resolveCdpEnabled(false), true);
  assert.equal(resolveCdpEnabled(true), false);
});
await run('explicit opt-in and opt-out override the default', () => {
  for (const packaged of [true, false]) {
    assert.equal(resolveCdpEnabled(packaged, '1'), true);
    assert.equal(resolveCdpEnabled(packaged, '0'), false);
  }
});
await run('invalid values fail closed', () => {
  for (const value of ['', 'true', 'yes', '2']) assert.throws(() => resolveCdpEnabled(false, value));
});
const switches = new Map();
const fakeApp = { isPackaged: false, commandLine: {
  removeSwitch: name => switches.delete(name), appendSwitch: (name, value) => switches.set(name, value),
} };
const unsafeSwitches = () => {
  switches.set('remote-debugging-port', '9222');
  switches.set('remote-debugging-address', '0.0.0.0');
  switches.set('remote-debugging-pipe', '');
  switches.set('remote-allow-origins', '*');
};
await run('enabled CDP uses loopback and an ephemeral port without wildcard origins', () => {
  unsafeSwitches();
  assert.equal(configureCdp(fakeApp), true);
  assert.deepEqual([...switches], [['remote-debugging-address', '127.0.0.1'], ['remote-debugging-port', '0']]);
});
await run('disabled or invalid configuration removes inherited debug switches', () => {
  unsafeSwitches(); assert.equal(configureCdp(fakeApp, '0'), false); assert.equal(switches.size, 0);
  unsafeSwitches(); assert.throws(() => configureCdp(fakeApp, 'invalid')); assert.equal(switches.size, 0);
  unsafeSwitches(); fakeApp.isPackaged = true; assert.equal(configureCdp(fakeApp), false); assert.equal(switches.size, 0);
});
await run('discovery produces only loopback endpoints', () => {
  assert.deepEqual(parseCdpDiscovery('12345\r\n/devtools/browser/test-123\r\n'), {
    httpUrl: 'http://127.0.0.1:12345', webSocketUrl: 'ws://127.0.0.1:12345/devtools/browser/test-123',
  });
});
await run('discovery rejects invalid ports and paths', () => {
  for (const content of ['0\n/devtools/browser/test', '65536\n/devtools/browser/test', '1e3\n/devtools/browser/test',
    '123\n//external.test', '123\n/devtools/browser/test?token=secret', '123']) {
    assert.throws(() => parseCdpDiscovery(content));
  }
});
const directory = await mkdtemp(join(tmpdir(), 'bucketview-cdp-contract-'));
const execute = promisify(execFile);
const status = () => execute(process.execPath, [fileURLToPath(new URL('./cdp-status.mjs', import.meta.url)), '--profile', directory], { timeout: 8000 });
try {
  await run('startup removes stale discovery without changing other files', async () => {
    await writeFile(join(directory, 'keep.txt'), 'keep');
    await writeFile(join(directory, 'DevToolsActivePort'), 'old');
    clearCdpDiscovery(directory); clearCdpDiscovery(directory);
    await assert.rejects(access(join(directory, 'DevToolsActivePort')));
    assert.equal(await readFile(join(directory, 'keep.txt'), 'utf8'), 'keep');
  });
  await run('discovery waits for Chromium to create its endpoint file', async () => {
    const waiting = waitForCdpDiscovery(directory);
    await writeFile(join(directory, 'DevToolsActivePort'), '12345\n/devtools/browser/test-123');
    assert.equal((await waiting).httpUrl, 'http://127.0.0.1:12345');
  });
  await run('status rejects malformed discovery', async () => {
    await writeFile(join(directory, 'DevToolsActivePort'), 'invalid');
    await assert.rejects(status(), error => error.code === 1 && error.stderr.includes('Invalid CDP discovery'));
  });
  await run('status rejects missing discovery', async () => {
    clearCdpDiscovery(directory);
    await assert.rejects(status(), error => error.code === 1 && error.stderr.includes('CDP unavailable'));
  });
  let redirect = false;
  let httpUrl;
  const browserPath = '/devtools/browser/status-test';
  const server = createServer((request, response) => {
    if (redirect) {
      response.writeHead(302, { Location: 'http://example.invalid/' }); response.end(); return;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url === '/json/version'
      ? { Browser: 'Chrome/test', webSocketDebuggerUrl: httpUrl.replace('http:', 'ws:') + browserPath }
      : [
        { id: 'main', type: 'page', title: 'BucketView', url: 'http://localhost:5173/' },
        { id: 'preview', type: 'page', title: 'Preview', url: 'file:///preview.html' },
        { id: 'tools', type: 'page', url: 'devtools://devtools/' },
        { id: 'splash', type: 'page', url: 'data:text/html,splash' },
      ]));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  httpUrl = `http://127.0.0.1:${port}`;
  try {
    await run('status verifies live identity and excludes developer tools and splash pages', async () => {
      await writeFile(join(directory, 'DevToolsActivePort'), `${port}\n${browserPath}`);
      const result = JSON.parse((await status()).stdout);
      assert.equal(result.httpUrl, httpUrl);
      assert.deepEqual(result.targets.map(target => target.id), ['main', 'preview']);
    });
    await run('status rejects another browser using the old port', async () => {
      await writeFile(join(directory, 'DevToolsActivePort'), `${port}\n/devtools/browser/old-instance`);
      await assert.rejects(status(), error => error.code === 1 && error.stderr.includes('Stale CDP discovery'));
    });
    await run('status does not follow HTTP redirects', async () => {
      redirect = true;
      await assert.rejects(status(), error => error.code === 1 && error.stderr.includes('CDP unavailable'));
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  await run('status rejects a stopped endpoint instead of trusting its retained file', async () => {
    await writeFile(join(directory, 'DevToolsActivePort'), `${port}\n${browserPath}`);
    await assert.rejects(status(), error => error.code === 1 && error.stderr.includes('CDP unavailable'));
  });
} finally {
  assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
  assert.ok(directory.startsWith(join(tmpdir(), 'bucketview-cdp-contract-')));
  await rm(directory, { recursive: true, force: true });
}
console.log(`Development CDP: ${checks} checks passed.`);
