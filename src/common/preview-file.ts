import type { PreviewFileType, PreviewTheme, PreviewThemeTokens } from '../../electron/preload/types';
import { getFileExtenstion, getFileType } from './file';

const SUPPORTED_PREVIEW_TYPES: ReadonlySet<PreviewFileType> = new Set([
  'image',
  'video',
  'audio',
  'pdf',
  'model',
  'office',
  'text',
]);

export interface ResolvedPreviewDescriptor {
  readonly supported: boolean;
  readonly fileType: PreviewFileType | null;
  readonly fileExtension: string;
}

/**
 * Classifies a file name or object key for the standalone read-only preview window.
 */
export function resolvePreviewDescriptor(nameOrKey: string): ResolvedPreviewDescriptor {
  const cleanName = nameOrKey.replace(/\/+$/, '').split('/').pop() || nameOrKey;
  const noQuery = cleanName.split('?')[0];
  const hashIndex = noQuery.indexOf('#');
  const trimmed = hashIndex > 0 ? noQuery.substring(0, hashIndex) : noQuery;
  const dotIndex = trimmed.lastIndexOf('.');
  if (dotIndex <= 0) {
    return { supported: false, fileType: null, fileExtension: '' };
  }
  const rawExt = getFileExtenstion(trimmed) || '';
  const fileExtension = rawExt.toLowerCase();
  const resolved = getFileType(fileExtension) as PreviewFileType | '';
  if (!resolved || !SUPPORTED_PREVIEW_TYPES.has(resolved)) {
    return { supported: false, fileType: null, fileExtension };
  }
  return {
    supported: true,
    fileType: resolved,
    fileExtension,
  };
}

/**
 * Builds theme token payload expected by PreviewApp.vue for light and dark modes.
 */
export function buildPreviewThemeTokens(theme: PreviewTheme, primaryColor = '#1890ff'): PreviewThemeTokens {
  const dark = theme === 'dark';
  return {
    colorPrimary: primaryColor,
    colorBgBase: dark ? '#141414' : '#ffffff',
    colorBgLayout: dark ? '#000000' : '#f5f5f5',
    colorBgContainer: dark ? '#141414' : '#ffffff',
    colorBgElevated: dark ? '#1f1f1f' : '#ffffff',
    colorBgSpotlight: dark ? '#424242' : '#000000',
    colorText: dark ? 'rgba(255, 255, 255, 0.85)' : 'rgba(0, 0, 0, 0.88)',
    colorTextSecondary: dark ? 'rgba(255, 255, 255, 0.65)' : 'rgba(0, 0, 0, 0.65)',
    colorTextTertiary: dark ? 'rgba(255, 255, 255, 0.45)' : 'rgba(0, 0, 0, 0.45)',
    colorBorder: dark ? '#424242' : '#d9d9d9',
    colorBorderSecondary: dark ? '#303030' : '#f0f0f0',
    colorFillSecondary: dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.06)',
    colorFillTertiary: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.04)',
  };
}
