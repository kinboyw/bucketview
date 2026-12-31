import {
  Storage,
  TransferObjectOption,
  CreateDirectoryResponse,
  Connection,
  MountTarget,
  DeleteObjectResponse,
  ProgressCallback,
  ListObjectsResponse,
  ListObjectsOptions,
  CancelFunction,
  SignObjectResponse,
  HeadObjectResponse,
} from '../types';
import nodeFs from 'node:fs';
import { Readable } from 'node:stream';
import nodePath from 'node:path';
import { S3Client, ListBucketsCommand, ListObjectsV2Command, PutObjectCommandInput, GetObjectCommand, ListObjectsV2CommandInput, PutObjectCommand, DeleteObjectsCommand, DeleteObjectCommand, ObjectIdentifier, HeadObjectCommand, ChecksumMode } from "@aws-sdk/client-s3";
import * as crypto from 'node:crypto';
import { Progress, Upload } from '@aws-sdk/lib-storage';
import { Logger, MakeProgress, md5sum } from './utils';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { NodeHttpHandler } from "@smithy/node-http-handler";
import http from 'node:http';
import https from 'node:https';
import { ipcRenderer } from 'electron';
import { trafficMonitor } from './trafficMonitor';
import { captureS3BrowseContext, resolveBrowseKey, stripBrowseKey } from '../../common/storage-workbench/s3-browse-context';
import { performance } from 'node:perf_hooks';

try {
  process.env.AWS_SDK_JS_SUPPRESS_MAINTENANCE_MODE_MESSAGE = '1';
} catch {}

const logger = new Logger("warn");

function logS3(level: 'debug' | 'info' | 'warn' | 'error', message: string, meta?: any) {
  try {
    ipcRenderer.send('app-log', { level, scope: 's3', message, meta });
  } catch {}
}

function getProxyAgent(): { httpAgent?: http.Agent; httpsAgent?: https.Agent } {
  try {
    const { ProxyAgent } = require('proxy-agent');
    return {
      httpAgent: trafficMonitor.instrumentAgent(new ProxyAgent()),
      httpsAgent: trafficMonitor.instrumentAgent(new ProxyAgent()),
    };
  } catch {
    return {
      httpAgent: trafficMonitor.instrumentAgent(new http.Agent({ keepAlive: true })),
      httpsAgent: trafficMonitor.instrumentAgent(new https.Agent({ keepAlive: true })),
    };
  }
}

function inferContentType(filePath: string): string | undefined {
  const ext = nodePath.extname(filePath || '').toLowerCase();
  if (!ext) return undefined;

  const contentTypeMap: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.xhtml': 'application/xhtml+xml',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.wasm': 'application/wasm',
    '.ico': 'image/x-icon',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.avif': 'image/avif',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.gz': 'application/gzip',
    '.tar': 'application/x-tar',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
  };

  return contentTypeMap[ext];
}

export class S3Storage implements Storage {
  name = 'BucketView';
  docUrl = 'https://github.com/minio/minio-js/blob/master/docs/zh_CN/API.md';
  s3Client: S3Client;
  connection: Connection;
  bucket: string;
  pathPrefix: string;

  changeConfig(connection: Connection, proxy?: string): void {
    this.connection = connection;
    this.bucket = connection.bucket || '';
    const rawPrefix = connection.pathPrefix || '';
    this.pathPrefix = rawPrefix.replace(/^\/+|\/+$/g, '');


    const agents = getProxyAgent();
    const endpointUrl = `${connection.useSSL ? 'https' : 'http'}://${connection.endpoint}`;
    logS3('info', `初始化 S3 客户端: ${connection.id}`, {
      endpoint: endpointUrl,
      region: connection.region,
      pathStyle: connection.pathStyle ?? true,
      hasSecret: !!connection.accessKeySecret,
    });
    this.s3Client = new S3Client({
      region: connection.region,
      endpoint: endpointUrl,
      credentials: {
        accessKeyId: connection.accessKeyId,
        secretAccessKey: connection.accessKeySecret,
        sessionToken: undefined,
      },
      forcePathStyle: connection.pathStyle ?? true,
      requestHandler: new NodeHttpHandler({
        connectionTimeout: 10000,
        requestTimeout: 0,
        httpAgent: agents.httpAgent,
        httpsAgent: agents.httpsAgent,
      }),
      logger: logger,
    });

    this.s3Client.middlewareStack.addRelativeTo(
      (next) => async (args) => {
        const request = args.request as any;
        if (request?.method === 'POST' && request?.query?.delete !== undefined && request.body && !request.headers?.['content-md5']) {
          request.headers = request.headers || {};
          request.headers['content-md5'] = crypto.createHash('md5').update(request.body).digest('base64');
        }
        return next(args);
      },
      {
        relation: 'after',
        toMiddleware: 'serializerMiddleware',
        name: 'deleteObjectsContentMd5Middleware',
        override: true,
      }
    );
  }

  setTarget(bucket: string, pathPrefix?: string): void {
    this.bucket = bucket;
    this.pathPrefix = pathPrefix ?? '';
  }

  /** S3 实际 Key：pathPrefix 为空时直接返回 key，否则拼接 */
  private resolveKey(key: string): string {
    if (!this.pathPrefix) return key;
    return key ? `${this.pathPrefix}/${key}` : this.pathPrefix;
  }

  /** 从 S3 返回的 Key 中剥离 pathPrefix（如有） */
  private stripKey(key: string): string {
    if (!this.pathPrefix) return key;
    // key 等于 pathPrefix 本身时，返回空（表示虚拟根目录）
    if (key === this.pathPrefix) return '';
    if (key.startsWith(this.pathPrefix + '/')) return key.slice(this.pathPrefix.length + 1);
    return key;
  }

  async listBuckets(): Promise<string[]> {
    try {
      const command = new ListBucketsCommand({});
      const response = await this.s3Client.send(command);
      return (response.Buckets || []).map(b => b.Name || '');
    } catch (err) {
      console.error('[STORAGE] listBuckets error:', err);
      throw err;
    }
  }

  async getObject(options: TransferObjectOption & { forceOverwrite?: boolean; resumeFrom?: { filePath: string; downloaded: number; total: number } }, cb: ProgressCallback, cancelFunc: CancelFunction): Promise<void> {
    try {
      const { objectName, localPath, forceOverwrite, resumeFrom, partialPath: requestedPartialPath } = options;
      const { bucket } = this;

      if (cancelFunc && cancelFunc()) {
        cb && cb({ status: "cancel", desc: '下载已取消' });
        return;
      }

      const key = this.resolveKey(objectName);
      logS3('info', `发起下载请求 (GetObject): ${bucket}/${key}`, {
        localPath,
        bucket,
        key,
      });

      let stat: any;
      try {
        const headObjectCommand = new HeadObjectCommand({
          Bucket: bucket,
          Key: key,
        });
        stat = await this.s3Client.send(headObjectCommand);
      } catch (headErr: any) {
        const errMsg = headErr?.message || String(headErr);
        console.error(`[STORAGE] HeadObject failed for ${bucket}/${key}:`, headErr);
        logS3('error', `读取文件元数据失败 (HeadObject): ${bucket}/${key}`, {
          error: errMsg,
          code: headErr?.code || headErr?.name,
          status: headErr?.$metadata?.httpStatusCode,
        });
        cb && cb({ status: "error", desc: `读取文件元数据失败: ${errMsg}` });
        return;
      }

      const totalBytes = stat.ContentLength || 0;
      const remoteEtag = stat.ETag;
      const remoteVersionId = (stat as any).VersionId;

      // New downloads use a staging file. Keep accepting an older task's
      // direct target path when it is the only existing resume source.
      let stagingPath = requestedPartialPath || `${localPath}.bucketview.part`;
      if (
        resumeFrom?.filePath &&
        nodeFs.existsSync(resumeFrom.filePath) &&
        resumeFrom.filePath !== stagingPath &&
        !nodeFs.existsSync(stagingPath)
      ) {
        stagingPath = resumeFrom.filePath;
      }

      // ── forceOverwrite: delete existing file to prevent leftover garbage bytes ──
      if (forceOverwrite) {
        try { nodeFs.unlinkSync(localPath); } catch {}
        if (stagingPath !== localPath) {
          try { nodeFs.unlinkSync(stagingPath); } catch {}
        }
      }

      // Determine download offset: resume from partial file if it exists
      let downloadOffset = 0;
      if (!forceOverwrite && nodeFs.existsSync(stagingPath)) {
        const localSize = nodeFs.statSync(stagingPath).size;
        if (localSize > 0 && localSize < totalBytes) {
          // Without a stable validator, a byte-range resume cannot be made
          // safe. Restart from zero instead of silently mixing versions.
          if (!remoteEtag && !remoteVersionId) {
            try { nodeFs.unlinkSync(stagingPath); } catch {}
            downloadOffset = 0;
          } else {
          // Verify partial file boundary integrity: download last 1KB from S3 and compare
          const probeSize = Math.min(localSize, 1024);
          const probeStart = localSize - probeSize;
          try {
            const probeResp = await this.s3Client.send(new GetObjectCommand({
              Bucket: bucket,
              Key: this.resolveKey(objectName),
              Range: `bytes=${probeStart}-${localSize - 1}`,
              ...(remoteVersionId ? { VersionId: remoteVersionId } : {}),
              ...(!remoteVersionId && remoteEtag ? { IfMatch: remoteEtag } : {}),
            }));
            const probeBody = probeResp.Body as Readable;
            const probeChunks: Buffer[] = [];
            await new Promise<void>((resolve, reject) => {
              probeBody.on('data', (chunk: Buffer) => probeChunks.push(chunk));
              probeBody.on('end', resolve);
              probeBody.on('error', reject);
            });
            const probeRemote = Buffer.concat(probeChunks);
            // Read the same range from the local partial file
            const fd = nodeFs.openSync(stagingPath, 'r');
            const probeLocal = Buffer.alloc(probeSize);
            nodeFs.readSync(fd, probeLocal, 0, probeSize, probeStart);
            nodeFs.closeSync(fd);

            if (probeLocal.equals(probeRemote)) {
              downloadOffset = localSize;
              nodeFs.truncateSync(stagingPath, downloadOffset);
            } else {
              // Boundary data mismatch → partial file is corrupted, delete and start fresh
              console.warn(`[STORAGE] resume boundary mismatch at offset ${probeStart}, deleting partial file and starting fresh`);
              try { nodeFs.unlinkSync(stagingPath); } catch {}
              downloadOffset = 0;
            }
          } catch (e) {
            // Probe failed → can't verify, start fresh to guarantee correctness
            console.warn('[STORAGE] resume boundary probe failed, starting fresh:', e?.message);
            try { nodeFs.unlinkSync(stagingPath); } catch {}
            downloadOffset = 0;
          }
          }
        } else if (localSize >= totalBytes) {
          // A complete-looking staging file still needs a checksum. Since
          // compatible providers may not expose one, redownload safely.
          try { nodeFs.unlinkSync(stagingPath); } catch {}
          downloadOffset = 0;
        } else {
          // localSize == 0 → delete empty file and start fresh
          try { nodeFs.unlinkSync(stagingPath); } catch {}
          downloadOffset = 0;
        }
        // If localSize == 0, fall through to fresh download from offset 0
      }

      // ── Unified S3 SDK download (both fresh and resume) ──
      const makeProgress = new MakeProgress(totalBytes, downloadOffset);
      cb && cb({
        consumedBytes: downloadOffset,
        totalBytes: totalBytes,
        percentage: makeProgress.get(downloadOffset).percentage,
        speed: "",
        remaining: "",
        status: "running",
      });

      // Build GetObjectCommand with Range header for resume, or without for fresh
      const getCmdParams: any = {
        Bucket: bucket,
        Key: this.resolveKey(objectName),
      };
      if (remoteVersionId) getCmdParams.VersionId = remoteVersionId;
      else if (remoteEtag) getCmdParams.IfMatch = remoteEtag;
      if (downloadOffset > 0) {
        getCmdParams.Range = `bytes=${downloadOffset}-`;
      }

      // Retry logic: up to 3 retries with exponential backoff on transient errors
      const maxRetries = 3;
      let lastError: any = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) {
          const delay = Math.min(1000 * Math.pow(2, attempt - 1), 30000);
          await new Promise(r => setTimeout(r, delay));
          // Re-check cancel before retrying
          if (cancelFunc && cancelFunc()) {
            cb && cb({ status: "cancel", desc: '下载已取消' });
            return;
          }
        }

        try {
          const resp = await this.s3Client.send(new GetObjectCommand(getCmdParams));
          const body = resp.Body as Readable;

          if (downloadOffset > 0) {
            const expectedLength = totalBytes - downloadOffset;
            const contentRange = String((resp as any).ContentRange || '');
            const expectedPrefix = `bytes ${downloadOffset}-`;
            if (!contentRange.startsWith(expectedPrefix) || (resp.ContentLength !== undefined && resp.ContentLength !== expectedLength)) {
              throw new Error(`续传响应范围无效：${contentRange || '缺少 Content-Range'}`);
            }
          }

          // WriteStream: append mode for resume, overwrite for fresh
          const writeFlags = downloadOffset > 0 ? 'r+' : 'w';
          const writeStart = downloadOffset > 0 ? downloadOffset : undefined;
          const writeStream = nodeFs.createWriteStream(stagingPath, {
            flags: writeFlags,
            start: writeStart,
          });

          let bytesWritten = 0;
          let lastEmitTime = 0;
          let cancelled = false;
          let cancelReported = false;
          const reportCancel = () => {
            if (cancelReported) return;
            cancelReported = true;
            cb && cb({ status: "cancel", desc: '下载已取消' });
          };
          let settled = false;
          lastError = null;

          await new Promise<void>((resolve, reject) => {
            const settle = (fn: 'resolve' | 'reject', arg?: any) => {
              if (settled) return;
              settled = true;
              if (fn === 'resolve') resolve();
              else reject(arg);
            };

            body.on('data', (chunk: Buffer) => {
              if (cancelFunc && cancelFunc()) {
                cancelled = true;
                body.destroy();
                writeStream.end();
                return;
              }
              const ok = writeStream.write(chunk);
              bytesWritten += chunk.length;
              const now = Date.now();
              if (now - lastEmitTime >= 1000) {
                lastEmitTime = now;
                const p = makeProgress.get(downloadOffset + bytesWritten);
                cb && cb({
                  consumedBytes: downloadOffset + bytesWritten,
                  totalBytes: totalBytes,
                  percentage: p.percentage,
                  speed: p.speed,
                  remaining: p.remaining,
                  status: "running",
                });
              }
              if (!ok) {
                body.pause();
                writeStream.once('drain', () => body.resume());
              }
            });
            body.on('end', () => {
              writeStream.end();
            });
            body.on('error', (err) => {
              writeStream.end();
              if (cancelled) {
                reportCancel();
                settle('resolve');
              } else {
                settle('reject', err);
              }
            });
            writeStream.on('error', (err) => {
              if (!cancelled) {
                body.destroy();
                settle('reject', err);
              }
            });
            let finalized = false;
            const finalizeSuccess = () => {
              if (finalized) return;
              finalized = true;
              if (cancelled) {
                reportCancel();
                const actualSize = downloadOffset + bytesWritten;
                try { nodeFs.truncateSync(stagingPath, actualSize); } catch {}
                settle('resolve');
                return;
              }
              // Ensure file is exactly totalBytes
              try { nodeFs.truncateSync(stagingPath, totalBytes); } catch {}
              const finalSize = downloadOffset + bytesWritten;
              if (finalSize >= totalBytes) {
                try {
                  if (stagingPath !== localPath) {
                    try { nodeFs.unlinkSync(localPath); } catch {}
                    // Windows 上部分杀软或系统索引可能在文件刚写完时短暂占用，增加重试
                    let renamed = false;
                    for (let retry = 0; retry < 5; retry++) {
                      try {
                        nodeFs.renameSync(stagingPath, localPath);
                        renamed = true;
                        break;
                      } catch (renameErr: any) {
                        if (retry < 4 && (renameErr?.code === 'EPERM' || renameErr?.code === 'EBUSY' || renameErr?.code === 'EACCES')) {
                          nodeProcess.execFileSync('cmd.exe', ['/c', 'ping -n 1 127.0.0.1 >nul'], { windowsHide: true });
                          continue;
                        }
                        throw renameErr;
                      }
                    }
                    if (!renamed) {
                      nodeFs.renameSync(stagingPath, localPath);
                    }
                  }
                } catch (finalizeError: any) {
                  cb && cb({ status: "error", desc: `下载完成但无法保存文件：${finalizeError?.message || finalizeError}` });
                  settle('resolve');
                  return;
                }
                cb && cb({ status: "success", percentage: 100, remaining: '0s' });
              } else {
                cb && cb({ status: "error", desc: `下载不完整：${finalSize}/${totalBytes} 字节` });
              }
              settle('resolve');
            };

            writeStream.on('close', finalizeSuccess);
            writeStream.on('finish', () => {
              // Wait for 'close' event so underlying file descriptor is released.
              // If writeStream is already closed (synchronously), execute finalizeSuccess.
              if (writeStream.closed) {
                finalizeSuccess();
              }
            });
          });

          // Download completed successfully or cancelled — no need to retry
          return;
        } catch (err: any) {
          lastError = err;
          const status = err?.$metadata?.httpStatusCode;
          logS3('warn', `下载流获取异常 (Attempt ${attempt + 1}/${maxRetries + 1}): ${bucket}/${objectName}`, {
            error: err?.message || String(err),
            httpStatus: status,
          });
          if (status === 403 || status === 404 || status === 416) {
            // Auth/range error: don't retry
            break;
          }
          if (/续传响应范围无效/.test(err?.message || '')) break;
          console.warn(`[STORAGE] download attempt ${attempt + 1} failed:`, err?.message);
        }
      }

      // All retries exhausted
      if (cancelFunc && cancelFunc()) cb && cb({ status: "cancel", desc: '下载已取消' });
      else {
        const errorDesc = lastError?.message || String(lastError) || '下载失败';
        console.error(`[STORAGE] getObject all retries failed for ${bucket}/${options.objectName}:`, lastError);
        logS3('error', `下载彻底失败: ${bucket}/${options.objectName}`, { error: errorDesc });
        cb && cb({ status: "error", desc: errorDesc });
      }
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      console.error('[STORAGE] getObject top-level catch error:', err);
      logS3('error', `下载顶层捕获异常: ${err?.message || String(err)}`, { objectName: options.objectName });
      if (cancelFunc && cancelFunc()) cb && cb({ status: "cancel", desc: '下载已取消' });
      else cb && cb({ status: "error", desc: errMsg });
    }
  }

  async putObject(options: TransferObjectOption, cb: ProgressCallback, cancelFunc: CancelFunction): Promise<void> {
    try {
      const { objectName, localPath } = options;
      const { bucket = '' } = this;
      if (cancelFunc && cancelFunc()) {
        cb && cb({ status: "cancel", desc: '上传已取消' });
        return;
      }
      const stat = nodeFs.statSync(localPath);
      const makeProgress = new MakeProgress(stat.size)

      cb && cb({
        consumedBytes: 0,
        totalBytes: stat.size,
        percentage: "0",
        speed: "",
        remaining: "",
        status: "running",
      });

      const fileStream = nodeFs.createReadStream(localPath);
      const readableStream = Readable.from(fileStream);

      // const md5Hash = await md5sum(localPath);
      const uploadParams: PutObjectCommandInput = {
        Bucket: bucket,
        Key: this.resolveKey(objectName),
        Body: readableStream,
        ContentType: inferContentType(objectName || localPath),
        ChecksumAlgorithm: "CRC32C",
        // ContentMD5: md5Hash
      };

      let partSize = stat.size / 1024 / 1024 / 9999 > 10 ? Math.ceil(stat.size / 9999) : 10 * 1024 * 1024;
      const upload = new Upload({
        client: this.s3Client,
        params: uploadParams,
        leavePartsOnError: false,
        queueSize: 4,
        partSize: partSize,
      });

      upload.on("httpUploadProgress", (progress: Progress) => {
        const p = makeProgress.get(progress.loaded || 0);
        cb && cb({
          consumedBytes: progress.loaded || 0,
          totalBytes: stat.size,
          percentage: p.percentage,
          speed: p.speed,
          remaining: p.remaining,
          status: "running",
        })
        if (cancelFunc && cancelFunc()) {
          void upload.abort().catch(() => undefined)
        }
      })

      await upload.done()
      // Upload.done() is successful even when a compatible provider does not
      // return Location (and for single-part uploads). Treat resolution as
      // the success signal instead of depending on an optional response field.
      cb && cb({
        status: "success",
        percentage: 100,
        remaining: '0s',
        filesize: stat.size,
      })
    } catch (err) {
      console.log('[STORAGE] pub object api, ' + err);
      if (cancelFunc && cancelFunc()) {
        cb && cb({ status: "cancel", desc: '上传已取消' });
      } else {
        cb && cb({
          status: "error",
          desc: err.message as string
        });
      }
    }
  }



  async listObjects(prefix: string, nextContinuationToken: string | null, options?: ListObjectsOptions): Promise<ListObjectsResponse> {
    const requestId = crypto.randomUUID();
    const startedAt = performance.now();
    const connectionAlias = this.connection?.id
      ? crypto.createHash('sha256').update(this.connection.id).digest('hex').slice(0, 12)
      : 'unknown';
    const locationAlias = crypto.createHash('sha256')
      .update(`${options?.target?.bucket || this.bucket || ''}\u0000${prefix}`)
      .digest('hex').slice(0, 12);
    logS3('debug', 'browse.request.started', {
      requestId, connectionAlias, locationAlias,
      pageSize: options?.pageSize ?? (options?.target ? 200 : 1000),
      explicitTarget: !!options?.target,
    });
    try {
      const context = captureS3BrowseContext(this.connection, this, options);
      const client = this.s3Client;
      if (nextContinuationToken === null) return { success: false, objectInfos: [], desc: "没有更多内容了" };
      if (!context.bucket && !prefix) {
        const response = await client.send(new ListBucketsCommand(context.explicit ? {
          MaxBuckets: context.pageSize, ContinuationToken: nextContinuationToken || undefined,
        } : {}), options?.abortSignal ? { abortSignal: options.abortSignal } : undefined);
        if (context.explicit && response.ContinuationToken && response.ContinuationToken === nextContinuationToken) throw new Error("BROWSE_INCOMPLETE_PAGE");
        const buckets = (response.Buckets || []).map(bucket => bucket.Name || '').filter(Boolean);
        if (context.explicit && buckets.length > context.pageSize) throw new Error("BROWSE_PAGE_LIMIT_EXCEEDED");
        const result = { success: true as const, objectInfos: buckets.map(bucket => ({ name: bucket, objectName: bucket, type: 'directory' as const })),
          nextContinuationToken: context.explicit ? response.ContinuationToken || null : null };
        logS3('debug', 'browse.request.completed', {
          requestId, connectionAlias, locationAlias, durationMs: Math.round(performance.now() - startedAt),
          itemCount: result.objectInfos.length, hasMore: !!result.nextContinuationToken,
        });
        return result;
      }
      const effectivePrefix = resolveBrowseKey(context, prefix);
      const input: ListObjectsV2CommandInput = { Bucket: context.bucket, MaxKeys: context.pageSize, Delimiter: "/" };
      if (effectivePrefix.length) input.Prefix = effectivePrefix.endsWith('/') ? effectivePrefix : effectivePrefix + '/';
      if (nextContinuationToken.length) input.ContinuationToken = nextContinuationToken;
      const response = await client.send(new ListObjectsV2Command(input), options?.abortSignal ? { abortSignal: options.abortSignal } : undefined);
      if (context.explicit && (response.Contents?.length || 0) + (response.CommonPrefixes?.length || 0) > context.pageSize) {
        throw new Error("BROWSE_PAGE_LIMIT_EXCEEDED");
      }
      if (context.explicit && ((response.IsTruncated && !response.NextContinuationToken) ||
        (response.NextContinuationToken && response.NextContinuationToken === nextContinuationToken))) throw new Error("BROWSE_INCOMPLETE_PAGE");
      const result: ListObjectsResponse = { success: true, objectInfos: [], nextContinuationToken: response.NextContinuationToken || null };
      for (const item of response.Contents || []) {
        if (context.explicit && (!item.Key || !item.Key.startsWith(input.Prefix || ""))) throw new Error("BROWSE_INVALID_PAGE");
        if (item.Key?.endsWith('/')) continue;
        const objectName = stripBrowseKey(context, item.Key || '');
        result.objectInfos.push({ name: nodePath.basename(objectName), objectName, lastModified: item.LastModified, size: item.Size });
      }
      for (const item of response.CommonPrefixes || []) {
        if (context.explicit && (!item.Prefix || !item.Prefix.startsWith(input.Prefix || "") || !item.Prefix.endsWith("/"))) throw new Error("BROWSE_INVALID_PAGE");
        const objectName = stripBrowseKey(context, item.Prefix || '');
        result.objectInfos.push({ name: nodePath.basename(objectName), objectName, type: 'directory' });
      }
      logS3('debug', 'browse.request.completed', {
        requestId, connectionAlias, locationAlias, durationMs: Math.round(performance.now() - startedAt),
        itemCount: result.objectInfos.length, hasMore: !!result.nextContinuationToken,
      });
      return result;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const aborted = options?.abortSignal?.aborted || (error instanceof Error && error.name === 'AbortError') || /abort/i.test(message);
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      const httpStatusCode = (error as any)?.$metadata?.httpStatusCode;
      logS3(aborted ? 'debug' : 'warn', aborted ? 'browse.request.canceled' : 'browse.request.failed', {
        requestId, connectionAlias, locationAlias, durationMs: Math.round(performance.now() - startedAt),
        errorName, httpStatusCode: Number.isInteger(httpStatusCode) ? httpStatusCode : undefined,
      });
      return { success: false, objectInfos: [], desc: aborted ? 'aborted' : message };
    }
  }

  async deleteObject(objectNames: string[]): Promise<DeleteObjectResponse> {
    try {
      const { bucket = '' } = this;

      const objectsToDelete: ObjectIdentifier[] = []
      for (let index = 0; index < objectNames.length; index++) {
        const key = objectNames[index];
        if (key.endsWith("/")) {
          const resp = await this.deleteDirectory(key);
          if (!resp.success) {
            return resp;
          }
          continue;
        }
        objectsToDelete.push({ Key: this.resolveKey(key) })
      }

      for (let index = 0; index < objectsToDelete.length; index += 1000) {
        const objects = objectsToDelete.slice(index, index + 1000);
        if (objects.length === 0) continue;
        const deleteObjectsCommand = new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: objects,
            Quiet: true,
          },
        });
        await this.s3Client.send(deleteObjectsCommand);
      }
      return { success: true };
    } catch (err) {
      return { success: false, desc: err.message };
    }
  }

  async deleteDirectory(prefix: string): Promise<DeleteObjectResponse> {
    try {
      const { bucket = '' } = this;

      const command = new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: this.resolveKey(prefix),
      });
      const response = await this.s3Client.send(command);
      const objects = (response.Contents || []).map(({ Key }) => ({ Key })).filter(({ Key }) => Boolean(Key)) as ObjectIdentifier[];

      for (let index = 0; index < objects.length; index += 1000) {
        const deleteCommand = new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: objects.slice(index, index + 1000),
            Quiet: true,
          },
        });
        await this.s3Client.send(deleteCommand);
      }

      if (response.IsTruncated) {
        await this.deleteDirectory(prefix);
      }
      return { success: true };
    } catch (err) {
      return { success: false, desc: err.message };
    }
  }

  async signObject(objectName: string): Promise<SignObjectResponse> {
    try {
      const { bucket = '' } = this;
      const key = this.resolveKey(objectName);
      const contentType = inferContentType(objectName);
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentType: contentType,
      });
      const signedUrl = await getSignedUrl(this.s3Client, command, {
        expiresIn: 24 * 3600,
      });
      return { success: true, url: signedUrl };
    } catch (err) {
      return { success: false, desc: err.message };
    }
  }

  async createDirectory(prefix: string): Promise<CreateDirectoryResponse> {
    try {
      const { bucket = '' } = this;
      const putObjectCommand = new PutObjectCommand({
        Bucket: bucket,
        Key: `${this.resolveKey(prefix)}__XLDIR__`,
        Body: Buffer.from(''),
      });
      const response = await this.s3Client.send(putObjectCommand)
      return { success: true };
    } catch (err) {
      return { success: false, desc: err.message };
    }
  }

  async headObject(objectName: string): Promise<HeadObjectResponse> {
    try {
      const { bucket = '' } = this;
      const command = new HeadObjectCommand({
        Bucket: bucket,
        Key: this.resolveKey(objectName),
      });
      const resp = await this.s3Client.send(command);
      return {
        exists: true,
        size: resp.ContentLength,
        etag: resp.ETag,
        checksumCRC32C: resp.ChecksumCRC32C,
        lastModified: resp.LastModified,
      };
    } catch (err: any) {
      if (err.$metadata?.httpStatusCode === 404 || err.Code === 'NotFound' || err.name === 'NotFound') {
        return { exists: false };
      }
      return { exists: false, desc: err.message };
    }
  }
}
