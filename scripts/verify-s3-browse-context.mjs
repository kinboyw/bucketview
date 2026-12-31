import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import vm from "node:vm"
import ts from "typescript"

const require = createRequire(import.meta.url)
const diagnosticEvents = []
const compile = source => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
} }).outputText
function load(source, dependencies) {
  const module = { exports: {} }
  vm.runInNewContext(compile(source), { module, exports: module.exports, Error, Buffer, console,
    process: { env: {} }, setTimeout, clearTimeout,
    require: specifier => Object.hasOwn(dependencies, specifier) ? dependencies[specifier] : require(specifier),
  }, { timeout: 3000 })
  return module.exports
}
const helpers = load(await readFile(new URL("../electron/common/storage-workbench/s3-browse-context.ts", import.meta.url), "utf8"), {})
const { S3Storage } = load(await readFile(new URL("../electron/preload/storage/s3.ts", import.meta.url), "utf8"), {
  "../../common/storage-workbench/s3-browse-context": helpers,
  "./utils": { Logger: class {}, MakeProgress() {}, md5sum() {} },
  electron: { ipcRenderer: { send(channel, payload) { if (channel === "app-log") diagnosticEvents.push(payload) } } }, "./trafficMonitor": { trafficMonitor: {} },
})
const connection = { id: "A", bucket: "bucket-a", pathPrefix: "scope-a" }
const target = { connectionId: "A", bucket: "bucket-a", pathPrefix: "scope-a" }
const createStorage = (send, config = connection) => Object.assign(Object.create(S3Storage.prototype), {
  connection: { ...config }, bucket: "wrong-live-bucket", pathPrefix: "wrong-live-prefix", s3Client: { send },
})
let checks = 0
const run = async (name, check) => { await check(); checks += 1; console.log("PASS " + name) }

await run("context copies target and does not retain mutable caller references", () => {
  const mutable = { ...target }; const context = helpers.captureS3BrowseContext(connection, {}, { target: mutable })
  mutable.pathPrefix = "changed"; assert.equal(context.pathPrefix, "scope-a"); assert.ok(Object.isFrozen(context))
})
await run("invalid connection scope and page sizes cause no SDK calls", async () => {
  let calls = 0; const storage = createStorage(() => { calls += 1; return {} })
  for (const options of [{ target: { ...target, connectionId: "B" } }, { target: { ...target, bucket: "outside" } },
    { target: { ...target, pathPrefix: "outside" } }, { target, pageSize: 501 }, { target, pageSize: 0 }, { target, pageSize: 1.5 }]) {
    assert.equal((await storage.listObjects("", "", options)).success, false)
  }
  assert.equal(calls, 0)
})
await run("explicit request uses fixed bucket prefix and default 200-row page", async () => {
  let input; const storage = createStorage(async command => { input = command.input; return {} })
  assert.equal((await storage.listObjects("dir", "", { target })).success, true)
  assert.equal(input.Bucket, "bucket-a"); assert.equal(input.Prefix, "scope-a/dir/"); assert.equal(input.MaxKeys, 200)
  assert.equal(storage.bucket, "wrong-live-bucket"); assert.equal(storage.pathPrefix, "wrong-live-prefix")
})
await run("late SDK response uses the captured client and prefix after connection switch", async () => {
  let resolve; const storage = createStorage(() => new Promise(done => { resolve = done }))
  const pending = storage.listObjects("dir", "", { target })
  storage.setTarget("other", "other-prefix"); storage.connection = { id: "B" }
  storage.s3Client = { send: () => { throw new Error("new client must not be used") } }
  resolve({ Contents: [{ Key: "scope-a/dir/old.txt", Size: 1 }], CommonPrefixes: [{ Prefix: "scope-a/dir/child/" }] })
  const result = await pending; assert.equal(result.success, true)
  assert.equal(result.objectInfos[0].objectName, "dir/old.txt"); assert.equal(result.objectInfos[1].objectName, "dir/child/")
})
await run("concurrent bucket reads do not mutate the live target", async () => {
  const resolves = new Map(); const storage = createStorage(command => new Promise(resolve => resolves.set(command.input.Bucket, resolve)), { id: "A" })
  const first = storage.listObjects("", "", { target: { connectionId: "A", bucket: "first", pathPrefix: "" } })
  const second = storage.listObjects("", "", { target: { connectionId: "A", bucket: "second", pathPrefix: "" } })
  resolves.get("second")({ Contents: [{ Key: "second.txt" }] }); resolves.get("first")({ Contents: [{ Key: "first.txt" }] })
  assert.equal((await first).objectInfos[0].objectName, "first.txt"); assert.equal((await second).objectInfos[0].objectName, "second.txt")
  assert.equal(storage.bucket, "wrong-live-bucket")
})
await run("legacy requests also snapshot response prefix without changing page size", async () => {
  let resolve, input; const storage = createStorage(command => { input = command.input; return new Promise(done => { resolve = done }) })
  storage.setTarget("legacy", "legacy-prefix")
  const pending = storage.listObjects("", "")
  storage.setTarget("new", "new-prefix"); resolve({ Contents: [{ Key: "legacy-prefix/file.txt" }] })
  assert.equal((await pending).objectInfos[0].objectName, "file.txt"); assert.equal(input.MaxKeys, 1000)
})
await run("same-name file and virtual directory remain separate entries", async () => {
  const storage = createStorage(async () => ({ Contents: [{ Key: "scope-a/item" }], CommonPrefixes: [{ Prefix: "scope-a/item/" }] }))
  const result = await storage.listObjects("", "", { target })
  assert.equal(result.objectInfos.length, 2); assert.notEqual(result.objectInfos[0].type, result.objectInfos[1].type)
})
await run("bucket listing uses explicit page size and continuation", async () => {
  let input; const storage = createStorage(async command => { input = command.input; return { Buckets: [{ Name: "bucket-one" }], ContinuationToken: "b-next" } }, { id: "A" })
  const result = await storage.listObjects("", "b-start", { target: { connectionId: "A", bucket: "", pathPrefix: "" } })
  assert.equal(input.MaxBuckets, 200); assert.equal(input.ContinuationToken, "b-start")
  assert.equal(result.nextContinuationToken, "b-next"); assert.equal(result.objectInfos[0].type, "directory")
})
await run("provider overflow truncation and out-of-prefix keys fail instead of reporting empty", async () => {
  for (const response of [{ Contents: Array.from({ length: 201 }, () => ({ Key: "scope-a/item" })) },
    { IsTruncated: true }, { NextContinuationToken: "same" }, { Contents: [{ Key: "outside/item" }] }]) {
    const result = await createStorage(async () => response).listObjects("", "same", { target })
    assert.equal(result.success, false); assert.ok(result.desc)
  }
})
await run("abort is an error result and not a successful empty page", async () => {
  const error = new Error("cancelled"); error.name = "AbortError"
  const result = await createStorage(async () => { throw error }).listObjects("", "", { target })
  assert.equal(result.success, false); assert.equal(result.desc, "aborted")
})
await run("raw repeated slash keys remain unchanged", async () => {
  let input; const storage = createStorage(async command => { input = command.input; return { Contents: [{ Key: "scope-a/dir//literal*?.txt" }] } })
  const result = await storage.listObjects("dir/", "", { target })
  assert.equal(input.Prefix, "scope-a/dir/"); assert.equal(result.objectInfos[0].objectName, "dir//literal*?.txt")
})
await run("browse diagnostics correlate results without logging raw storage paths", async () => {
  diagnosticEvents.length = 0
  const storage = createStorage(async () => ({ Contents: [{ Key: "scope-a/private/secret-name.txt" }] }))
  const result = await storage.listObjects("private", "", { target })
  assert.equal(result.success, true)
  const started = diagnosticEvents.find(event => event.message === "browse.request.started")
  const completed = diagnosticEvents.find(event => event.message === "browse.request.completed")
  assert.ok(started?.meta?.requestId)
  assert.equal(completed?.meta?.requestId, started.meta.requestId)
  assert.equal(completed?.meta?.itemCount, 1)
  assert.equal(JSON.stringify(diagnosticEvents).includes("private"), false)
  assert.equal(JSON.stringify(diagnosticEvents).includes("secret-name.txt"), false)
  assert.equal(JSON.stringify(diagnosticEvents).includes("bucket-a"), false)
})
await run("handled browse failures emit a correlated failure without the raw error", async () => {
  diagnosticEvents.length = 0
  const result = await createStorage(async () => { throw new Error("failure containing private path") }).listObjects("private", "", { target })
  assert.equal(result.success, false)
  const failure = diagnosticEvents.find(event => event.message === "browse.request.failed")
  assert.ok(failure?.meta?.requestId)
  assert.equal(failure.meta.errorName, "Error")
  assert.equal(JSON.stringify(diagnosticEvents).includes("private"), false)
})
console.log("S3 browse context: " + checks + " checks passed with SDK stubs. No credentials, network or trusted main-process context were used.")
