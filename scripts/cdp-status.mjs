import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

const profileIndex = process.argv.indexOf('--profile');
const profile = profileIndex >= 0 ? process.argv[profileIndex + 1] :
  process.platform === 'win32' ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'BucketView') :
  process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'BucketView') :
  join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'BucketView');

try {
  if (!profile) throw new Error('--profile requires a directory');
  const [portText, browserPath] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(browserPath || '')) {
    throw new Error('Invalid CDP discovery file');
  }
  const httpUrl = `http://127.0.0.1:${port}`;
  const get = async route => {
    const response = await fetch(httpUrl + route, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (!response.ok) throw new Error(`CDP returned HTTP ${response.status}`);
    return response.json();
  };
  const version = await get('/json/version');
  const webSocketUrl = `ws://127.0.0.1:${port}${browserPath}`;
  if (version.webSocketDebuggerUrl !== webSocketUrl) throw new Error('Stale CDP discovery file');
  const targets = (await get('/json/list')).filter(target => target.type === 'page' &&
    !target.url.startsWith('devtools:') && !target.url.startsWith('data:'));
  console.log(JSON.stringify({ httpUrl, webSocketUrl, browser: version.Browser,
    targets: targets.map(({ id, title, url, webSocketDebuggerUrl }) => ({ id, title, url, webSocketDebuggerUrl })) }, null, 2));
} catch (error) {
  console.error('CDP unavailable: ' + error.message);
  console.error('Start BucketView with CDP enabled. A retained discovery file does not prove that CDP is running.');
  process.exitCode = 1;
}
