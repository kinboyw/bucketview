import { getFileExtenstion, getFileType } from './file';

export type FileFormatCategory =
  | 'bucket'
  | 'directory'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'spreadsheet'
  | 'document'
  | 'archive'
  | 'code'
  | 'text'
  | 'model'
  | 'binary';

export interface ResolvedFileFormat {
  readonly category: FileFormatCategory;
  readonly rawExtension: string;
  readonly extensionLabel: string;
  readonly typeLabel: string;
}

const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst', 'tbz2', 'txz']);
const SPREADSHEET_EXTS = new Set(['csv', 'tsv', 'xls', 'xlsx', 'ods', 'xlsm']);
const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx', 'vue', 'svelte',
  'py', 'go', 'rs', 'java', 'kt', 'kts', 'rb', 'php', 'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'swift', 'dart', 'scala', 'lua', 'r',
  'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less',
  'json', 'yaml', 'yml', 'toml', 'xml', 'sql', 'sh', 'zsh', 'bash', 'ps1', 'psm1', 'psd1', 'bat',
  'gradle', 'cmake', 'dockerfile', 'makefile',
]);
const MULTI_PART_ARCHIVE_SUFFIXES = ['.tar.gz', '.tar.bz2', '.tar.xz', '.tar.zst'] as const;

export function extractFileExtension(nameOrKey: string): string {
  const cleanName = (nameOrKey || '').replace(/\/+$/, '').split('/').pop() || '';
  const noQuery = cleanName.split('?')[0];
  const hashIndex = noQuery.indexOf('#');
  const fileName = hashIndex > 0 ? noQuery.substring(0, hashIndex) : noQuery;
  const lower = fileName.toLowerCase();
  for (const suffix of MULTI_PART_ARCHIVE_SUFFIXES) {
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      return suffix.slice(1);
    }
  }
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return '';
  }
  return (getFileExtenstion(fileName) || '').toLowerCase();
}

export function resolveFileFormat(entry: {
  readonly name: string;
  readonly type?: 'directory';
  readonly bucket?: string;
}): ResolvedFileFormat {
  if (entry.bucket) {
    return Object.freeze({
      category: 'bucket',
      rawExtension: '',
      extensionLabel: 'Bucket',
      typeLabel: '存储桶',
    });
  }
  if (entry.type === 'directory') {
    return Object.freeze({
      category: 'directory',
      rawExtension: '',
      extensionLabel: '目录',
      typeLabel: '文件夹',
    });
  }

  const ext = extractFileExtension(entry.name);
  if (!ext) {
    return Object.freeze({
      category: 'binary',
      rawExtension: '',
      extensionLabel: '无后缀',
      typeLabel: '文件',
    });
  }

  const extensionLabel = `.${ext}`;
  if (ARCHIVE_EXTS.has(ext) || MULTI_PART_ARCHIVE_SUFFIXES.some(s => s.slice(1) === ext)) {
    return Object.freeze({ category: 'archive', rawExtension: ext, extensionLabel, typeLabel: '压缩包' });
  }
  if (SPREADSHEET_EXTS.has(ext)) {
    return Object.freeze({ category: 'spreadsheet', rawExtension: ext, extensionLabel, typeLabel: '表格' });
  }
  if (CODE_EXTS.has(ext)) {
    return Object.freeze({ category: 'code', rawExtension: ext, extensionLabel, typeLabel: '代码/配置' });
  }

  const baseType = getFileType(ext);
  if (baseType === 'image') return Object.freeze({ category: 'image', rawExtension: ext, extensionLabel, typeLabel: '图片' });
  if (baseType === 'video') return Object.freeze({ category: 'video', rawExtension: ext, extensionLabel, typeLabel: '视频' });
  if (baseType === 'audio') return Object.freeze({ category: 'audio', rawExtension: ext, extensionLabel, typeLabel: '音频' });
  if (baseType === 'pdf') return Object.freeze({ category: 'pdf', rawExtension: ext, extensionLabel, typeLabel: 'PDF' });
  if (baseType === 'office') return Object.freeze({ category: 'document', rawExtension: ext, extensionLabel, typeLabel: '文档' });
  if (baseType === 'model') return Object.freeze({ category: 'model', rawExtension: ext, extensionLabel, typeLabel: '3D 模型' });
  if (baseType === 'text') return Object.freeze({ category: 'text', rawExtension: ext, extensionLabel, typeLabel: '文本' });

  return Object.freeze({
    category: 'binary',
    rawExtension: ext,
    extensionLabel,
    typeLabel: '文件',
  });
}
