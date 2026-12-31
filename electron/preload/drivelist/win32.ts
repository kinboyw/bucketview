import { DriveDataInterface } from "../types";

let getLogicalDrivesFunc: (() => number) | null | undefined;

export function getKernel32LogicalDrivesBitmask(): number {
  if (getLogicalDrivesFunc === undefined) {
    try {
      const koffi = require('koffi');
      const kernel32 = koffi.load('kernel32.dll');
      // DWORD GetLogicalDrives(void)
      getLogicalDrivesFunc = kernel32.func('__stdcall', 'GetLogicalDrives', 'uint32', []);
    } catch {
      getLogicalDrivesFunc = null;
    }
  }
  try {
    return getLogicalDrivesFunc ? Number(getLogicalDrivesFunc()) || 0 : 0;
  } catch {
    return 0;
  }
}

export const execDriveList = (cb: (err: Error | null, drives?: DriveDataInterface[]) => void) => {
  // 仅使用 Win32 GetLogicalDrives() 结构化位掩码，不调用 net use 文本解析回退。
  const bitmask = getKernel32LogicalDrivesBitmask();
  if (bitmask <= 0) {
    cb(new Error('DRIVE_DISCOVERY_UNAVAILABLE'));
    return;
  }
  const drives: DriveDataInterface[] = [];
  for (let i = 0; i < 26; i++) {
    if ((bitmask & (1 << i)) !== 0) {
      const mountpoint = `${String.fromCharCode(65 + i)}:`;
      drives.push({ total: 0, used: 0, available: 0, percentageUsed: 0, mountpoint, name: "" });
    }
  }
  cb(null, drives);
};

