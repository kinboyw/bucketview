import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const specification = await readFile(new URL('../../../docs/specs/storage-workbench/16-s3-configuration-and-credentials.md', import.meta.url), 'utf8');
const catalog = await readFile(new URL('../src/s3-catalog.ts', import.meta.url), 'utf8');
const documented = [...specification.matchAll(/^\| `([a-z][a-z_0-9]*)` \| ([^|]+) \| `([^`]+)` \| ([a-z]+) \| (public|vault|node) \| ([ABRTDM]) \|$/gm)]
  .map(([, name, type, defaultValue, group, storage, route]) => ({ name, type, defaultValue: JSON.parse(defaultValue), group, storage, route }));
const generated = [...catalog.matchAll(/^  \{ name: '([a-z][a-z_0-9]*)', type: '([^']+)', defaultValue: (.+), group: '([a-z]+)', storage: '(public|vault|node)', route: '([ABRTDM])' \},$/gm)]
  .map(([, name, type, defaultValue, group, storage, route]) => ({ name, type, defaultValue: JSON.parse(defaultValue), group, storage, route }));
assert.equal(documented.length, 78);
assert.deepEqual(generated, documented, 'UI field catalog differs from fixed rclone specification');
const providers = catalog.match(/export const s3Providers = (\[[^;]+\]) as const;/);
assert.ok(providers);
assert.equal(JSON.parse(providers[1]).length, 51);
const compile = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText).toString('base64');
const catalogUrl = compile(catalog);
const formSource = await readFile(new URL('../src/s3-form.ts', import.meta.url), 'utf8');
const { validateS3Advanced, s3FieldLabels, s3DefaultText } = await import(compile(formSource.replaceAll("'./s3-catalog'", JSON.stringify(catalogUrl))));
assert.deepEqual(Object.keys(s3FieldLabels).sort(), generated.map(field => field.name).sort(), 'Every S3 field needs a display label');
assert.deepEqual(validateS3Advanced({ list_chunk: '250', list_version: '0', chunk_size: '8Mi', copy_cutoff: '8MiB',
  upload_cutoff: 0, memory_pool_flush_time: '1h30m', disable_checksum: false, use_multipart_etag: 'auto',
  use_multipart_uploads: false }), {});
for (const [name, value] of [['list_chunk', '0'], ['list_chunk', '1001'], ['list_chunk', ' '], ['list_chunk', true],
  ['max_upload_parts', '10001'], ['list_version', '3'], ['upload_concurrency', '0'], ['chunk_size', '-8Mi'],
  ['chunk_size', 'NaN'], ['chunk_size', '1e200'], ['memory_pool_flush_time', '60'], ['use_multipart_etag', 'false'],
  ['disable_checksum', 'false'], ['provider', 'AWS'], ['region', 'auto'], ['session_token', 'never-store'],
  ['sdk_log_mode', 'All'], ['unknown', 'arbitrary'], ['description', 'bad\0value']]) {
  assert.ok(validateS3Advanced({ [name]: value })[name], `${name}: invalid input accepted`);
}
assert.equal(s3DefaultText(generated.find(field => field.name === 'memory_pool_flush_time')), '60s');
assert.match(s3DefaultText(generated.find(field => field.name === 'use_multipart_etag')), /自动/);
console.log('UI S3 catalog: 78 fields match the specification; 51 provider examples are available. This is a Demo catalog, not runtime support.');
console.log('UI S3 form: display labels, units, explicit false/zero/auto, bounds and restricted fields passed.');
