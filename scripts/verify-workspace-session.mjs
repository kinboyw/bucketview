import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { createPinia, setActivePinia } from "pinia"
import piniaPluginPersistedstate from "pinia-plugin-persistedstate"

const filename = fileURLToPath(new URL("../src/common/workspace-session.ts", import.meta.url))
const program = ts.createProgram([filename], {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, strict: true, skipLibCheck: true, noEmit: true,
})
const diagnostics = ts.getPreEmitDiagnostics(program)
if (diagnostics.length) {
  throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => process.cwd(), getCanonicalFileName: name => name, getNewLine: () => "\n",
  }))
}

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText).toString("base64")}`
const workspaceUrl = moduleUrl(await readFile(filename, "utf8"))
const { WorkspaceSession } = await import(workspaceUrl)
let sequence = 0
const createWorkspace = () => new WorkspaceSession(() => `session-${++sequence}`)
const source = { kind: "connection", connectionId: "A" }
const workspace = createWorkspace()
const first = workspace.openSourceTab(source, "A1")
const second = workspace.openSourceTab(source, "A2")
let checks = 0
const run = (name, check) => { check(); checks += 1; console.log(`PASS ${name}`) }

run("same connection has distinct tab and pane identities", () => {
  assert.notEqual(first.tabId, second.tabId)
  assert.notEqual(first.paneId, second.paneId)
  assert.equal(workspace.sourceTabs.length, 2)
})
const firstPane = workspace.panes[first.paneId]
const secondPane = workspace.panes[second.paneId]
firstPane.browserState = { path: "one/", history: ["one/"], filter: "first", selection: ["one.txt"] }
secondPane.browserState = { path: "two/", history: ["two/"], filter: "second", selection: ["two.txt"] }
firstPane.expandedNodeIds.add("one")
firstPane.treeHidden = true
run("path, history, filter, selection and tree are independent", () => {
  workspace.activateSourceTab(first.tabId)
  assert.equal(workspace.activeSourcePane.browserState.path, "one/")
  workspace.activateSourceTab(second.tabId)
  assert.equal(workspace.activeSourcePane.browserState.path, "two/")
  assert.deepEqual(secondPane.browserState.selection, ["two.txt"])
  assert.equal(secondPane.expandedNodeIds.size, 0)
  assert.equal(secondPane.treeHidden, false)
})
const target = workspace.setTarget(source)
target.browserState = { path: "target/", history: ["target/"], filter: "target", selection: ["target.txt"] }
target.expandedNodeIds.add("target")
target.treeHidden = true
const targetBefore = structuredClone(target)
run("right focus cannot turn a top tab into a target selector", () => {
  workspace.focusedSide = "target"
  workspace.activateSourceTab(first.tabId)
  assert.equal(workspace.activeSourceTabId, first.tabId)
  assert.equal(workspace.targetPaneId, target.paneId)
  assert.deepEqual(target, targetBefore)
})
run("source change invalidates operation revision but not target request", () => {
  const revision = workspace.operationRevision
  const request = workspace.beginListRequest(target.paneId)
  workspace.activateSourceTab(second.tabId)
  assert.ok(workspace.operationRevision > revision)
  assert.equal(workspace.acceptsListRequest(request), true)
})
run("late A1 response is rejected after selecting A2", () => {
  workspace.activateSourceTab(first.tabId)
  const request = workspace.beginListRequest(first.paneId)
  workspace.activateSourceTab(second.tabId)
  assert.equal(workspace.acceptsListRequest(request), false)
})
run("A1 to A2 to A1 cannot revive an old request", () => {
  workspace.activateSourceTab(first.tabId)
  const request = workspace.beginListRequest(first.paneId)
  workspace.activateSourceTab(second.tabId)
  workspace.activateSourceTab(first.tabId)
  assert.equal(workspace.acceptsListRequest(request), false)
})
run("new request supersedes old directory response", () => {
  const oldRequest = workspace.beginListRequest(first.paneId)
  const newRequest = workspace.beginListRequest(first.paneId)
  assert.equal(workspace.acceptsListRequest(oldRequest), false)
  assert.equal(workspace.acceptsListRequest(newRequest), true)
})
run("invalid tab cannot change the active session", () => {
  assert.equal(workspace.activateSourceTab("missing"), false)
  assert.equal(workspace.activeSourceTabId, first.tabId)
})
run("closing active A1 preserves A2 and target", () => {
  const request = workspace.beginListRequest(first.paneId)
  workspace.closeSourceTab(first.tabId)
  assert.equal(workspace.activeSourceTabId, second.tabId)
  assert.equal(workspace.panes[first.paneId], undefined)
  assert.equal(workspace.acceptsListRequest(request), false)
  assert.deepEqual(secondPane.browserState.history, ["two/"])
  assert.equal(workspace.targetPaneId, target.paneId)
})
run("closing last source leaves no active source and preserves target", () => {
  workspace.closeSourceTab(second.tabId)
  assert.equal(workspace.activeSourcePane, undefined)
  assert.equal(workspace.targetPaneId, target.paneId)
})
run("reopened connection never reuses a closed pane", () => {
  const reopened = workspace.openSourceTab(source, "A3")
  assert.notEqual(reopened.paneId, first.paneId)
  assert.notEqual(reopened.paneId, second.paneId)
})
run("connection removal closes every referring source and target", () => {
  workspace.openSourceTab(source, "A4")
  workspace.closeConnection("A")
  assert.equal(workspace.sourceTabs.length, 0)
  assert.equal(workspace.targetPaneId, null)
  assert.equal(Object.keys(workspace.panes).length, 0)
})
run("new workspace starts empty and rejects previous epoch", () => {
  const old = workspace.openSourceTab(source, "A")
  const request = workspace.beginListRequest(old.paneId)
  const fresh = createWorkspace()
  assert.equal(fresh.sourceTabs.length, 0)
  assert.equal(fresh.targetPaneId, null)
  assert.equal(fresh.acceptsListRequest(request), false)
})

const storeSource = (await readFile(new URL("../src/store/workspace.ts", import.meta.url), "utf8"))
  .replace(JSON.stringify("pinia"), JSON.stringify(import.meta.resolve("pinia")))
  .replace(JSON.stringify("../common/workspace-session"), JSON.stringify(workspaceUrl))
const storeUrl = moduleUrl(storeSource)
const configSource = (await readFile(new URL("../src/store/config.ts", import.meta.url), "utf8"))
  .replace(JSON.stringify("pinia"), JSON.stringify(import.meta.resolve("pinia")))
  .replace(JSON.stringify("lodash"), JSON.stringify(import.meta.resolve("lodash")))
  .replace(JSON.stringify("./workspace"), JSON.stringify(storeUrl))
const previousStorage = globalThis.localStorage
const previousWindow = globalThis.window
const stored = new Map([["config", JSON.stringify({
  connections: [{ id: "A", enabled: true }], mountTargets: [], defaultTargetId: "A", _migrated: true,
  activeConnectionId: "A", activeTabConnectionIds: ["A"],
})], ["task-presets", "saved-preset-fixture"], ["run-records", "saved-run-fixture"]])
globalThis.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) }
globalThis.window = { native: { encryptSecret: secret => `encrypted:${secret}`, decryptSecret: secret => secret } }
try {
  const { useConfigStore } = await import(moduleUrl(configSource))
  const { useWorkspaceStore } = await import(storeUrl)
  const pinia = createPinia()
  pinia.use(piniaPluginPersistedstate)
  let configOptions
  pinia.use(({ options }) => { if (options.persist?.key === "config") configOptions = options })
  pinia.install({ provide() {}, config: { globalProperties: {} } })
  setActivePinia(pinia)
  const config = useConfigStore()
  const session = useWorkspaceStore().session
  run("actual config hydration keeps settings but does not reopen old source tabs", () => {
    assert.equal(config.connections[0].id, "A")
    assert.equal(config.defaultTargetId, "A")
    assert.equal(session.sourceTabs.length, 0)
    assert.equal(config.activeConnectionId, "")
  })
  config.addConnection({ id: "A", enabled: true })
  run("legacy connection entry reuses a tab but explicit new tab duplicates it", () => {
    config.openTab("A")
    const active = session.activeSourceTabId
    config.openTab("A")
    assert.equal(session.activeSourceTabId, active)
    config.openNewTab("A")
    assert.equal(session.sourceTabs.length, 2)
    assert.notEqual(session.activeSourceTabId, active)
    assert.equal(config.activeConnectionId, "A")
  })
  run("connection click selects the most recently active source tab", () => {
    const firstTab = session.sourceTabs[0]
    session.activateSourceTab(firstTab.tabId)
    config.addConnection({ id: "B", enabled: true })
    config.openTab("B")
    config.openTab("A")
    assert.equal(session.activeSourceTabId, firstTab.tabId)
    config.removeConnection("B")
  })
  run("config hydration drops old workspace without removing saved connections", () => {
    const restored = configOptions.persist.serializer.deserialize(JSON.stringify({
      connections: [{ id: "A" }], activeTabConnectionIds: ["A"], activeConnectionId: "A", defaultTargetId: "A",
    }))
    assert.equal(restored.connections[0].id, "A")
    assert.equal(restored.defaultTargetId, "A")
    assert.equal("activeConnectionId" in restored, false)
    assert.equal("activeTabConnectionIds" in restored, false)
    assert.deepEqual(configOptions.persist.pick, ["connections", "mountTargets", "defaultTargetId", "_migrated"])
  })
  run("persisted configuration excludes runtime workspace", () => {
    const picked = Object.fromEntries(configOptions.persist.pick.map(key => [key, config.$state[key]]))
    const saved = JSON.parse(configOptions.persist.serializer.serialize(picked))
    assert.equal("activeConnectionId" in saved, false)
    assert.equal("activeTabConnectionIds" in saved, false)
    assert.equal("session" in saved, false)
    assert.equal(saved.connections[0].id, "A")
  })
  run("fresh Pinia session does not restore workspace or touch unrelated saved records", () => {
    config.$persist()
    const freshPinia = createPinia().use(piniaPluginPersistedstate)
    freshPinia.install({ provide() {}, config: { globalProperties: {} } })
    setActivePinia(freshPinia)
    const restoredConfig = useConfigStore()
    const restoredSession = useWorkspaceStore().session
    assert.equal(restoredConfig.connections[0].id, "A")
    assert.equal(restoredSession.sourceTabs.length, 0)
    assert.equal(restoredSession.targetPaneId, null)
    assert.equal(stored.get("task-presets"), "saved-preset-fixture")
    assert.equal(stored.get("run-records"), "saved-run-fixture")
    setActivePinia(pinia)
  })
  run("deleting connection closes duplicate tabs through config bridge", () => {
    config.removeConnection("A")
    assert.equal(session.sourceTabs.length, 0)
    assert.equal(config.activeConnectionId, "")
  })
} finally {
  if (previousStorage === undefined) delete globalThis.localStorage
  else globalThis.localStorage = previousStorage
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
}
console.log(`Workspace session: ${checks} checks passed. No Electron, network, transfer or restart UI acceptance was performed.`)
