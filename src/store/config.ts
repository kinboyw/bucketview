import { defineStore } from "pinia";
import { useWorkspaceStore } from "./workspace";
import { Connection, MountTarget, LegacyStorageConfig } from "../../electron/preload/types";

export const defaultStorage = "minio";

const defaultConnection: Connection = {
  id: "",
  endpoint: "",
  accessKeyId: "",
  accessKeySecret: "",
  region: "",
  group: "",
};

/** 从旧版存储配置迁移到 Connection + MountTarget */
export function migrateLegacyStorageConfigToConnections(configs: LegacyStorageConfig[]): { connections: Connection[], mountTargets: MountTarget[] } {
  const connections: Connection[] = [];
  const mountTargets: MountTarget[] = [];
  for (const config of configs) {
    connections.push({
      id: config.bucket,
      endpoint: config.endpoint,
      accessKeyId: config.accessKeyId,
      accessKeySecret: config.accessKeySecret,
      region: config.region,
      useSSL: config.useSSL,
      pathStyle: config.pathStyle,
      bucket: config.bucket,
      enabled: config.enabled ?? true,
      group: "",
    });
    mountTargets.push({
      id: config.bucket,
      connectionId: config.bucket,
      bucket: config.bucket,
      pathPrefix: "",
      mountPoint: config.mountPoint,
      cacheDirectory: config.cacheDirectory,
      enabled: config.enabled ?? true,
    });
  }
  return { connections, mountTargets };
}

export const useConfigStore = defineStore('config', {
  state: () => ({
    connections: [] as Connection[],
    mountTargets: [] as MountTarget[],
    defaultTargetId: "",
    // 迁移标记
    _migrated: false,
  }),
  getters: {
    activeConnectionId(): string {
      const endpoint = useWorkspaceStore().session.activeSourceTab?.endpointRef;
      return endpoint?.kind === "connection" ? endpoint.connectionId : "";
    },
    activeTabConnectionIds(): string[] {
      return useWorkspaceStore().session.sourceTabs.flatMap(tab =>
        tab.endpointRef.kind === "connection" ? [tab.endpointRef.connectionId] : []
      );
    },
    /** 当前激活的 Connection */
    activeConnection(): Connection | undefined {
      return this.connections.find(c => c.id === this.activeConnectionId);
    },
    /** 通过 id 找 Connection */
    getConnectionById(): (id: string) => Connection | undefined {
      return (id: string) => this.connections.find(c => c.id === id);
    },
    /** 所有启用的 Connection */
    enabledConnections(): Connection[] {
      return this.connections.filter(c => c.enabled !== false);
    },
    /** 所有启用的 MountTarget */
    enabledTargets(): MountTarget[] {
      return this.mountTargets.filter(t => t.enabled !== false);
    },
    /** 某个 connection 下的所有 MountTarget */
    targetsByConnectionId(): (connectionId: string) => MountTarget[] {
      return (connectionId: string) => this.mountTargets.filter(t => t.connectionId === connectionId);
    },
    /** 某个 connection 下的已启用 MountTarget */
    enabledTargetsByConnectionId(): (connectionId: string) => MountTarget[] {
      return (connectionId: string) => this.mountTargets.filter(t => t.connectionId === connectionId && t.enabled !== false);
    },
    /** 通过 id 找 MountTarget */
    getTargetById(): (id: string) => MountTarget | undefined {
      return (id: string) => this.mountTargets.find(t => t.id === id);
    },
    /** 通过 targetId 找所属 Connection */
    getConnectionByTargetId(): (targetId: string) => Connection | undefined {
      return (targetId: string) => {
        const target = this.mountTargets.find(t => t.id === targetId);
        return target ? this.connections.find(c => c.id === target.connectionId) : undefined;
      };
    },
  },
  actions: {
    addConnection(connection: Connection): void {
      if (connection.id.length === 0) return;
      const index = this.connections.findIndex(c => c.id === connection.id);
      if (index === -1) {
        this.connections.push(connection);
      } else {
        this.connections[index] = connection;
      }
      this.connections = [...this.connections];
    },
    removeConnection(connectionId: string): void {
      this.connections = this.connections.filter(c => c.id !== connectionId);
      // 同时删除该 connection 下的所有挂载目标
      this.mountTargets = this.mountTargets.filter(t => t.connectionId !== connectionId);
      this.closeTab(connectionId);
    },
    addMountTarget(target: MountTarget): void {
      if (target.id.length === 0) return;
      const idx = this.mountTargets.findIndex(t => t.id === target.id);
      if (idx === -1) {
        this.mountTargets.push(target);
      } else {
        this.mountTargets[idx] = target;
      }
      this.mountTargets = [...this.mountTargets];
    },
    removeMountTarget(targetId: string): void {
      this.mountTargets = this.mountTargets.filter(t => t.id !== targetId);
    },
    setActiveConnection(connectionId: string): void {
      this.openTab(connectionId);
    },
    openTab(connectionId: string): void {
      if (!this.connections.some(conn => conn.id === connectionId && conn.enabled !== false)) return;
      const workspace = useWorkspaceStore().session;
      const active = workspace.activeSourceTab;
      if (active?.endpointRef.kind === "connection" && active.endpointRef.connectionId === connectionId) return;
      const existing = workspace.findSourceTabForConnection(connectionId);
      if (existing) workspace.activateSourceTab(existing.tabId);
      else this.openNewTab(connectionId);
    },
    openNewTab(connectionId: string): void {
      if (!this.connections.some(conn => conn.id === connectionId && conn.enabled !== false)) return;
      useWorkspaceStore().session.openSourceTab({ kind: "connection", connectionId }, connectionId);
    },
    closeTab(connectionId: string): void {
      useWorkspaceStore().session.closeConnection(connectionId);
    },
    setDefaultTarget(targetId: string): void {
      this.defaultTargetId = targetId;
    },
    /** 首次加载旧格式数据时自动迁移 */
    migrateFromOldFormat(configs: LegacyStorageConfig[], _activeBucket: string, defaultBucket: string): void {
      if (this._migrated) return;
      const result = migrateLegacyStorageConfigToConnections(configs);
      this.connections = result.connections;
      this.mountTargets = result.mountTargets;
      this.defaultTargetId = defaultBucket;
      this._migrated = true;
    },
  },
  persist: {
    key: 'config',
    pick: ['connections', 'mountTargets', 'defaultTargetId', '_migrated'],
    storage: localStorage,
    serializer: {
      serialize(value) {
        try {
          const g = globalThis as any;
          const native = (window as any).native as { encryptSecret?: (v: string) => string } | undefined;
          // Runtime deep-link sessions must never be written to localStorage.

          const sourceConnections = Array.isArray((value as any)?.connections)
            ? (value as any).connections as Connection[]
            : [];
          const persistentConnections = sourceConnections.some((conn) => conn?.temporary === true)
            ? sourceConnections.filter((conn) => conn?.temporary !== true)
            : sourceConnections;
          const connections = persistentConnections;
          let encryptedConnections = g.__bvEncryptedConnections;
          if (connections !== g.__bvConnectionsRef || !encryptedConnections || connections.length !== encryptedConnections.length) {
            const cloneConnections = JSON.parse(JSON.stringify(connections || []));
            if (Array.isArray(cloneConnections) && native?.encryptSecret) {
              encryptedConnections = cloneConnections.map((conn: any) => ({
                ...conn,
                accessKeySecret: conn.accessKeySecret ? (native.encryptSecret?.(conn.accessKeySecret) ?? '') : '',
              }));
            } else {
              // Fail closed: strip unencrypted secrets if safeStorage bridge is unavailable.
              encryptedConnections = cloneConnections.map((conn: any) => ({
                ...conn,
                accessKeySecret: typeof conn.accessKeySecret === 'string' && conn.accessKeySecret.startsWith('enc:v1:')
                  ? conn.accessKeySecret
                  : '',
              }));
            }
            g.__bvConnectionsRef = connections;
            g.__bvEncryptedConnections = encryptedConnections;
          }
          return JSON.stringify({
            ...value,
            connections: encryptedConnections,
          });
        } catch {
          const fallback = value as any;
          const connections = Array.isArray(fallback?.connections)
            ? fallback.connections
                .filter((conn: Connection) => conn?.temporary !== true)
                .map((conn: Connection) => ({
                  ...conn,
                  accessKeySecret: typeof conn.accessKeySecret === 'string' && conn.accessKeySecret.startsWith('enc:v1:')
                    ? conn.accessKeySecret
                    : '',
                }))
            : [];
          return JSON.stringify({
            ...fallback,
            connections,
          });
        }
      },
      deserialize(value) {
        try {
          const native = (window as any).native as { decryptSecret?: (v: string) => string } | undefined;
          const parsed = JSON.parse(value);
          if (Array.isArray(parsed.connections) && native?.decryptSecret) {
            parsed.connections = parsed.connections.map((conn: any) => ({
              ...conn,
              accessKeySecret: native.decryptSecret?.(conn.accessKeySecret || '') || conn.accessKeySecret,
            }));
          }
          delete parsed.activeConnectionId;
          delete parsed.activeTabConnectionIds;
          return parsed;
        } catch {
          const parsed = JSON.parse(value);
          delete parsed.activeConnectionId;
          delete parsed.activeTabConnectionIds;
          return parsed;
        }
      },
    },
    afterHydrate: (ctx) => {
      const store = ctx.store as ReturnType<typeof useConfigStore>;
      // Ensure in-memory secrets are plaintext even if hydrate raced ahead of preload.
      try {
        const native = (window as any).native as { decryptSecret?: (v: string) => string } | undefined;
        if (native?.decryptSecret && Array.isArray(store.connections)) {
          store.connections = store.connections.map((conn) => ({
            ...conn,
            accessKeySecret: native.decryptSecret?.(conn.accessKeySecret || '') || conn.accessKeySecret,
          }));
        }
      } catch {}
      if (store.connections.length === 0) {
        const raw = localStorage.getItem('config');
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed.configs && Array.isArray(parsed.configs) && !parsed._migrated) {
              store.migrateFromOldFormat(
                parsed.configs,
                parsed.activeBucket || "",
                parsed.defaultBucket || ""
              );
            }
          } catch {}
        }
      }
      // Re-persist to encrypt any legacy plaintext secrets already in localStorage.
      try {
        (store as any).$persist?.();
      } catch {}
    },
  },
});

// 导出旧模型的 defaultConfig 以便迁移参考（后续可删除）
export const defaultConfig: LegacyStorageConfig = { endpoint: "", region: "", bucket: "", accessKeyId: "", accessKeySecret: "", enabled: true };
