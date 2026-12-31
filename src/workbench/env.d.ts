import type { PreloadPreviewWindow } from '../../electron/preload/types';
import type {} from '../../electron/common/storage-workbench/browse-ipc';
import type {} from '../../electron/common/storage-workbench/connection-ipc';
import type {} from '../../electron/common/storage-workbench/local-root-ipc';
import type {} from '../../electron/common/storage-workbench/run-ipc';
import type {} from '../../electron/common/storage-workbench/task-ipc';
import type {} from '../../electron/common/storage-workbench/s3-ops-ipc';

declare global {
  interface Window {
    previewWindow?: PreloadPreviewWindow;
  }
}
