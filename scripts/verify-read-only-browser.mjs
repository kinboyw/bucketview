import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../electron/preload/storage/read-only-browser.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { ReadOnlyBrowserSessions } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
let sequence = 0;
const clients = [];
const sessions = new ReadOnlyBrowserSessions(() => {
  const client = { closed: false, connection: null, pending: null,
    s3Client: { destroy() { client.closed = true; } },
    changeConfig(connection) { client.connection = connection; },
    async listObjects(prefix, cursor, options) {
      if (client.pending) await client.pending;
      return { success: true, objectInfos: [], owner: client.connection.id, prefix, cursor, target: options.target };
    },
  };
  clients.push(client);
  return client;
}, () => `browser-${++sequence}`);
let checks = 0;
const run = async (name, check) => { await check(); checks += 1; console.log('PASS ' + name); };
const connection = { id: 'A', bucket: 'bucket-a', pathPrefix: 'scope' };
const options = { target: { connectionId: 'A', bucket: 'bucket-a', pathPrefix: 'scope' }, pageSize: 200 };
const first = sessions.open(connection);
const second = sessions.open({ id: 'B' });
await run('each read-only session owns a separate client', () => {
  assert.notEqual(first, second); assert.notEqual(clients[0], clients[1]);
});
await run('opening captures connection without changing the input', () => {
  connection.id = 'CHANGED'; assert.equal(clients[0].connection.id, 'A');
});
await run('parallel sessions do not use a global active connection', async () => {
  const results = await Promise.all([sessions.list(first, 'one/', null, options), sessions.list(second, 'two/', null, { target: { connectionId: 'B' } })]);
  assert.deepEqual(results.map(result => result.owner), ['A', 'B']);
});
await run('list retains prefix cursor and explicit scope', async () => {
  const result = await sessions.list(first, 'raw path/', 'cursor-1', options);
  assert.equal(result.prefix, 'raw path/'); assert.equal(result.cursor, 'cursor-1'); assert.deepEqual(result.target, options.target);
});
await run('session budget rejects an additional client', () => {
  assert.throws(() => sessions.open({ id: 'C' }), /BROWSE_SESSION_LIMIT/); assert.equal(clients.length, 2);
});
await run('list requires an explicit target', async () => {
  await assert.rejects(sessions.list(first, '', null, {}), /BROWSE_SESSION_CLOSED/);
});
await run('closed sessions destroy their client and reject future reads', async () => {
  sessions.close(second); assert.equal(clients[1].closed, true);
  await assert.rejects(sessions.list(second, '', null, options), /BROWSE_SESSION_CLOSED/);
});
await run('close is idempotent and releases the budget', () => {
  sessions.close(second); const third = sessions.open({ id: 'C' }); sessions.close(third);
});
await run('a late response cannot escape a closed session', async () => {
  let resolve;
  clients[0].pending = new Promise(done => { resolve = done; });
  const pending = sessions.list(first, 'delayed/', null, options);
  sessions.close(first); resolve(); await assert.rejects(pending, /BROWSE_SESSION_CLOSED/);
});
await run('configuration failure releases a partially created client', () => {
  let destroyed = false;
  const broken = new ReadOnlyBrowserSessions(() => ({ changeConfig() { throw new Error('bad config'); }, s3Client: { destroy() { destroyed = true; } } }), () => 'broken');
  assert.throws(() => broken.open({ id: 'broken' }), /bad config/); assert.equal(destroyed, true);
});
await run('read-only service exposes no transfer or mutation entry', () => {
  assert.deepEqual(Object.getOwnPropertyNames(ReadOnlyBrowserSessions.prototype).sort(), ['close', 'constructor', 'list', 'open']);
});
console.log(`Read-only browser: ${checks} checks passed.`);
