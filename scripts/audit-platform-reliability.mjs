import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// WP-19-C/D 已完成危险路径退役，审计入口切换为执行正向安全合同校验（见 08-reliability-and-simplification.md §8）。
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), 'verify-platform-retirement.mjs')
execFileSync(process.execPath, [target], { stdio: 'inherit' })
