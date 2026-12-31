import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const filename = fileURLToPath(new URL('../src/common/file-list-window.ts', import.meta.url))
const program = ts.createProgram([filename], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, strict: true, skipLibCheck: true, noEmit: true })
assert.equal(ts.getPreEmitDiagnostics(program).length, 0)
const compiled = ts.transpileModule(await readFile(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
const { createFileListWindow, beginFilePage, applyFilePage, failFilePage, cancelFilePage, fileListRows, nextFileCursor,
  previousFileCursor, fileEntryKey, fileListViewport, mergeVisibleSelection, FILE_LIST_CACHE_LIMIT, FILE_LIST_CURSOR_LIMIT, FILE_LIST_DOM_LIMIT } =
  await import('data:text/javascript;base64,' + Buffer.from(compiled.outputText).toString('base64'))
const entry = (index, type = 'normal') => ({ objectName: 'item-' + index, type })
const rows = (page, length = 200) => Array.from({ length }, (_, index) => entry(page * 200 + index))
const append = (window, index, nextCursor = 'page-' + (index + 1)) => applyFilePage(window, beginFilePage(window, index ? 'next' : 'reset'), rows(index), nextCursor)
let checks = 0
const run = (name, verify) => { verify(); checks += 1; console.log('PASS ' + name) }

run('default window has no data and does not prove an empty directory', () => {
  const window = createFileListWindow(); assert.equal(window.status, 'idle'); assert.deepEqual(fileListRows(window), [])
})
run('one demand starts exactly one request; repeated demand is ignored while loading', () => {
  const window = createFileListWindow(); assert.ok(beginFilePage(window, 'reset')); assert.equal(beginFilePage(window, 'reset'), null)
})
run('partial empty response keeps its continuation', () => {
  const window = createFileListWindow(); applyFilePage(window, beginFilePage(window, 'reset'), [], 'next')
  assert.equal(window.status, 'partial'); assert.equal(nextFileCursor(window), 'next')
})
run('complete empty response is distinct from failure', () => {
  const window = createFileListWindow(); applyFilePage(window, beginFilePage(window, 'reset'), [], null)
  assert.equal(window.status, 'ready'); assert.equal(beginFilePage(window, 'next'), null)
})
run('more than one thousand rows evicts the oldest page, not the selection reference', () => {
  const window = createFileListWindow(); append(window, 0); const selection = [fileEntryKey(fileListRows(window)[0])]
  for (let index = 1; index < 12; index += 1) append(window, index)
  assert.equal(fileListRows(window).length, FILE_LIST_CACHE_LIMIT)
  assert.equal(window.pages[0].index, 7); assert.equal(selection[0], fileEntryKey(entry(0)))
  assert.equal(fileListRows(window).some(row => fileEntryKey(row) === selection[0]), false)
})
run('previous page can reload an evicted page and evicts the newest page', () => {
  const window = createFileListWindow(); for (let index = 0; index < 6; index += 1) append(window, index)
  assert.equal(previousFileCursor(window).index, 0)
  const request = beginFilePage(window, 'previous'); assert.equal(request.cursor, null)
  assert.equal(applyFilePage(window, request, rows(0), 'page-1'), true)
  assert.deepEqual(window.pages.map(page => page.index), [0, 1, 2, 3, 4]); assert.equal(nextFileCursor(window), 'page-5')
})
run('checkpoints and page count remain bounded for long and empty listings', () => {
  const window = createFileListWindow()
  for (let index = 0; index < 150; index += 1) {
    applyFilePage(window, beginFilePage(window, index ? 'next' : 'reset'), [], 'page-' + (index + 1))
    assert.ok(window.checkpoints.length <= FILE_LIST_CURSOR_LIMIT); assert.ok(window.pages.length <= 5)
  }
})
run('cancel preserves pages and cursor and rejects late response', () => {
  const window = createFileListWindow(); append(window, 0); const request = beginFilePage(window, 'next')
  cancelFilePage(window); assert.equal(window.errorCode, 'REQUEST_CANCELLED'); assert.equal(nextFileCursor(window), 'page-1')
  assert.equal(applyFilePage(window, request, rows(1), null), false); assert.equal(fileListRows(window).length, 200)
})
run('failure retains old rows and retries the same cursor', () => {
  const window = createFileListWindow(); append(window, 0); const request = beginFilePage(window, 'next')
  failFilePage(window, request, 'ACCESS_DENIED'); assert.equal(window.status, 'error'); assert.equal(fileListRows(window).length, 200)
  const retry = beginFilePage(window, window.retryDirection); assert.equal(retry.cursor, request.cursor)
  applyFilePage(window, retry, rows(1), null); assert.equal(window.status, 'ready'); assert.equal(fileListRows(window).length, 400)
})
run('failed refresh preserves cache; successful refresh replaces it', () => {
  const window = createFileListWindow(); append(window, 0); append(window, 1)
  failFilePage(window, beginFilePage(window, 'reset'), 'READ_FAILED'); assert.equal(fileListRows(window).length, 400)
  applyFilePage(window, beginFilePage(window, 'reset'), [entry('fresh')], null)
  assert.equal(fileListRows(window).length, 1); assert.equal(window.checkpoints.length, 1)
})
run('nonadvancing or cyclic cursors preserve the prior cache', () => {
  const window = createFileListWindow(); append(window, 0); append(window, 1)
  assert.equal(applyFilePage(window, beginFilePage(window, 'next'), rows(2), 'page-2'), false)
  assert.equal(applyFilePage(window, beginFilePage(window, 'next'), rows(2), 'page-1'), false)
  assert.equal(fileListRows(window).length, 400)
})
run('oversized and malformed pages are rejected without dropping cached rows', () => {
  const window = createFileListWindow(); append(window, 0)
  assert.equal(applyFilePage(window, beginFilePage(window, 'next'), rows(1, 501), null), false)
  assert.equal(applyFilePage(window, beginFilePage(window, 'next'), [{ objectName: '' }], null), false)
  assert.equal(fileListRows(window).length, 200)
})
run('same-name file and virtual directory have independent identities', () => {
  const window = createFileListWindow(); applyFilePage(window, beginFilePage(window, 'reset'), [entry('same'), entry('same', 'directory')], null)
  assert.equal(fileListRows(window).length, 2); assert.notEqual(fileEntryKey(entry('same')), fileEntryKey(entry('same', 'directory')))
})
run('duplicates inside a page and across cached pages do not duplicate visible rows', () => {
  const window = createFileListWindow(); applyFilePage(window, beginFilePage(window, 'reset'), [entry(0), entry(0)], 'next')
  applyFilePage(window, beginFilePage(window, 'next'), [entry(0), entry(1)], null); assert.equal(fileListRows(window).length, 2)
})
run('separate tabs cannot accept each others request objects', () => {
  const first = createFileListWindow(); const second = createFileListWindow()
  const request = beginFilePage(first, 'reset'); beginFilePage(second, 'reset')
  assert.equal(applyFilePage(second, request, rows(0), null), false)
})
run('virtual viewport leaves room for measurement and spacer rows', () => {
  for (const height of [200, 900, 20000]) for (const scroll of [0, 999, 300000]) {
    const viewport = fileListViewport(1000, scroll, height)
    assert.ok(viewport.end - viewport.start + 3 <= FILE_LIST_DOM_LIMIT)
    assert.equal(viewport.before + viewport.after + (viewport.end - viewport.start) * 36, 36000)
  }
})
run('last virtual row remains reachable and empty viewport has no negative sizes', () => {
  const last = fileListViewport(1000, 36000, 800); assert.equal(last.end, 1000)
  const empty = fileListViewport(0, 1000, 800); assert.equal(empty.start, 0); assert.equal(empty.after, 0)
})
run('visible checkbox changes preserve offscreen and evicted selection references', () => {
  const first = entry(0); const second = entry(1); const outside = fileEntryKey(entry(1001))
  assert.deepEqual(mergeVisibleSelection([outside, fileEntryKey(first)], [first, second], [fileEntryKey(second)]), [outside, fileEntryKey(second)])
})
run('unsupported large selection is rejected without truncation', () => {
  const previous = rows(0, 1000).map(fileEntryKey)
  assert.equal(mergeVisibleSelection(previous, [entry(1001)], [fileEntryKey(entry(1001))]), null)
  assert.equal(previous.length, 1000)
})
console.log('File list window: ' + checks + ' checks passed. No storage network, writes, or real-provider acceptance was tested.')
