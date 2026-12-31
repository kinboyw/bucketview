export function installFileListWindowFixture() {
  const originalList = window.storage.listObjects;
  const state = window.__fileListFixture = { requests: [], pending: [], failedCursor: null, delayedCursor: null, invalidCursor: null, mode: 'normal', lastIndex: 499, writes: 0 };
  window.storage.getObject = () => { state.writes += 1 };
  window.storage.deleteObject = async () => { state.writes += 1; return { success: true } };
  window.storage.listObjects = async (key, rawPrefix, cursor, options) => {
    const raw = String(rawPrefix || '');
    const prefix = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    if (prefix !== 'big') {
      const result = await originalList(key, rawPrefix, cursor, options);
      if (!prefix && result.success) result.objectInfos.unshift({ name: 'big', objectName: 'big/', type: 'directory' });
      return result;
    }
    state.requests.push({ rawPrefix, cursor, pageSize: options?.pageSize, target: options?.target });
    if (cursor === state.failedCursor) return { success: false, desc: 'AccessDenied: fixture 403', objectInfos: [] };
    const index = cursor ? Number(String(cursor).replace('page-', '')) : 0;
    const entries = Array.from({ length: 200 }, (_, offset) => {
      const name = 'file-' + String(index * 200 + offset).padStart(6, '0') + '.txt';
      return { name, objectName: 'big/' + name, type: 'normal', size: 42, lastModified: new Date('2026-11-10T00:00:00Z') };
    });
    const response = { success: true, objectInfos: entries, nextContinuationToken: cursor === state.invalidCursor ? cursor : index < state.lastIndex ? 'page-' + (index + 1) : null };
    if (state.mode === 'partialEmpty' && index === 0) response.objectInfos = [];
    if (state.mode === 'empty') { response.objectInfos = []; response.nextContinuationToken = null; }
    if (state.mode === 'sameName') {
      response.objectInfos = [{ name: 'pair', objectName: 'big/pair', type: 'normal' }, { name: 'pair', objectName: 'big/pair', type: 'directory' }];
      response.nextContinuationToken = null;
    }
    if (cursor === state.delayedCursor) return new Promise(resolve => state.pending.push(() => resolve(response)));
    return response;
  };
}
