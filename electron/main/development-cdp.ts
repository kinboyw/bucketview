import type { App } from 'electron';
import { readFile } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';

export function resolveCdpEnabled(isPackaged: boolean, value?: string): boolean {
  if (value !== undefined && value !== '0' && value !== '1') {
    throw new Error('BUCKETVIEW_CDP must be 0 or 1');
  }
  return value === undefined ? !isPackaged : value === '1';
}

export function configureCdp(app: App, value?: string): boolean {
  for (const name of ['remote-debugging-port', 'remote-debugging-address', 'remote-debugging-pipe', 'remote-allow-origins']) {
    app.commandLine.removeSwitch(name);
  }
  const enabled = resolveCdpEnabled(app.isPackaged, value);
  if (enabled) {
    app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
    app.commandLine.appendSwitch('remote-debugging-port', '0');
  }
  return enabled;
}

export function clearCdpDiscovery(userData: string): void {
  try {
    unlinkSync(join(userData, 'DevToolsActivePort'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function parseCdpDiscovery(content: string): { httpUrl: string; webSocketUrl: string } {
  const [portText, browserPath] = content.trim().split(/\r?\n/);
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(browserPath || '')) {
    throw new Error('Invalid CDP discovery file');
  }
  return {
    httpUrl: `http://127.0.0.1:${port}`,
    webSocketUrl: `ws://127.0.0.1:${port}${browserPath}`,
  };
}

export async function waitForCdpDiscovery(userData: string): Promise<ReturnType<typeof parseCdpDiscovery>> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      return parseCdpDiscovery(await readFile(join(userData, 'DevToolsActivePort'), 'utf8'));
    } catch (error) {
      if (attempt === 49) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw new Error('CDP discovery timed out');
}
