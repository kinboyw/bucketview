import type { Connection, ListObjectsOptions, ListObjectsResponse } from '../types';

interface BrowseClient {
  changeConfig(connection: Connection): void;
  listObjects(prefix: string, cursor: string | null, options: ListObjectsOptions): Promise<ListObjectsResponse>;
  s3Client: { destroy(): void };
}

export class ReadOnlyBrowserSessions {
  private sessions = new Map<string, BrowseClient>();

  constructor(private createClient: () => BrowseClient, private createId: () => string) {}

  open(connection: Connection): string {
    if (this.sessions.size >= 2) throw new Error('BROWSE_SESSION_LIMIT');
    const client = this.createClient();
    try {
      client.changeConfig({ ...connection });
      const sessionId = this.createId();
      this.sessions.set(sessionId, client);
      return sessionId;
    } catch (error) {
      client.s3Client?.destroy();
      throw error;
    }
  }

  close(sessionId: string): void {
    const client = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    client?.s3Client.destroy();
  }

  async list(sessionId: string, prefix: string, cursor: string | null, options: ListObjectsOptions): Promise<ListObjectsResponse> {
    const client = this.sessions.get(sessionId);
    if (!client || !options?.target) throw new Error('BROWSE_SESSION_CLOSED');
    const response = await client.listObjects(prefix, cursor, options);
    if (this.sessions.get(sessionId) !== client) throw new Error('BROWSE_SESSION_CLOSED');
    return response;
  }
}
