export interface DirectoryLocation {
  readonly bucket: string;
  readonly prefix: string;
}

export interface DirectoryEntry {
  readonly label: string;
  readonly location: DirectoryLocation;
}

export interface DirectoryNodeState extends DirectoryEntry {
  readonly nodeId: string;
  readonly parentNodeId: string | null;
  generation: number;
  status: "idle" | "loading" | "ready" | "partial" | "error";
  childNodeIds: string[];
  cursor: string | null;
  retryCursor: string | null;
  errorCode: string | null;
}

export interface DirectoryTreeState {
  readonly workspaceId: string;
  readonly paneId: string;
  treeRevision: number;
  treeRootNodeId: string | null;
  treeNodes: Map<string, DirectoryNodeState>;
  expandedNodeIds: Set<string>;
}

export interface DirectoryRequest {
  readonly workspaceId: string;
  readonly paneId: string;
  readonly treeRevision: number;
  readonly nodeId: string;
  readonly generation: number;
  readonly cursor: string | null;
}

export interface DirectoryPage {
  entries: DirectoryEntry[];
  nextCursor: string | null;
}

export interface DirectoryRow {
  key: string;
  nodeId: string;
  depth: number;
  kind: "node" | "loading" | "more" | "error" | "empty";
}

export interface DirectoryViewRow extends DirectoryRow {
  label: string;
  expanded: boolean;
  selected: boolean;
  errorCode: string | null;
}

export const DIRECTORY_PAGE_SIZE = 200;
export const DIRECTORY_CACHE_LIMIT = 1000;
export const DIRECTORY_DOM_LIMIT = 200;

export const directoryNodeId = (location: DirectoryLocation): string => JSON.stringify([location.bucket, location.prefix]);

const createNode = (entry: DirectoryEntry, parentNodeId: string | null): DirectoryNodeState => ({
  nodeId: directoryNodeId(entry.location), parentNodeId, label: entry.label,
  location: { ...entry.location }, generation: 0, status: "idle", childNodeIds: [],
  cursor: null, retryCursor: null, errorCode: null,
});

export function resetDirectoryTree(tree: DirectoryTreeState): void {
  tree.treeRevision += 1;
  tree.treeRootNodeId = null;
  tree.treeNodes.clear();
  tree.expandedNodeIds.clear();
}

export function setDirectoryRoot(tree: DirectoryTreeState, entry: DirectoryEntry): DirectoryNodeState {
  const nodeId = directoryNodeId(entry.location);
  if (tree.treeRootNodeId === nodeId && tree.treeNodes.has(nodeId)) return tree.treeNodes.get(nodeId)!;
  resetDirectoryTree(tree);
  const root = createNode(entry, null);
  tree.treeRootNodeId = root.nodeId;
  tree.treeNodes.set(root.nodeId, root);
  tree.expandedNodeIds.add(root.nodeId);
  return root;
}

export function beginDirectoryRequest(tree: DirectoryTreeState, nodeId: string, cursor: string | null): DirectoryRequest {
  const node = tree.treeNodes.get(nodeId);
  if (!node) throw new Error("DIRECTORY_NODE_CLOSED");
  node.generation += 1;
  node.status = "loading";
  node.errorCode = null;
  node.retryCursor = cursor;
  return Object.freeze({ workspaceId: tree.workspaceId, paneId: tree.paneId,
    treeRevision: tree.treeRevision, nodeId, generation: node.generation, cursor });
}

export function acceptsDirectoryRequest(tree: DirectoryTreeState, request: DirectoryRequest): boolean {
  return request.workspaceId === tree.workspaceId && request.paneId === tree.paneId
    && request.treeRevision === tree.treeRevision
    && tree.treeNodes.get(request.nodeId)?.generation === request.generation;
}

export function failDirectoryRequest(tree: DirectoryTreeState, request: DirectoryRequest, errorCode: string): boolean {
  if (!acceptsDirectoryRequest(tree, request)) return false;
  const node = tree.treeNodes.get(request.nodeId)!;
  node.status = "error";
  node.errorCode = errorCode;
  return true;
}

export function cancelDirectoryRequests(tree: DirectoryTreeState): void {
  for (const node of tree.treeNodes.values()) {
    if (node.status !== "loading") continue;
    node.generation += 1;
    node.status = "error";
    node.errorCode = "REQUEST_CANCELLED";
  }
}

function isDirectChild(parent: DirectoryLocation, child: DirectoryLocation): boolean {
  if (!parent.bucket) return !!child.bucket && child.prefix === "";
  if (parent.bucket !== child.bucket || !child.prefix.startsWith(parent.prefix)) return false;
  const relative = child.prefix.slice(parent.prefix.length);
  return relative.endsWith("/") && !relative.slice(0, -1).includes("/");
}

function removeDescendants(tree: DirectoryTreeState, node: DirectoryNodeState): void {
  const pending = [...node.childNodeIds];
  while (pending.length) {
    const nodeId = pending.pop()!;
    const child = tree.treeNodes.get(nodeId);
    if (!child) continue;
    pending.push(...child.childNodeIds);
    tree.treeNodes.delete(nodeId);
    tree.expandedNodeIds.delete(nodeId);
  }
  node.childNodeIds = [];
  node.cursor = null;
  node.retryCursor = null;
  node.status = "idle";
  node.errorCode = null;
  node.generation += 1;
}

function protectAncestors(tree: DirectoryTreeState, nodeId: string | null, protectedIds: Set<string>): void {
  while (nodeId && !protectedIds.has(nodeId)) {
    protectedIds.add(nodeId);
    nodeId = tree.treeNodes.get(nodeId)?.parentNodeId ?? null;
  }
}

export function applyDirectoryPage(tree: DirectoryTreeState, request: DirectoryRequest, page: DirectoryPage, selectedNodeId?: string): boolean {
  if (!acceptsDirectoryRequest(tree, request)) return false;
  const node = tree.treeNodes.get(request.nodeId)!;
  if (page.entries.length > 500 || (page.nextCursor !== null && (typeof page.nextCursor !== "string" || !page.nextCursor || page.nextCursor === request.cursor))) {
    failDirectoryRequest(tree, request, "INVALID_DIRECTORY_PAGE");
    return false;
  }
  const incoming = new Map<string, DirectoryEntry>();
  for (const entry of page.entries) {
    const nodeId = directoryNodeId(entry.location);
    const existing = tree.treeNodes.get(nodeId);
    if (!isDirectChild(node.location, entry.location) || nodeId === node.nodeId || (existing && existing.parentNodeId !== node.nodeId)) {
      failDirectoryRequest(tree, request, "INVALID_DIRECTORY_PAGE");
      return false;
    }
    incoming.set(nodeId, entry);
  }
  const newCount = [...incoming.keys()].filter(nodeId => !tree.treeNodes.has(nodeId)).length;
  const protectedIds = new Set<string>();
  protectAncestors(tree, request.nodeId, protectedIds);
  protectAncestors(tree, selectedNodeId ?? null, protectedIds);
  for (const nodeId of tree.expandedNodeIds) protectAncestors(tree, nodeId, protectedIds);
  for (const candidate of tree.treeNodes.values()) {
    if (candidate.status === "loading") protectAncestors(tree, candidate.nodeId, protectedIds);
  }
  for (const candidate of [...tree.treeNodes.values()]) {
    if (tree.treeNodes.size + newCount <= DIRECTORY_CACHE_LIMIT) break;
    if (!tree.treeNodes.has(candidate.nodeId) || protectedIds.has(candidate.nodeId) || tree.expandedNodeIds.has(candidate.nodeId)) continue;
    removeDescendants(tree, candidate);
  }
  if (tree.treeNodes.size + newCount > DIRECTORY_CACHE_LIMIT) {
    failDirectoryRequest(tree, request, "TREE_CACHE_LIMIT");
    return false;
  }
  if (request.cursor === null) {
    for (const oldId of node.childNodeIds) {
      if (incoming.has(oldId)) continue;
      const old = tree.treeNodes.get(oldId);
      if (old) removeDescendants(tree, old);
      tree.treeNodes.delete(oldId);
      tree.expandedNodeIds.delete(oldId);
    }
    node.childNodeIds = [];
  }
  for (const [nodeId, entry] of incoming) {
    if (!tree.treeNodes.has(nodeId)) tree.treeNodes.set(nodeId, createNode(entry, node.nodeId));
    if (!node.childNodeIds.includes(nodeId)) node.childNodeIds.push(nodeId);
  }
  node.cursor = page.nextCursor;
  node.status = page.nextCursor === null ? "ready" : "partial";
  node.errorCode = null;
  return true;
}

export async function revealDirectoryLocation(
  tree: DirectoryTreeState,
  location: DirectoryLocation,
  load: (nodeId: string, cursor: string | null) => Promise<void>,
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  const revision = tree.treeRevision;
  const current = () => tree.treeRevision === revision && isCurrent();
  let parent = tree.treeRootNodeId ? tree.treeNodes.get(tree.treeRootNodeId) : undefined;
  if (!parent || (parent.location.bucket && parent.location.bucket !== location.bucket)) return false;
  const locations: DirectoryLocation[] = [];
  if (!parent.location.bucket && location.bucket) locations.push({ bucket: location.bucket, prefix: "" });
  for (let index = 0; index < location.prefix.length; index += 1) {
    if (location.prefix[index] === "/") locations.push({ bucket: location.bucket, prefix: location.prefix.slice(0, index + 1) });
  }
  for (const childLocation of locations) {
    if (!current()) return false;
    tree.expandedNodeIds.add(parent.nodeId);
    const childId = directoryNodeId(childLocation);
    const attempted = new Set<string | null>();
    while (!tree.treeNodes.has(childId)) {
      if (!current() || (parent.status === "error" && parent.errorCode !== "REQUEST_CANCELLED")) return false;
      const cursor = parent.status === "idle" ? null : parent.status === "partial" ? parent.cursor : parent.retryCursor;
      if (parent.status === "ready" || attempted.has(cursor)) return false;
      attempted.add(cursor);
      await load(parent.nodeId, cursor);
      if (!current()) return false;
      parent = tree.treeNodes.get(parent.nodeId);
      if (!parent) return false;
    }
    parent = tree.treeNodes.get(childId)!;
  }
  return current() && parent.nodeId === directoryNodeId(location);
}

export function directoryRows(tree: DirectoryTreeState): DirectoryRow[] {
  if (!tree.treeRootNodeId) return [];
  const result: DirectoryRow[] = [];
  const pending = [{ nodeId: tree.treeRootNodeId, depth: 0, kind: "node" as DirectoryRow["kind"] }];
  while (pending.length) {
    const row = pending.pop()!;
    const node = tree.treeNodes.get(row.nodeId);
    if (!node) continue;
    result.push({ ...row, key: row.kind + ":" + row.nodeId });
    if (row.kind !== "node" || !tree.expandedNodeIds.has(row.nodeId)) continue;
    let status: DirectoryRow["kind"] | null = null;
    if (node.status === "loading") status = "loading";
    else if (node.status === "error") status = "error";
    else if (node.cursor) status = "more";
    else if (node.status === "ready" && !node.childNodeIds.length) status = "empty";
    if (status) pending.push({ nodeId: node.nodeId, depth: row.depth + 1, kind: status });
    for (const childId of [...node.childNodeIds].reverse()) pending.push({ nodeId: childId, depth: row.depth + 1, kind: "node" });
  }
  return result;
}
