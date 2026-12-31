export function pathSegments(prefix: string) {
  const segments: { label: string; prefix: string }[] = [];
  let start = 0;
  for (let index = 0; index < prefix.length; index += 1) {
    if (prefix[index] !== '/') continue;
    segments.push({ label: prefix.slice(start, index) || '（空段）', prefix: prefix.slice(0, index + 1) });
    start = index + 1;
  }
  if (start < prefix.length) segments.push({ label: prefix.slice(start), prefix });
  return segments;
}

export function parentPrefix(prefix: string) {
  const end = prefix.endsWith('/') ? prefix.length - 1 : prefix.length;
  if (end <= 0) return '';
  return prefix.slice(0, prefix.lastIndexOf('/', end - 1) + 1);
}
