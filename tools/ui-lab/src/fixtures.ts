import { FILE_LIST_PAGE_SIZE } from '../../../src/common/file-list-window';
import type { DirectoryLocation } from '../../../src/common/directory-navigation';
import { createS3StorageConnection } from '../../../src/common/storage-connection';
import { reactive } from 'vue';

export interface LabEntry {
  bucket?: string;
  objectName: string;
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: string;
}

export const connections = reactive([
  { id: 'production', label: 'Production S3', displayName: '生产存储', bucket: 'assets-production', badge: '生', group: '生产环境' },
  { id: 'backup', label: 'Backup S3', displayName: '备份存储', bucket: 'assets-backup', badge: '备', group: '生产环境' },
  { id: 'sandbox', label: 'Sandbox', displayName: '测试 MinIO', bucket: 'assets-sandbox', badge: '测', group: '开发环境' },
].map(item => ({ ...item, profile: createS3StorageConnection({
  schemaVersion: 1, provider: 's3', id: item.id, displayName: item.displayName, group: item.group,
  enabled: true, configLocked: false, revision: 'fixture-connection-1', source: { kind: 'managed' },
  publicConfig: { endpoint: 'https://s3.example.invalid', region: '', useSSL: true, pathStyle: true },
  credentialRef: { id: 'fixture-reference-' + item.id, revision: 'fixture-credential-1', lifetime: 'session' },
  scopePolicy: { kind: 'bucket', bucket: item.bucket }, scopeRevision: 'fixture-scope-1',
  defaultLocation: { connectionId: item.id, container: item.bucket, rawPath: '', scopeRevision: 'fixture-scope-1' },
}) })));

export const fixtureTotal = 100_000;
const folderNames = ['projects', 'archive', 'logs'];

export function fixtureBuckets() {
  return [...new Set(['assets-production', 'assets-backup', 'assets-sandbox', ...connections.flatMap(item => [item.bucket, item.profile.defaultLocation?.container || '']).filter(Boolean)])];
}

export function fixtureDirectories(location: DirectoryLocation, reveal?: DirectoryLocation) {
  if (!location.bucket) return fixtureBuckets().map(bucket => ({ label: bucket, location: { bucket, prefix: '' } }));
  const depth = [...location.prefix].filter(character => character === '/').length;
  const entries = depth < 4 ? folderNames.map(label => ({ label, location: { bucket: location.bucket, prefix: location.prefix + label + '/' } })) : [];
  if (reveal?.bucket === location.bucket && reveal.prefix.startsWith(location.prefix) && reveal.prefix !== location.prefix) {
    const end = reveal.prefix.indexOf('/', location.prefix.length);
    if (end >= 0) {
      const prefix = reveal.prefix.slice(0, end + 1);
      if (!entries.some(entry => entry.location.prefix === prefix)) entries.push({ label: reveal.prefix.slice(location.prefix.length, end) || '（空段）', location: { bucket: location.bucket, prefix } });
    }
  }
  return entries;
}

export async function readFixturePage(location: DirectoryLocation, cursor: string | null,
  options: { signal: AbortSignal; delay: number; fail: boolean }) {
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException('Request cancelled', 'AbortError')); };
    const timer = setTimeout(() => { options.signal.removeEventListener('abort', abort); resolve(); }, options.delay);
    if (options.signal.aborted) abort();
    else options.signal.addEventListener('abort', abort, { once: true });
  });
  if (options.fail) throw new Error('FIXTURE_READ_FAILED');
  if (!location.bucket) return { entries: fixtureDirectories(location).map(entry => ({ bucket: entry.location.bucket, objectName: entry.location.bucket, name: entry.label, type: 'directory' as const, size: 0, modified: '' })), nextCursor: null };
  const start = cursor ? Number(cursor) : 0;
  const directories = fixtureDirectories(location);
  const entries: LabEntry[] = Array.from({ length: Math.min(FILE_LIST_PAGE_SIZE, fixtureTotal - start) }, (unused, offset) => {
    const index = start + offset;
    const directory = directories[index];
    const name = directory ? directory.label : `asset-${String(index + 1).padStart(6, '0')}.${index % 3 === 0 ? 'png' : 'json'}`;
    return { name, objectName: location.prefix + name + (directory ? '/' : ''), type: directory ? 'directory' : 'file',
      size: directory ? 0 : 1024 + index * 173, modified: '2026-11-11 09:30' };
  });
  const end = start + entries.length;
  return { entries, nextCursor: end < fixtureTotal ? String(end) : null };
}
