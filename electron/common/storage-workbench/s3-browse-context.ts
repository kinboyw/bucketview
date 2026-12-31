import type { Connection, ListObjectsOptions } from "../../preload/types";

export interface S3BrowseContext {
  readonly connectionId: string;
  readonly bucket: string;
  readonly pathPrefix: string;
  readonly pageSize: number;
  readonly explicit: boolean;
}

export function captureS3BrowseContext(connection: Pick<Connection, "id" | "bucket" | "pathPrefix">,
  current: { bucket: string; pathPrefix: string }, options?: ListObjectsOptions): S3BrowseContext {
  const target = options?.target;
  if (target && (typeof target.connectionId !== "string" || typeof target.bucket !== "string" || typeof target.pathPrefix !== "string")) {
    throw new Error("INVALID_BROWSE_CONTEXT");
  }
  if (target && target.connectionId !== connection.id) throw new Error("BROWSE_CONNECTION_CHANGED");
  if (target && (connection.bucket
    ? target.bucket !== connection.bucket || target.pathPrefix !== (connection.pathPrefix || "")
    : target.pathPrefix !== "")) throw new Error("BROWSE_SCOPE_CHANGED");
  const pageSize = options?.pageSize ?? (target ? 200 : 1000);
  if (options?.pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500)) {
    throw new Error("INVALID_BROWSE_PAGE_SIZE");
  }
  return Object.freeze({ connectionId: connection.id, bucket: target?.bucket ?? current.bucket,
    pathPrefix: target?.pathPrefix ?? current.pathPrefix, pageSize, explicit: !!target });
}

export function resolveBrowseKey(context: S3BrowseContext, key: string): string {
  return context.pathPrefix ? (key ? context.pathPrefix + "/" + key : context.pathPrefix) : key;
}

export function stripBrowseKey(context: S3BrowseContext, key: string): string {
  if (!context.pathPrefix) return key;
  if (key === context.pathPrefix) return "";
  return key.startsWith(context.pathPrefix + "/") ? key.slice(context.pathPrefix.length + 1) : key;
}
