export function installDirectoryNavigationFixture() {
  const connection = { id: 'fixture-a', name: 'Fixture A', endpoint: 'fixture.invalid', accessKeyId: 'fictional', accessKeySecret: 'fictional', region: 'fixture', bucket: 'bucket', enabled: true };
  if (!localStorage.getItem('config')) localStorage.setItem('config', JSON.stringify({ connections: [connection], mountTargets: [], _migrated: true }));
  const state = window.__directoryFixture = { requests: [], pending: [], delay: false, fail: true, revision: 'initial' };
  const noop = () => {};
  window.native = new Proxy({
    appVersion: () => 'fixture', fuseBin: () => '', osType: () => 'Windows_NT',
    encryptSecret: value => value, decryptSecret: value => value,
    pathBasename: value => value.split('/').at(-1),
    ipc: noop, ipcSend: noop,
  }, { get: (target, key) => key in target ? target[key] : noop });
  window.fuse = new Proxy({ getMountStatus: async () => ({ mounted: false, status: 'unmounted' }) }, {
    get: (target, key) => key in target ? target[key] : async () => ({ success: false }),
  });
  const directory = prefix => ({ name: prefix.split('/').filter(Boolean).at(-1), objectName: prefix, type: 'directory', size: 0, lastModified: new Date('2026-11-10T00:00:00Z') });
  const file = prefix => ({ name: 'sample.txt', objectName: prefix + 'sample.txt', type: 'file', size: 42, lastModified: new Date('2026-11-10T00:00:00Z') });
  window.storage = new Proxy({
    changeConfig: noop, setTarget: noop, on: noop, emit: noop,
    onTraffic: () => noop, getTrafficStats: () => ({ upload: 0, download: 0 }),
    isTransferReady: () => true, waitTransferReady: async () => {},
    countTransferRecords: () => 0, listTransferRecords: () => [],
    listQueue: () => [], listFailedQueue: () => [], listSuccededQueue: () => [],
    recoverInterrupted: () => [], listBuckets: async () => ['bucket'],
    listObjects: async (_key, rawPrefix, cursor, options) => {
      const prefix = rawPrefix === '/' ? '' : rawPrefix && !rawPrefix.endsWith('/') ? rawPrefix + '/' : rawPrefix || '';
      state.requests.push({ prefix, cursor, target: options?.target, pageSize: options?.pageSize });
      if (prefix === 'delayed/' && state.delay) return new Promise(resolve => state.pending.push(() => resolve({ success: true, objectInfos: [directory('delayed/STALE/')] })));
      if (prefix === 'failed/' && state.fail) return { success: false, desc: 'AccessDenied: fixture 403', objectInfos: [] };
      if (prefix === 'paged/' && !cursor) return { success: true, objectInfos: [], nextContinuationToken: 'next' };
      const branches = {
        '': ['alpha/', 'beta/', 'paged/', 'failed/', 'delayed/'],
        'alpha/': ['alpha/nested/'], 'alpha/nested/': ['alpha/nested/deep/'],
        'beta/': ['beta/child/'], 'paged/': ['paged/last/'], 'failed/': ['failed/recovered/'],
      };
      const objectInfos = (branches[prefix] || []).map(directory);
      if (prefix === '') objectInfos.push(directory(state.revision + '/'));
      objectInfos.push(file(prefix));
      return { success: true, objectInfos, nextContinuationToken: null };
    },
  }, { get: (target, key) => key in target ? target[key] : noop });
}
