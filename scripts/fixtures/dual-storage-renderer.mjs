export function installDualStorageFixture() {
  const configuration = JSON.parse(localStorage.getItem('config'));
  const first = configuration.connections[0];
  configuration.connections = [first];
  configuration.connections.push({ ...first, id: 'fixture-b', bucket: 'bucket-b', pathPrefix: 'scope-b' });
  configuration.connections.push({ ...first, id: 'fixture-c', bucket: '', pathPrefix: '' });
  localStorage.setItem('config', JSON.stringify(configuration));
  const originalList = window.storage.listObjects;
  const sessions = new Map();
  const state = window.__dualStorageFixture = { requests: [], sourceRequests: [], opened: [], closed: [], writes: 0, uploadPathReads: 0, sourceConfigChanges: 0 };
  window.native.getPathForFile = file => 'fixture/' + file.name;
  window.native.getLocalPaths = async () => { state.uploadPathReads += 1; return []; };
  window.storage.listObjects = (...args) => { state.sourceRequests.push(args[3]?.target); return originalList(...args); };
  const originalChangeConfig = window.storage.changeConfig;
  window.storage.changeConfig = (...args) => { state.sourceConfigChanges += 1; originalChangeConfig(...args); };
  for (const method of ['putObject', 'getObject', 'deleteObject', 'createDirectory', 'deleteDirectory', 'signObject']) {
    window.storage[method] = () => { state.writes += 1; throw new Error('Unexpected mutation: ' + method); };
  }
  window.storage.openBrowseSession = connection => {
    const id = 'target-' + state.opened.length;
    sessions.set(id, { ...connection }); state.opened.push({ id, connectionId: connection.id }); return id;
  };
  window.storage.closeBrowseSession = id => { sessions.delete(id); state.closed.push(id); };
  window.storage.listBrowseObjects = async (id, prefix, cursor, options) => {
    const connection = sessions.get(id);
    if (!connection || connection.id !== options?.target?.connectionId) throw new Error('BROWSE_SESSION_CLOSED');
    if (connection.bucket && (connection.bucket !== options.target.bucket || (connection.pathPrefix || '') !== options.target.pathPrefix)) throw new Error('BROWSE_SCOPE_CHANGED');
    state.requests.push({ id, prefix, cursor, target: options.target, pageSize: options.pageSize });
    let result;
    if (!options.target.bucket) {
      result = { success: true, objectInfos: [{ type: 'directory', name: 'virtual-bucket', objectName: 'virtual-bucket' }] };
    } else result = await originalList('target-only', prefix, cursor || '', options);
    if (!sessions.has(id)) throw new Error('BROWSE_SESSION_CLOSED');
    return { ...result, objectInfos: result.objectInfos.map(entry => entry.name === 'sample.txt'
      ? { ...entry, name: 'target-' + connection.id + '.txt', objectName: (prefix ? prefix.replace(/\/$/, '') + '/' : '') + 'target-' + connection.id + '.txt' } : entry) };
  };
}
