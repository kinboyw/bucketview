export interface S3CatalogField {
  name: string;
  type: string;
  defaultValue: unknown;
  group: string;
  storage: 'public' | 'vault' | 'node';
  route: 'A' | 'B' | 'R' | 'T' | 'D' | 'M';
}

export const s3Catalog: readonly S3CatalogField[] = [
  { name: 'provider', type: 'string', defaultValue: "", group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'env_auth', type: 'bool', defaultValue: false, group: 'auth', storage: 'public', route: 'A' },
  { name: 'access_key_id', type: 'string', defaultValue: "", group: 'auth', storage: 'vault', route: 'A' },
  { name: 'secret_access_key', type: 'string', defaultValue: "", group: 'auth', storage: 'vault', route: 'A' },
  { name: 'region', type: 'string', defaultValue: "", group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'endpoint', type: 'string', defaultValue: "", group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'location_constraint', type: 'string', defaultValue: "", group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'acl', type: 'string', defaultValue: "", group: 'transfer', storage: 'public', route: 'T' },
  { name: 'bucket_acl', type: 'string', defaultValue: "", group: 'transfer', storage: 'public', route: 'T' },
  { name: 'requester_pays', type: 'bool', defaultValue: false, group: 'listing', storage: 'public', route: 'B' },
  { name: 'server_side_encryption', type: 'string', defaultValue: "", group: 'encryption', storage: 'public', route: 'B' },
  { name: 'sse_customer_algorithm', type: 'string', defaultValue: "", group: 'encryption', storage: 'public', route: 'B' },
  { name: 'sse_kms_key_id', type: 'string', defaultValue: "", group: 'encryption', storage: 'public', route: 'B' },
  { name: 'sse_customer_key', type: 'string', defaultValue: "", group: 'encryption', storage: 'vault', route: 'B' },
  { name: 'sse_customer_key_base64', type: 'string', defaultValue: "", group: 'encryption', storage: 'vault', route: 'B' },
  { name: 'sse_customer_key_md5', type: 'string', defaultValue: "", group: 'encryption', storage: 'vault', route: 'B' },
  { name: 'storage_class', type: 'string', defaultValue: "", group: 'transfer', storage: 'public', route: 'T' },
  { name: 'upload_cutoff', type: 'SizeSuffix', defaultValue: 209715200, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'chunk_size', type: 'SizeSuffix', defaultValue: 5242880, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'max_upload_parts', type: 'int', defaultValue: 10000, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'copy_cutoff', type: 'SizeSuffix', defaultValue: 4999610368, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'disable_checksum', type: 'bool', defaultValue: false, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'shared_credentials_file', type: 'string', defaultValue: "", group: 'auth', storage: 'node', route: 'A' },
  { name: 'profile', type: 'string', defaultValue: "", group: 'auth', storage: 'node', route: 'A' },
  { name: 'session_token', type: 'string', defaultValue: "", group: 'auth', storage: 'vault', route: 'A' },
  { name: 'role_arn', type: 'string', defaultValue: "", group: 'auth', storage: 'public', route: 'A' },
  { name: 'role_session_name', type: 'string', defaultValue: "", group: 'auth', storage: 'public', route: 'A' },
  { name: 'role_session_duration', type: 'string', defaultValue: "", group: 'auth', storage: 'public', route: 'A' },
  { name: 'role_external_id', type: 'string', defaultValue: "", group: 'auth', storage: 'vault', route: 'A' },
  { name: 'upload_concurrency', type: 'int', defaultValue: 4, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'force_path_style', type: 'bool', defaultValue: true, group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'v2_auth', type: 'bool', defaultValue: false, group: 'auth', storage: 'public', route: 'R' },
  { name: 'use_dual_stack', type: 'bool', defaultValue: false, group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'use_accelerate_endpoint', type: 'bool', defaultValue: false, group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'use_arn_region', type: 'bool', defaultValue: false, group: 'endpoint', storage: 'public', route: 'B' },
  { name: 'leave_parts_on_error', type: 'bool', defaultValue: false, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'list_chunk', type: 'int', defaultValue: 1000, group: 'listing', storage: 'public', route: 'B' },
  { name: 'list_version', type: 'int', defaultValue: 0, group: 'listing', storage: 'public', route: 'B' },
  { name: 'list_url_encode', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'listing', storage: 'public', route: 'B' },
  { name: 'no_check_bucket', type: 'bool', defaultValue: false, group: 'listing', storage: 'public', route: 'B' },
  { name: 'no_head', type: 'bool', defaultValue: false, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'no_head_object', type: 'bool', defaultValue: false, group: 'listing', storage: 'public', route: 'B' },
  { name: 'encoding', type: 'Encoding', defaultValue: 50331650, group: 'compatibility', storage: 'public', route: 'R' },
  { name: 'memory_pool_flush_time', type: 'Duration', defaultValue: 60000000000, group: 'compatibility', storage: 'public', route: 'T' },
  { name: 'memory_pool_use_mmap', type: 'bool', defaultValue: false, group: 'compatibility', storage: 'public', route: 'T' },
  { name: 'disable_http2', type: 'bool', defaultValue: false, group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'download_url', type: 'string', defaultValue: "", group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'directory_markers', type: 'bool', defaultValue: false, group: 'listing', storage: 'public', route: 'B' },
  { name: 'use_multipart_etag', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'use_unsigned_payload', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'use_presigned_request', type: 'bool', defaultValue: false, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'use_data_integrity_protections', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'versions', type: 'bool', defaultValue: false, group: 'versioning', storage: 'public', route: 'R' },
  { name: 'version_at', type: 'Time', defaultValue: "0001-01-01T00:00:00Z", group: 'versioning', storage: 'public', route: 'R' },
  { name: 'version_deleted', type: 'bool', defaultValue: false, group: 'versioning', storage: 'public', route: 'R' },
  { name: 'decompress', type: 'bool', defaultValue: false, group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'might_gzip', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'use_accept_encoding_gzip', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'no_system_metadata', type: 'bool', defaultValue: false, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'sts_endpoint', type: 'string', defaultValue: "", group: 'auth', storage: 'public', route: 'A' },
  { name: 'use_already_exists', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'use_multipart_uploads', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'transfer', storage: 'public', route: 'T' },
  { name: 'list_versions_oldest_first', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'versioning', storage: 'public', route: 'R' },
  { name: 'use_x_id', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'sign_accept_encoding', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'compatibility', storage: 'public', route: 'B' },
  { name: 'directory_bucket', type: 'bool', defaultValue: false, group: 'endpoint', storage: 'public', route: 'R' },
  { name: 'sdk_log_mode', type: 'Bits', defaultValue: 0, group: 'diagnostics', storage: 'public', route: 'D' },
  { name: 'ibm_api_key', type: 'string', defaultValue: "", group: 'auth', storage: 'vault', route: 'A' },
  { name: 'ibm_resource_instance_id', type: 'string', defaultValue: "", group: 'auth', storage: 'public', route: 'A' },
  { name: 'ibm_iam_endpoint', type: 'string', defaultValue: "", group: 'auth', storage: 'public', route: 'A' },
  { name: 'object_lock_mode', type: 'string', defaultValue: "", group: 'retention', storage: 'public', route: 'T' },
  { name: 'object_lock_retain_until_date', type: 'string', defaultValue: "", group: 'retention', storage: 'public', route: 'T' },
  { name: 'object_lock_legal_hold_status', type: 'string', defaultValue: "", group: 'retention', storage: 'public', route: 'T' },
  { name: 'bypass_governance_retention', type: 'bool', defaultValue: false, group: 'retention', storage: 'public', route: 'T' },
  { name: 'bucket_object_lock_enabled', type: 'bool', defaultValue: false, group: 'retention', storage: 'public', route: 'T' },
  { name: 'object_lock_set_after_upload', type: 'bool', defaultValue: false, group: 'retention', storage: 'public', route: 'T' },
  { name: 'object_lock_supported', type: 'Tristate', defaultValue: {"Value":false,"Valid":false}, group: 'retention', storage: 'public', route: 'T' },
  { name: 'description', type: 'string', defaultValue: "", group: 'metadata', storage: 'public', route: 'M' },
];

export const s3Providers = ["AWS","Alibaba","ArvanCloud","BizflyCloud","Ceph","ChinaMobile","Cloudflare","Cubbit","DigitalOcean","Dreamhost","Exaba","Fastly","FileLu","FlashBlade","GCS","HCP","Hetzner","HuaweiOBS","IBMCOS","IDrive","ImpossibleCloud","Intercolo","IONOS","Leviia","Liara","Linode","LyveCloud","Magalu","Mega","Minio","Netease","Outscale","OVHcloud","Petabox","Qiniu","Rabata","RackCorp","Rclone","Scaleway","SeaweedFS","Selectel","Servercore","SpectraLogic","Storj","Synology","TencentCOS","US3","Wasabi","Zadara","Zata","Other"] as const;

export const providerLabels: Readonly<Record<string, string>> = {
  AWS: 'Amazon S3', Minio: 'MinIO', Cloudflare: 'Cloudflare R2', Wasabi: 'Wasabi',
  DigitalOcean: 'DigitalOcean Spaces', Scaleway: 'Scaleway', Linode: 'Akamai / Linode',
  Alibaba: '阿里云 OSS · S3', TencentCOS: '腾讯云 COS · S3', HuaweiOBS: '华为云 OBS · S3',
  Ceph: 'Ceph RGW', IBMCOS: 'IBM Cloud Object Storage', Other: '自定义 S3 / B2 S3 API',
};

export const catalogGroups: Readonly<Record<string, string>> = {
  endpoint: '供应商与寻址', auth: '认证与身份', encryption: '加密与 KMS', transfer: '上传与复制',
  listing: '列表与请求', compatibility: 'HTTP 与兼容性', versioning: '版本读取', retention: '对象锁定',
  diagnostics: '诊断（受限）', metadata: '描述',
};

export const providerSuggestions: Readonly<Record<string, { endpoint?: string; region?: string; pathStyle?: boolean }>> = {
  AWS: { region: 'us-east-1', pathStyle: false }, Minio: { pathStyle: true },
  Cloudflare: { region: 'auto', pathStyle: true }, Other: { pathStyle: true },
};
