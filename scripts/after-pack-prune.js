const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

/**
 * Prune non-runtime native extras after packing, bundle platform binaries, and ad-hoc sign darwin bundles when unsigned.
 * - resolve Contents/Resources on darwin and resources/ on win32/linux
 * - keep only current platform/arch koffi binary
 * - drop better-sqlite3 source/deps leftovers
 * - copy optional bin/rclone-${platform}-${arch}[.exe] and bin/autoUpdater-darwin-${arch} when present
 * - apply ad-hoc codesign on darwin when CSC_LINK is not set so Apple Silicon Finder/LaunchServices accepts the modified bundle
 */
exports.default = async function pruneNativeExtras(context) {
  const platform = context.electronPlatformName // win32 | darwin | linux
  const archMap = {
    0: 'ia32',
    1: 'x64',
    2: 'armv7l',
    3: 'arm64',
    4: 'universal',
  }
  const arch =
    typeof context.arch === 'string'
      ? context.arch
      : archMap[context.arch] || String(context.arch)

  const appFilename = context.packager?.appInfo?.productFilename || 'BucketView'
  const resourcesDir = platform === 'darwin'
    ? path.join(context.appOutDir, `${appFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources')

  const unpackedRoot = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')

  const koffiDir = path.join(unpackedRoot, 'koffi', 'build', 'koffi')
  if (fs.existsSync(koffiDir)) {
    const keep = `${platform}_${arch}`
    for (const name of fs.readdirSync(koffiDir)) {
      const target = path.join(koffiDir, name)
      if (name === keep) {
        console.log(`[afterPack] keep koffi/${name}`)
        continue
      }
      fs.rmSync(target, { recursive: true, force: true })
      console.log(`[afterPack] removed koffi/${name}`)
    }
  }

  const sqliteRoot = path.join(unpackedRoot, 'better-sqlite3')
  for (const rel of ['deps', 'src', path.join('build', 'Release', 'obj')]) {
    const target = path.join(sqliteRoot, rel)
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true })
      console.log(`[afterPack] removed better-sqlite3/${rel}`)
    }
  }

  const quickjs = path.join(unpackedRoot, 'quickjs-wasi')
  if (fs.existsSync(quickjs)) {
    fs.rmSync(quickjs, { recursive: true, force: true })
    console.log('[afterPack] removed quickjs-wasi')
  }

  const projectDir = context.packager?.projectDir || path.resolve(__dirname, '..')
  const rcloneExeSuffix = platform === 'win32' ? '.exe' : ''
  const rcloneName = `rclone-${platform}-${arch}${rcloneExeSuffix}`
  const rcloneSrc = path.join(projectDir, 'bin', rcloneName)
  if (fs.existsSync(rcloneSrc)) {
    const binDstDir = path.join(resourcesDir, 'bin')
    fs.mkdirSync(binDstDir, { recursive: true })
    const rcloneDst = path.join(binDstDir, rcloneName)
    fs.copyFileSync(rcloneSrc, rcloneDst)
    if (platform !== 'win32') fs.chmodSync(rcloneDst, 0o755)
    console.log(`[afterPack] bundled ${rcloneName}`)
  } else {
    console.log(`[afterPack] optional ${rcloneName} not present in bin/; skipped`)
  }

  if (platform === 'darwin') {
    const updaterName = `autoUpdater-darwin-${arch}`
    const updaterSrc = path.join(projectDir, 'bin', updaterName)
    if (fs.existsSync(updaterSrc)) {
      const updaterDstDir = path.join(resourcesDir, 'bin')
      fs.mkdirSync(updaterDstDir, { recursive: true })
      const updaterDst = path.join(updaterDstDir, updaterName)
      fs.copyFileSync(updaterSrc, updaterDst)
      fs.chmodSync(updaterDst, 0o755)
      console.log(`[afterPack] bundled optional ${updaterName}`)
    } else {
      console.log(`[afterPack] optional ${updaterName} not present; skipped`)
    }

    if (!process.env.CSC_LINK) {
      const appBundlePath = path.join(context.appOutDir, `${appFilename}.app`)
      execFileSync('codesign', ['--force', '--deep', '--sign', '-', appBundlePath], { stdio: 'inherit' })
      console.log(`[afterPack] applied ad-hoc codesign to ${appFilename}.app (${arch})`)
    }
  }

  // Keep only essential Chromium locales on win32/linux (darwin uses *.lproj controlled by electronLanguages)
  const localesDir = path.join(context.appOutDir, 'locales')
  if (fs.existsSync(localesDir)) {
    const keep = new Set(['en-US.pak', 'zh-CN.pak'])
    for (const name of fs.readdirSync(localesDir)) {
      if (!keep.has(name)) {
        fs.rmSync(path.join(localesDir, name), { force: true })
      }
    }
    console.log('[afterPack] pruned chromium locales to en-US/zh-CN')
  }
}
