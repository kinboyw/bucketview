export interface S3ProviderEntry {
  readonly id: string;
  readonly label: string;
  readonly defaultRegion: string;
  readonly defaultPathStyle: boolean;
  readonly endpointHint: string;
}

const KNOWN_TEMPLATES: Record<string, { label?: string; region?: string; pathStyle?: boolean; hint?: string }> = {
  AWS: { label: 'Amazon AWS S3', region: 'us-east-1', pathStyle: false, hint: 'https://s3.us-east-1.amazonaws.com' },
  Alibaba: { label: '阿里云 OSS', region: 'cn-hangzhou', pathStyle: false, hint: 'https://oss-cn-hangzhou.aliyuncs.com' },
  Ceph: { label: 'Ceph RGW', region: 'us-east-1', pathStyle: true, hint: 'https://rgw.example.com' },
  Cloudflare: { label: 'Cloudflare R2', region: 'auto', pathStyle: false, hint: 'https://<accountid>.r2.cloudflarestorage.com' },
  DigitalOcean: { label: 'DigitalOcean Spaces', region: 'nyc3', pathStyle: false, hint: 'https://nyc3.digitaloceanspaces.com' },
  GCS: { label: 'Google Cloud Storage (S3 Interop)', region: 'us-east-1', pathStyle: false, hint: 'https://storage.googleapis.com' },
  HuaweiOBS: { label: '华为云 OBS', region: 'cn-north-4', pathStyle: false, hint: 'https://obs.cn-north-4.myhuaweicloud.com' },
  Minio: { label: 'MinIO', region: 'us-east-1', pathStyle: true, hint: 'http://127.0.0.1:9000' },
  Netease: { label: '网易云 NOS', region: 'cn-east-1', pathStyle: false, hint: 'https://nos-eastchina1.126.net' },
  Qiniu: { label: '七牛云 Kodo', region: 'cn-east-1', pathStyle: false, hint: 'https://s3-cn-east-1.qiniucs.com' },
  SeaweedFS: { label: 'SeaweedFS S3', region: 'us-east-1', pathStyle: true, hint: 'http://127.0.0.1:8333' },
  Storj: { label: 'Storj DCS', region: 'us-east-1', pathStyle: false, hint: 'https://gateway.storjshare.io' },
  TencentCOS: { label: '腾讯云 COS', region: 'ap-guangzhou', pathStyle: false, hint: 'https://cos.ap-guangzhou.myqcloud.com' },
  US3: { label: 'UCloud US3', region: 'cn-bj', pathStyle: false, hint: 'https://s3-cn-bj.ufileos.com' },
  Wasabi: { label: 'Wasabi', region: 'us-east-1', pathStyle: false, hint: 'https://s3.wasabisys.com' },
  Other: { label: '通用 S3 兼容服务 (Other)', region: 'us-east-1', pathStyle: true, hint: 'https://s3.example.com' },
};

export const RCLONE_S3_PROVIDER_IDS = [
  'AWS', 'Alibaba', 'ArvanCloud', 'BizflyCloud', 'Ceph', 'ChinaMobile', 'Cloudflare', 'Cubbit',
  'DigitalOcean', 'Dreamhost', 'Exaba', 'Fastly', 'FileLu', 'FlashBlade', 'GCS', 'HCP', 'Hetzner', 'HuaweiOBS', 'IBMCOS',
  'IDrive', 'ImpossibleCloud', 'Intercolo', 'IONOS', 'Leviia', 'Liara', 'Linode', 'LyveCloud', 'Magalu', 'Mega', 'Minio',
  'Netease', 'Outscale', 'OVHcloud', 'Petabox', 'Qiniu', 'Rabata', 'RackCorp', 'Rclone', 'Scaleway', 'SeaweedFS', 'Selectel',
  'Servercore', 'SpectraLogic', 'Storj', 'Synology', 'TencentCOS', 'US3', 'Wasabi', 'Zadara', 'Zata', 'Other',
] as const;

export const S3_PROVIDER_CATALOG: readonly S3ProviderEntry[] = Object.freeze(
  RCLONE_S3_PROVIDER_IDS.map((id) => {
    const meta = KNOWN_TEMPLATES[id];
    return Object.freeze({
      id,
      label: meta?.label ?? id,
      defaultRegion: meta?.region ?? 'us-east-1',
      defaultPathStyle: meta?.pathStyle ?? true,
      endpointHint: meta?.hint ?? 'https://s3.example.com',
    });
  }),
);

export const S3_ALLOWLIST_CANNED_ACL = [
  '',
  'private',
  'public-read',
  'public-read-write',
  'authenticated-read',
  'bucket-owner-read',
  'bucket-owner-full-control',
] as const;

export const S3_ALLOWLIST_STORAGE_CLASS = [
  '',
  'STANDARD',
  'STANDARD_IA',
  'ONEZONE_IA',
  'INTELLIGENT_TIERING',
  'GLACIER_IR',
  'GLACIER',
  'DEEP_ARCHIVE',
  'REDUCED_REDUNDANCY',
] as const;

export const LOCKED_UNVERIFIED_S3_FIELDS = Object.freeze([
  { key: 'tls_custom_ca / no_check_certificate', reason: '未通过当前 TLS 信任链验证，已锁定保持系统默认校验' },
  { key: 'env_auth / role_arn / sts_endpoint', reason: '主进程凭据库统一管理 AK/SK，STS/IAM 角色托管尚未接入' },
  { key: 'sse_customer_key / sse_kms_key_id', reason: 'SSE-C/KMS 需完整读写与审计脱敏链路验证，当前暂未开放' },
  { key: 'v2_auth / encoding / version_at', reason: '兼容与多版本检索尚未形成浏览等价合同，当前已锁定' },
]);

export interface TemplateDiffField {
  readonly field: 'endpoint' | 'region' | 'pathStyle';
  readonly label: string;
  readonly current: string;
  readonly suggested: string;
}

export function previewProviderTemplateApplication(
  current: { endpoint: string; region: string; pathStyle: boolean },
  providerId: string,
): { template: S3ProviderEntry; conflicts: readonly TemplateDiffField[] } {
  const template = S3_PROVIDER_CATALOG.find(item => item.id === providerId) ?? S3_PROVIDER_CATALOG[S3_PROVIDER_CATALOG.length - 1];
  const conflicts: TemplateDiffField[] = [];
  const ep = current.endpoint.trim();
  if (ep && ep !== 'https://' && ep !== 'http://' && ep !== template.endpointHint && providerId !== 'Other') {
    conflicts.push({ field: 'endpoint', label: 'Endpoint', current: ep, suggested: template.endpointHint });
  }
  const rg = current.region.trim();
  if (rg && rg !== 'us-east-1' && rg !== template.defaultRegion) {
    conflicts.push({ field: 'region', label: '区域 (Region)', current: rg, suggested: template.defaultRegion });
  }
  if (current.pathStyle !== template.defaultPathStyle) {
    conflicts.push({
      field: 'pathStyle',
      label: '寻址模式',
      current: current.pathStyle ? 'Path-style' : 'Virtual-hosted',
      suggested: template.defaultPathStyle ? 'Path-style' : 'Virtual-hosted',
    });
  }
  return { template, conflicts };
}
