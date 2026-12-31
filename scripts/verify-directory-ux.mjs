import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const temporary = await mkdtemp(path.join(root, '.tmp-dirux-'))
let checks = 0
const record = (label) => { checks += 1; console.log(`PASS ${label}`) }

async function loadTsModule(relPath, outName) {
  const src = await readFile(path.join(root, relPath), 'utf8')
  const compiled = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
  const target = path.join(temporary, outName)
  await writeFile(target, compiled, 'utf8')
  return import(new URL(`file://${target.replaceAll('\\', '/')}`).href)
}

try {
  const { formatSiblingDirectoryNames } = await loadTsModule(
    'src/common/directory-display-format.ts',
    'directory-display-format.mjs',
  )
  const {
    isInSafeTriangle,
    computeSubmenuPlacement,
    CHAIN_FOLD_MAX_DEPTH,
    CHAIN_FOLD_MAX_ITEMS,
    CHAIN_FOLD_CONCURRENCY,
  } = await loadTsModule('src/common/directory-chain-fold.ts', 'directory-chain-fold.mjs')

  // AT-145: Local-clustered divergence formatting without global reset by short unrelated sibling
  const longA = 'backup-prod-us-east-cluster-node-01-archive-20261215'
  const longB = 'backup-prod-us-east-cluster-node-02-archive-20261215'
  const mixed = formatSiblingDirectoryNames(['tmp', longA, longB], 28)

  const fmtTmp = mixed.get('tmp')
  assert.equal(fmtTmp.anchorPrefix, 'tmp')
  assert.equal(fmtTmp.collapsed, false)
  assert.equal(fmtTmp.highlightSegment, '')

  const fmtA = mixed.get(longA)
  const fmtB = mixed.get(longB)
  assert.equal(fmtA.collapsed, true)
  assert.equal(fmtB.collapsed, true)
  assert.ok(fmtA.anchorPrefix.startsWith('backup-'))
  assert.notEqual(fmtA.highlightSegment, fmtB.highlightSegment)
  assert.ok(fmtA.highlightSegment.includes('1'))
  assert.ok(fmtB.highlightSegment.includes('2'))
  assert.equal(fmtA.fullText, longA)
  record('AT-145: unrelated short sibling does not collapse common prefix in neighboring long clusters')

  // Short same-prefix siblings within budget render full string and mark divergent slice
  const shortSiblings = formatSiblingDirectoryNames(['env-staging-alpha', 'env-staging-beta'], 28)
  const shortA = shortSiblings.get('env-staging-alpha')
  const shortB = shortSiblings.get('env-staging-beta')
  assert.equal(shortA.collapsed, false)
  assert.equal(`${shortA.anchorPrefix}${shortA.contextBefore}${shortA.highlightSegment}${shortA.tailSuffix}`, 'env-staging-alpha')
  assert.equal(`${shortB.anchorPrefix}${shortB.contextBefore}${shortB.highlightSegment}${shortB.tailSuffix}`, 'env-staging-beta')
  assert.ok(shortA.highlightSegment.startsWith('alp'))
  assert.ok(shortB.highlightSegment.startsWith('bet'))
  record('AT-145: short same-prefix siblings stay uncollapsed with highlighted divergence')

  // Isolated ultra-long name truncates cleanly without false highlight
  const loneLong = 'very-long-single-folder-without-matching-prefix-20261216'
  const loneFmt = formatSiblingDirectoryNames([loneLong, 'other'], 26).get(loneLong)
  assert.equal(loneFmt.collapsed, true)
  assert.equal(loneFmt.highlightSegment, '')
  assert.ok(loneFmt.anchorPrefix.length + 1 + loneFmt.tailSuffix.length <= 26)
  record('AT-145: isolated ultra-long directory uses balanced middle truncation')

  // AT-144: Safe-triangle geometric guard & edge-flipping placement
  const origin = { x: 100, y: 150 }
  const edge = { top: 80, bottom: 260, x: 240 }
  assert.equal(isInSafeTriangle(origin, edge, 180, 140), true, 'diagonal travel toward submenu must stay in safe triangle')
  assert.equal(isInSafeTriangle(origin, edge, 110, 220), false, 'moving down into sibling outside triangle must exit guard')
  assert.equal(isInSafeTriangle(null, edge, 180, 140), false)

  const flipped = computeSubmenuPlacement({ left: 1050, right: 1190, top: 620, bottom: 650 }, 1200, 700)
  assert.equal(flipped.bounceLeft, true)
  assert.equal(flipped.bounceUp, true)
  assert.ok(flipped.rightOffset > 0)
  assert.ok(flipped.bottomOffset > 0)
  assert.equal(CHAIN_FOLD_MAX_DEPTH, 6)
  assert.equal(CHAIN_FOLD_MAX_ITEMS, 40)
  assert.equal(CHAIN_FOLD_CONCURRENCY, 2)
  record('AT-144/AT-143: geometric safe triangle, viewport edge flipping, and chain fold bounds verified')

  // File extension & format icon classification helper
  const fileRawSrc = await readFile(path.join(root, 'src/common/file.ts'), 'utf8')
  const formatSrc = await readFile(path.join(root, 'src/common/file-format.ts'), 'utf8')
  const fileModuleOut = path.join(temporary, 'file.mjs')
  await writeFile(fileModuleOut, ts.transpileModule(fileRawSrc, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText, 'utf8')
  const rewrittenFormatSrc = formatSrc.replace("from './file'", "from './file.mjs'")
  const formatOut = path.join(temporary, 'file-format.mjs')
  await writeFile(formatOut, ts.transpileModule(rewrittenFormatSrc, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText, 'utf8')
  const { resolveFileFormat } = await import(new URL(`file://${formatOut.replaceAll('\\', '/')}`).href)

  assert.deepEqual(resolveFileFormat({ name: 'vod-mcptest01', type: 'directory', bucket: 'vod-mcptest01' }), {
    category: 'bucket', rawExtension: '', extensionLabel: 'Bucket', typeLabel: '存储桶',
  })
  assert.deepEqual(resolveFileFormat({ name: 'docs', type: 'directory' }), {
    category: 'directory', rawExtension: '', extensionLabel: '目录', typeLabel: '文件夹',
  })
  assert.deepEqual(resolveFileFormat({ name: 'report.CSV' }), {
    category: 'spreadsheet', rawExtension: 'csv', extensionLabel: '.csv', typeLabel: '表格',
  })
  assert.deepEqual(resolveFileFormat({ name: 'backup.tar.gz' }), {
    category: 'archive', rawExtension: 'tar.gz', extensionLabel: '.tar.gz', typeLabel: '压缩包',
  })
  assert.deepEqual(resolveFileFormat({ name: 'README' }), {
    category: 'binary', rawExtension: '', extensionLabel: '无后缀', typeLabel: '文件',
  })
  assert.deepEqual(resolveFileFormat({ name: '.gitignore' }), {
    category: 'binary', rawExtension: '', extensionLabel: '无后缀', typeLabel: '文件',
  })
  assert.equal(resolveFileFormat({ name: 'schema.json' }).category, 'code')
  assert.equal(resolveFileFormat({ name: 'clip.mp4' }).category, 'video')
  assert.equal(resolveFileFormat({ name: 'photo.png' }).category, 'image')
  assert.equal(resolveFileFormat({ name: 'manual.pdf' }).category, 'pdf')
  record('WP-31: file extension extraction & format category classification verified')

  console.log(`Directory UX contracts: ${checks} passed.`)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
