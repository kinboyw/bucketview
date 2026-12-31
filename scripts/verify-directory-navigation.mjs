import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const filename = fileURLToPath(new URL("../src/common/directory-navigation.ts", import.meta.url))
const program = ts.createProgram([filename], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, strict: true, skipLibCheck: true, noEmit: true })
const diagnostics = ts.getPreEmitDiagnostics(program)
assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => process.cwd(), getCanonicalFileName: name => name, getNewLine: () => "\n",
}))
const compiled = ts.transpileModule(await readFile(filename, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
const { setDirectoryRoot, directoryNodeId, beginDirectoryRequest, applyDirectoryPage, failDirectoryRequest,
  acceptsDirectoryRequest, resetDirectoryTree, cancelDirectoryRequests, directoryRows, revealDirectoryLocation, DIRECTORY_CACHE_LIMIT } =
  await import("data:text/javascript;base64," + Buffer.from(compiled.outputText).toString("base64"))
let sequence = 0
const createTree = (bucket = "bucket") => {
  const tree = { workspaceId: "window-1", paneId: "pane-" + ++sequence, treeRevision: 0,
    treeRootNodeId: null, treeNodes: new Map(), expandedNodeIds: new Set(), listGeneration: 7 }
  setDirectoryRoot(tree, { label: bucket || "Buckets", location: { bucket, prefix: "" } })
  return tree
}
const entry = (prefix, bucket = "bucket") => ({ label: prefix, location: { bucket, prefix } })
const page = (tree, nodeId, entries, nextCursor = null, cursor = null, selectedNodeId) =>
  applyDirectoryPage(tree, beginDirectoryRequest(tree, nodeId, cursor), { entries, nextCursor }, selectedNodeId)
const rootPage = (tree, entries, nextCursor = null, cursor = null) => page(tree, tree.treeRootNodeId, entries, nextCursor, cursor)
const identity = prefix => directoryNodeId(entry(prefix).location)
let checks = 0
const run = (name, check) => { check(); checks += 1; console.log("PASS " + name) }

run("root reuse preserves cached branches and expansion", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/")]); const revision = tree.treeRevision
  setDirectoryRoot(tree, { label: "bucket", location: { bucket: "bucket", prefix: "" } })
  assert.equal(tree.treeRevision, revision); assert.equal(tree.treeNodes.size, 2)
})
run("branch request does not invalidate file list or sibling", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/"), entry("beta/")])
  beginDirectoryRequest(tree, identity("alpha/"), null)
  assert.equal(tree.treeNodes.get(identity("beta/")).generation, 0); assert.equal(tree.listGeneration, 7)
})
run("new branch generation rejects old response", () => {
  const tree = createTree(); const old = beginDirectoryRequest(tree, tree.treeRootNodeId, null)
  const current = beginDirectoryRequest(tree, tree.treeRootNodeId, null)
  assert.equal(applyDirectoryPage(tree, old, { entries: [entry("old/")], nextCursor: null }), false)
  assert.equal(applyDirectoryPage(tree, current, { entries: [entry("new/")], nextCursor: null }), true)
})
run("cross-pane and cross-window responses are rejected", () => {
  const tree = createTree(); const request = beginDirectoryRequest(tree, tree.treeRootNodeId, null)
  assert.equal(acceptsDirectoryRequest(createTree(), request), false)
  assert.equal(acceptsDirectoryRequest({ ...tree, workspaceId: "window-2" }, request), false)
})
run("reset cannot revive an old request for the recreated root", () => {
  const tree = createTree(); const request = beginDirectoryRequest(tree, tree.treeRootNodeId, null)
  resetDirectoryTree(tree); setDirectoryRoot(tree, { label: "bucket", location: { bucket: "bucket", prefix: "" } })
  assert.equal(acceptsDirectoryRequest(tree, request), false)
})
run("partial empty response is not an empty directory", () => {
  const tree = createTree(); rootPage(tree, [], "page-2")
  assert.equal(directoryRows(tree).some(row => row.kind === "empty"), false)
  assert.equal(directoryRows(tree).at(-1).kind, "more")
})
run("only complete empty response shows no subdirectories", () => {
  const tree = createTree(); rootPage(tree, []); assert.equal(directoryRows(tree).at(-1).kind, "empty")
})
run("failure preserves rows and retry cursor", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/")], "page-2")
  failDirectoryRequest(tree, beginDirectoryRequest(tree, tree.treeRootNodeId, "page-2"), "READ_FAILED")
  const node = tree.treeNodes.get(tree.treeRootNodeId)
  assert.equal(node.childNodeIds.length, 1); assert.equal(node.retryCursor, "page-2")
  assert.equal(directoryRows(tree).at(-1).kind, "error")
})
run("next page appends unique identities", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/")], "page-2")
  rootPage(tree, [entry("alpha/"), entry("beta/")], null, "page-2")
  assert.equal(tree.treeNodes.get(tree.treeRootNodeId).childNodeIds.length, 2)
})
run("nonadvancing cursor and oversized page preserve cache", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/")], "same")
  assert.equal(rootPage(tree, [], "same", "same"), false)
  assert.equal(rootPage(tree, Array.from({ length: 501 }, (_, index) => entry(index + "/"))), false)
  assert.equal(tree.treeNodes.size, 2)
})
run("cross-bucket and nondirect children are rejected", () => {
  const tree = createTree(); assert.equal(rootPage(tree, [entry("alpha/", "outside")]), false)
  assert.equal(rootPage(tree, [entry("alpha/nested/")]), false); assert.equal(tree.treeNodes.size, 1)
})
run("virtual root preserves distinct bucket identities", () => {
  const tree = createTree(""); rootPage(tree, [entry("", "first"), entry("", "second")]); assert.equal(tree.treeNodes.size, 3)
})
run("raw repeated slashes are not normalized together", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/")]); page(tree, identity("alpha/"), [entry("alpha//")])
  assert.ok(tree.treeNodes.has(identity("alpha//"))); assert.notEqual(identity("alpha/"), identity("alpha//"))
})
run("unmount cancellation rejects late response and exposes retry", () => {
  const tree = createTree(); const request = beginDirectoryRequest(tree, tree.treeRootNodeId, null)
  cancelDirectoryRequests(tree); assert.equal(acceptsDirectoryRequest(tree, request), false)
  assert.equal(directoryRows(tree).at(-1).kind, "error")
})
run("cache eviction protects selected subtree and discards folded descendants", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/"), entry("beta/")], "root-next")
  page(tree, identity("alpha/"), Array.from({ length: 400 }, (_, index) => entry("alpha/" + index + "/")))
  page(tree, identity("beta/"), Array.from({ length: 400 }, (_, index) => entry("beta/" + index + "/")))
  const selected = identity("alpha/0/")
  page(tree, tree.treeRootNodeId, Array.from({ length: 200 }, (_, index) => entry("new-" + index + "/")), null, "root-next", selected)
  assert.ok(tree.treeNodes.size <= DIRECTORY_CACHE_LIMIT); assert.ok(tree.treeNodes.has(selected))
  assert.equal(tree.treeNodes.get(identity("beta/")).status, "idle")
})
run("fully expanded cache refuses overflow without truncating old rows", () => {
  const tree = createTree(); rootPage(tree, Array.from({ length: 500 }, (_, index) => entry(index + "/")), "next")
  for (const nodeId of tree.treeNodes.keys()) tree.expandedNodeIds.add(nodeId)
  assert.equal(rootPage(tree, Array.from({ length: 500 }, (_, index) => entry("next-" + index + "/")), null, "next"), false)
  assert.equal(tree.treeNodes.size, 501); assert.equal(tree.treeNodes.get(tree.treeRootNodeId).errorCode, "TREE_CACHE_LIMIT")
})
const runAsync = async (name, check) => { await check(); checks += 1; console.log("PASS " + name) }
run("folded parent cannot evict an expanded descendant", () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/"), entry("beta/"), entry("gamma/")], "next")
  for (const parent of ["alpha", "beta", "gamma"]) {
    page(tree, identity(parent + "/"), Array.from({ length: 250 }, (_, index) => entry(parent + "/" + index + "/")))
  }
  tree.expandedNodeIds.add(identity("alpha/0/"))
  page(tree, tree.treeRootNodeId, Array.from({ length: 300 }, (_, index) => entry("new-" + index + "/")), null, "next")
  assert.ok(tree.treeNodes.has(identity("alpha/0/")))
  assert.equal(tree.treeNodes.get(identity("alpha/")).childNodeIds.length, 250)
  assert.ok(tree.treeNodes.size <= DIRECTORY_CACHE_LIMIT)
})
await runAsync("complete missing ancestor stops without a repeated request", async () => {
  const tree = createTree(); rootPage(tree, [entry("other/")]); let calls = 0
  assert.equal(await revealDirectoryLocation(tree, entry("missing/").location, async () => { calls += 1 }), false)
  assert.equal(calls, 0)
})
await runAsync("deep navigation loads missing ancestor branches in order", async () => {
  const tree = createTree(); const loaded = []
  const found = await revealDirectoryLocation(tree, entry("alpha/nested/").location, async (nodeId, cursor) => {
    loaded.push(nodeId)
    page(tree, nodeId, [entry(nodeId === tree.treeRootNodeId ? "alpha/" : "alpha/nested/")], null, cursor)
  })
  assert.equal(found, true); assert.deepEqual(loaded, [identity(""), identity("alpha/")])
  assert.ok(tree.expandedNodeIds.has(identity("alpha/")))
  assert.equal(tree.expandedNodeIds.has(identity("alpha/nested/")), false)
})
await runAsync("deep navigation finds ancestors on later pages", async () => {
  const tree = createTree(); rootPage(tree, [entry("other/")], "next"); const cursors = []
  assert.equal(await revealDirectoryLocation(tree, entry("alpha/").location, async (nodeId, cursor) => {
    cursors.push(cursor); page(tree, nodeId, [entry("alpha/")], null, cursor)
  }), true)
  assert.deepEqual(cursors, ["next"])
})
await runAsync("virtual root reveals bucket before nested path", async () => {
  const tree = createTree(""); const loaded = []
  assert.equal(await revealDirectoryLocation(tree, entry("alpha/").location, async (nodeId, cursor) => {
    loaded.push(nodeId); page(tree, nodeId, [nodeId === tree.treeRootNodeId ? entry("") : entry("alpha/")], null, cursor)
  }), true)
  assert.deepEqual(loaded, [directoryNodeId({ bucket: "", prefix: "" }), identity("")])
})
await runAsync("failed ancestor is not treated as empty or retried automatically", async () => {
  const tree = createTree(); let calls = 0
  assert.equal(await revealDirectoryLocation(tree, entry("alpha/").location, async (nodeId, cursor) => {
    calls += 1; failDirectoryRequest(tree, beginDirectoryRequest(tree, nodeId, cursor), "ACCESS_DENIED")
  }), false)
  assert.equal(calls, 1); assert.equal(directoryRows(tree).at(-1).kind, "error")
})
await runAsync("location change stops further ancestor loads", async () => {
  const tree = createTree(); let current = true; let calls = 0
  assert.equal(await revealDirectoryLocation(tree, entry("alpha/nested/").location, async (nodeId, cursor) => {
    calls += 1; page(tree, nodeId, [entry("alpha/")], null, cursor); current = false
  }, () => current), false)
  assert.equal(calls, 1); assert.equal(tree.expandedNodeIds.has(identity("alpha/")), false)
})
await runAsync("connection revision stops an old reveal sequence", async () => {
  const tree = createTree(); let calls = 0
  assert.equal(await revealDirectoryLocation(tree, entry("alpha/nested/").location, async () => {
    calls += 1; resetDirectoryTree(tree); setDirectoryRoot(tree, entry(""))
  }), false)
  assert.equal(calls, 1); assert.equal(tree.treeNodes.size, 1)
})
await runAsync("deep navigation preserves repeated slash identities", async () => {
  const tree = createTree(); rootPage(tree, [entry("alpha/")])
  assert.equal(await revealDirectoryLocation(tree, entry("alpha//").location, async (nodeId, cursor) => {
    page(tree, nodeId, [entry("alpha//")], null, cursor)
  }), true)
  assert.ok(tree.treeNodes.has(identity("alpha//")))
})
console.log("Directory navigation: " + checks + " checks passed. No storage network or main-process authorization was tested.")
