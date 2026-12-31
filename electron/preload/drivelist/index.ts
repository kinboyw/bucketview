import nodeOs from "node:os";
import { execDriveList as win32ExecDriveList } from "./win32";
import { execDriveList as posixExecDriveList } from "./posix";
import { DriveDataInterface } from "../types";

export interface DriveSnapshot {
  status: 'complete' | 'unavailable';
  drives: DriveDataInterface[];
  errorCode: string | null;
}

const execDriveList = nodeOs.platform() === "win32" ? win32ExecDriveList : posixExecDriveList;

export const getDriveSnapshot = (): Promise<DriveSnapshot> => {
  return new Promise((resolve) => {
    execDriveList((err: Error | null, driveList?: DriveDataInterface[]) => {
      if (err) {
        resolve({ status: 'unavailable', drives: [], errorCode: 'DRIVE_DISCOVERY_UNAVAILABLE' });
        return;
      }
      resolve({ status: 'complete', drives: driveList || [], errorCode: null });
    });
  });
};

export const getDriveList = (): Promise<DriveDataInterface[]> => {
  return new Promise((resolve, reject) => {
    execDriveList((err: Error | null, driveList?: DriveDataInterface[]) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(driveList || []);
    });
  });
};

export const getDriveByName = async (driveName: string) => {
  const driveList = await getDriveList();

  for (const drive of driveList) {
    if (drive.name === driveName) {
      return drive;
    }
  }

  return null;
};

module.exports = {
  getDriveSnapshot,
  getDriveList,
  getDriveByName,
};
