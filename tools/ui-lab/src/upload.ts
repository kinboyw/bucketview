export interface UploadMetadata { name: string; size: number }
export const UPLOAD_ITEM_LIMIT = 1000;

export function uploadMetadata(files: FileList | readonly File[]): UploadMetadata[] {
  if (files.length > UPLOAD_ITEM_LIMIT) throw new Error('最多选择 1000 个文件。请缩小范围后重试；不会提交部分清单。');
  const names = new Set<string>();
  return Array.from(files).map(file => {
    const name = file.webkitRelativePath || file.name;
    if (!name || /^(?:[\\/]|[A-Za-z]:)/.test(name) || name.split('/').some(segment => segment === '..' || segment === '.') || names.has(name)) throw new Error('文件相对路径无效或重复。请重新选择；不会提交部分清单。');
    names.add(name);
    return { name, size: file.size };
  });
}
