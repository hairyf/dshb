// 为当前平台产出可分发的平台包内容。
//
// 必须在**目标平台原生运行**：libreoffice 引擎、sharp、node-pty、koffi 都是
// 平台原生模块，交叉编译拿不到对应产物。CI 的 matrix 里每个平台跑一次本脚本。
//
// 产出（与仓库内 dist/ 的布局完全一致，所以二进制用 process.execPath 就能找到资源）：
//   packages/<slug>/dist/dsh[.exe]
//   packages/<slug>/dist/node_modules/**
//   packages/<slug>/dist/*.dll
import { cpSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { currentTarget } from './platforms.ts'

const ROOT = join(import.meta.dir, '..')
const DIST = join(ROOT, 'dist')
const PACKAGES = join(ROOT, 'packages')

/** 目录大小，用于构建报告。 */
function directorySize(dir: string): number {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    total += entry.isDirectory()
      ? directorySize(path)
      : statSync(path).size
  }
  return total
}

if (import.meta.main) {
  const target = currentTarget()
  if (target === undefined) {
    console.error(`[platforms] 不支持的平台: ${process.platform}-${process.arch}`)
    process.exit(1)
  }

  if (!existsSync(DIST)) {
    console.error('[platforms] 缺少 dist/，先运行 bun run build')
    process.exit(1)
  }

  const outDir = join(PACKAGES, target.slug)
  const distOut = join(outDir, 'dist')

  // 清空上一次的产物，避免残留文件混进发布包。
  rmSync(distOut, { recursive: true, force: true })

  const binary = join(DIST, target.binary)
  if (!existsSync(binary)) {
    console.error(`[platforms] 缺少编译产物 ${binary}，先运行 bun run build`)
    process.exit(1)
  }

  // 整个 dist/ 原样复制：二进制 + node_modules + 伴生动态库。
  cpSync(DIST, distOut, { recursive: true })

  const mb = (directorySize(outDir) / 1024 / 1024).toFixed(1)
  console.log(`[platforms] ${target.slug}: dist/${target.binary} + dist/node_modules -> ${mb} MB`)
}
