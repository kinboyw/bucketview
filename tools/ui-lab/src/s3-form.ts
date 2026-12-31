import { s3Catalog } from './s3-catalog';
import type { S3CatalogField } from './s3-catalog';

export type S3FormValue = string | boolean | number;
export const s3BasicFields = new Set(['provider', 'endpoint', 'region', 'force_path_style']);

export const s3FieldLabels: Readonly<Record<string, string>> = {
  provider: 'S3 供应商', env_auth: '节点身份认证', access_key_id: '访问密钥 ID', secret_access_key: '访问密钥 Secret',
  region: '区域', endpoint: '服务端点', location_constraint: '建桶区域约束', acl: '对象访问控制', bucket_acl: '桶访问控制',
  requester_pays: '请求方付费', server_side_encryption: '服务端加密', sse_customer_algorithm: '客户密钥加密算法',
  sse_kms_key_id: 'KMS 密钥标识', sse_customer_key: '客户加密密钥', sse_customer_key_base64: '客户加密密钥（Base64）',
  sse_customer_key_md5: '客户密钥摘要', storage_class: '存储类型', upload_cutoff: '分片上传阈值', chunk_size: '上传分片大小',
  max_upload_parts: '最大上传分片数', copy_cutoff: '分片复制阈值', disable_checksum: '关闭校验和',
  shared_credentials_file: '节点凭据文件', profile: '节点凭据配置名', session_token: '临时会话令牌', role_arn: '角色 ARN',
  role_session_name: '角色会话名', role_session_duration: '角色会话时长', role_external_id: '角色外部 ID',
  upload_concurrency: '单文件分片并发数', force_path_style: '路径风格寻址', v2_auth: '签名 v2',
  use_dual_stack: '双栈端点', use_accelerate_endpoint: '加速端点', use_arn_region: '使用 ARN 区域',
  leave_parts_on_error: '失败时保留分片', list_chunk: '每页列表数量', list_version: '列表 API 版本',
  list_url_encode: '列表路径 URL 编码', no_check_bucket: '跳过桶检查', no_head: '跳过上传后 HEAD',
  no_head_object: '跳过对象 HEAD', encoding: '对象名称编码', memory_pool_flush_time: '内存池清理间隔',
  memory_pool_use_mmap: '内存池使用 mmap', disable_http2: '关闭 HTTP/2', download_url: '下载替代端点',
  directory_markers: '目录标记', use_multipart_etag: '使用分片 ETag', use_unsigned_payload: '使用未签名载荷',
  use_presigned_request: '使用预签名请求', use_data_integrity_protections: '数据完整性保护', versions: '显示历史版本',
  version_at: '读取指定时间版本', version_deleted: '显示删除版本', decompress: '解压对象', might_gzip: '允许 gzip 对象',
  use_accept_encoding_gzip: '允许 gzip 响应', no_system_metadata: '跳过系统元数据', sts_endpoint: 'STS 端点',
  use_already_exists: '使用已存在响应', use_multipart_uploads: '使用分片上传', list_versions_oldest_first: '旧版本优先排序',
  use_x_id: '使用 x-id 参数', sign_accept_encoding: '签署 Accept-Encoding', directory_bucket: '目录桶',
  sdk_log_mode: 'SDK 日志模式', ibm_api_key: 'IBM IAM API 密钥', ibm_resource_instance_id: 'IBM 资源实例 ID',
  ibm_iam_endpoint: 'IBM IAM 端点', object_lock_mode: '对象锁定模式', object_lock_retain_until_date: '对象保留截止时间',
  object_lock_legal_hold_status: '对象法律保留状态', bypass_governance_retention: '绕过治理保留',
  bucket_object_lock_enabled: '启用桶对象锁定', object_lock_set_after_upload: '上传后设置对象锁定',
  object_lock_supported: '对象锁定兼容性', description: '连接描述',
};

export function editableS3Field(field: S3CatalogField): boolean {
  return !s3BasicFields.has(field.name) && field.storage === 'public' && ['B', 'T', 'M'].includes(field.route);
}

export function s3FieldHint(field: S3CatalogField): string {
  if (field.type === 'SizeSuffix') return '支持字节数或二进制单位，例如 8388608、8Mi、8MiB。';
  if (field.type === 'Duration') return '必须带时间单位，例如 60s、5m、1h30m。';
  if (field.type === 'Tristate') return '自动、开启与关闭是三个不同的状态。恢复默认会移除覆盖值。';
  if (field.name === 'list_chunk') return '每次列表请求的条目数，范围为 1–1000。';
  if (field.name === 'list_version') return '0：自动；1：ListObjects；2：ListObjectsV2。';
  if (field.name === 'max_upload_parts') return '范围为 1–10000，最终仍受实际后端限制。';
  if (['disable_checksum', 'no_head', 'leave_parts_on_error', 'bypass_governance_retention'].includes(field.name)) {
    return '风险设置：正式执行前必须在预演中核对数据保护、保留和完整性影响。';
  }
  return '';
}

export function s3DefaultText(field: S3CatalogField): string {
  if (field.type === 'Tristate') return '自动（供应商默认）';
  if (field.type === 'bool') return field.defaultValue ? '开启' : '关闭';
  if (field.type === 'Duration') return `${Number(field.defaultValue) / 1_000_000_000}s`;
  if (field.type === 'SizeSuffix') return `${field.defaultValue} 字节`;
  if (field.type === 'Time') return '未设置';
  return field.defaultValue === '' ? '未设置' : String(field.defaultValue);
}

export function validateS3Advanced(values: Record<string, S3FormValue>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) {
    const field = s3Catalog.find(item => item.name === name);
    if (!field || !editableS3Field(field)) { errors[name] = '此字段不能在高级表单编辑。'; continue; }
    if (typeof value === 'string' && (value.length > 4096 || value.includes('\0'))) {
      errors[name] = '字段过长或包含无效字符。'; continue;
    }
    if (field.type === 'bool' && typeof value !== 'boolean') errors[name] = '请选择开启或关闭。';
    if (field.type === 'Tristate' && typeof value !== 'boolean' && value !== 'auto') errors[name] = '请选择自动、开启或关闭。';
    if (field.type === 'int') {
      const number = Number(value);
      if (!['number', 'string'].includes(typeof value) || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(number)) {
        errors[name] = '请输入非负整数。';
      } else if ((name === 'list_chunk' && (number < 1 || number > 1000))
        || (name === 'max_upload_parts' && (number < 1 || number > 10000))
        || (name === 'upload_concurrency' && number < 1)
        || (name === 'list_version' && ![0, 1, 2].includes(number))) {
        errors[name] = s3FieldHint(field) || '并发数必须至少为 1。';
      }
    }
    if (field.type === 'SizeSuffix') {
      const match = String(value).match(/^(\d+(?:\.\d+)?)\s*(B|Ki|Mi|Gi|Ti|KiB|MiB|GiB|TiB)?$/i);
      const power = match?.[2] ? 'BKMGT'.indexOf(match[2][0].toUpperCase()) : 0;
      const bytes = match ? Number(match[1]) * 1024 ** power : NaN;
      if (typeof value === 'boolean' || !Number.isSafeInteger(bytes) || bytes < 0) errors[name] = s3FieldHint(field);
    }
    if (field.type === 'Duration' && (typeof value !== 'string' || !/^(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h))+$/.test(value))) {
      errors[name] = s3FieldHint(field);
    }
    if (field.type === 'string' && typeof value !== 'string') errors[name] = '请输入文本。';
  }
  return errors;
}
