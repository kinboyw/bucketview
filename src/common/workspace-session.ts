import type { DirectoryNodeState } from "./directory-navigation";

export type EndpointRef =
  | Readonly<{ kind: "connection"; connectionId: string }>
  | Readonly<{ kind: "local"; nodeId: string }>
  | Readonly<{ kind: "localRoot"; rootId: string }>;

export interface SourceTab {
  readonly tabId: string;
  readonly paneId: string;
  readonly endpointRef: EndpointRef;
  readonly label: string;
}

export interface PaneSession<BrowserState> {
  readonly paneId: string;
  readonly workspaceId: string;
  readonly endpointRef: EndpointRef;
  browserState: BrowserState | null;
  expandedNodeIds: Set<string>;
  treeHidden: boolean;
  treeRevision: number;
  treeRootNodeId: string | null;
  treeNodes: Map<string, DirectoryNodeState>;
  listGeneration: number;
}

export interface PaneListRequest {
  readonly workspaceId: string;
  readonly paneId: string;
  readonly generation: number;
}

export class WorkspaceSession<BrowserState = unknown> {
  readonly workspaceId: string;
  sourceTabs: SourceTab[] = [];
  activeSourceTabId: string | null = null;
  targetPaneId: string | null = null;
  layoutMode: "single" | "dual" = "single";
  focusedSide: "source" | "target" = "source";
  operationRevision = 0;
  panes: Record<string, PaneSession<BrowserState>> = {};

  constructor(private readonly createId: () => string = () => crypto.randomUUID()) {
    this.workspaceId = this.createId();
  }

  get activeSourceTab(): SourceTab | undefined {
    return this.sourceTabs.find(tab => tab.tabId === this.activeSourceTabId);
  }

  get activeSourcePane(): PaneSession<BrowserState> | undefined {
    const paneId = this.activeSourceTab?.paneId;
    return paneId ? this.panes[paneId] : undefined;
  }

  openSourceTab(endpointRef: EndpointRef, label: string): SourceTab {
    const pane = this.createPane(endpointRef);
    const tab = Object.freeze({ tabId: this.createId(), paneId: pane.paneId, endpointRef: pane.endpointRef, label });
    this.sourceTabs.push(tab);
    this.activateSourceTab(tab.tabId);
    return tab;
  }

  activateSourceTab(tabId: string): boolean {
    if (!this.sourceTabs.some(tab => tab.tabId === tabId)) return false;
    if (this.activeSourceTabId === tabId) return true;
    this.invalidateSource();
    this.activeSourceTabId = tabId;
    this.activationOrder = [...this.activationOrder.filter(id => id !== tabId), tabId];
    return true;
  }

  closeSourceTab(tabId: string): void {
    const index = this.sourceTabs.findIndex(tab => tab.tabId === tabId);
    if (index < 0) return;
    const [tab] = this.sourceTabs.splice(index, 1);
    delete this.panes[tab.paneId];
    this.activationOrder = this.activationOrder.filter(id => id !== tabId);
    if (this.activeSourceTabId === tabId) {
      this.activeSourceTabId = this.sourceTabs[index]?.tabId ?? this.sourceTabs[index - 1]?.tabId ?? null;
      if (this.activeSourceTabId) {
        this.activationOrder = [...this.activationOrder.filter(id => id !== this.activeSourceTabId), this.activeSourceTabId];
      }
      this.operationRevision += 1;
    }
  }

  closeConnection(connectionId: string): void {
    for (const tab of [...this.sourceTabs]) {
      if (tab.endpointRef.kind === "connection" && tab.endpointRef.connectionId === connectionId) {
        this.closeSourceTab(tab.tabId);
      }
    }
    const target = this.targetPaneId ? this.panes[this.targetPaneId] : undefined;
    if (target?.endpointRef.kind === "connection" && target.endpointRef.connectionId === connectionId) this.closeTarget();
  }

  closeLocalRoot(rootId: string): void {
    for (const tab of [...this.sourceTabs]) {
      if (tab.endpointRef.kind === "localRoot" && tab.endpointRef.rootId === rootId) {
        this.closeSourceTab(tab.tabId);
      }
    }
    const target = this.targetPaneId ? this.panes[this.targetPaneId] : undefined;
    if (target?.endpointRef.kind === "localRoot" && target.endpointRef.rootId === rootId) this.closeTarget();
  }

  setTarget(endpointRef: EndpointRef): PaneSession<BrowserState> {
    this.closeTarget();
    const pane = this.createPane(endpointRef);
    this.targetPaneId = pane.paneId;
    this.layoutMode = "dual";
    this.operationRevision += 1;
    return pane;
  }

  closeTarget(): void {
    if (!this.targetPaneId) return;
    delete this.panes[this.targetPaneId];
    this.targetPaneId = null;
    this.layoutMode = "single";
    this.focusedSide = "source";
    this.operationRevision += 1;
  }

  beginListRequest(paneId: string): PaneListRequest {
    const pane = this.panes[paneId];
    if (!pane) throw new Error("PANE_CLOSED");
    pane.listGeneration += 1;
    return Object.freeze({ workspaceId: this.workspaceId, paneId, generation: pane.listGeneration });
  }

  acceptsListRequest(request: PaneListRequest): boolean {
    return request.workspaceId === this.workspaceId
      && this.panes[request.paneId]?.listGeneration === request.generation;
  }

  findSourceTabForConnection(connectionId: string): SourceTab | undefined {
    for (const tabId of [...this.activationOrder].reverse()) {
      const tab = this.sourceTabs.find(candidate => candidate.tabId === tabId);
      if (tab?.endpointRef.kind === "connection" && tab.endpointRef.connectionId === connectionId) return tab;
    }
    return undefined;
  }

  findSourceTabForLocalRoot(rootId: string): SourceTab | undefined {
    for (const tabId of [...this.activationOrder].reverse()) {
      const tab = this.sourceTabs.find(candidate => candidate.tabId === tabId);
      if (tab?.endpointRef.kind === "localRoot" && tab.endpointRef.rootId === rootId) return tab;
    }
    return undefined;
  }

  private activationOrder: string[] = [];

  private createPane(endpointRef: EndpointRef): PaneSession<BrowserState> {
    const pane: PaneSession<BrowserState> = {
      paneId: this.createId(),
      workspaceId: this.workspaceId,
      endpointRef: Object.freeze({ ...endpointRef }),
      browserState: null,
      expandedNodeIds: new Set(),
      treeHidden: false,
      treeRevision: 0,
      treeRootNodeId: null,
      treeNodes: new Map(),
      listGeneration: 0,
    };
    this.panes[pane.paneId] = pane;
    return pane;
  }

  private invalidateSource(): void {
    if (this.activeSourcePane) this.activeSourcePane.listGeneration += 1;
    this.operationRevision += 1;
  }
}
