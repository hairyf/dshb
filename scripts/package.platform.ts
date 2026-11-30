// 为当前平台产出可分发的平台包内容。
//
// 必须在**目标平台原生运行**：libreoffice 引擎、sharp、node-pty、koffi 都是
// 平台原生模块，交叉编译拿不到对应产物。CI 的 matrix 里每个平台跑一次本脚本。
//
// 产出（与仓库内 dist/ 的布局完全一致，所以二进制用 process.execPath 就能找到资源）：
//   packages/<slug>/dist/dsh[.exe]
//   packages/<slug>/dist/vendor/**
//   packages/<slug>/dist/*.dll
//
// 资源目录叫 vendor 而不是 node_modules：npm/bun 打包时无条件排除任何名为
// node_modules 的目录，即使 files 字段显式写了也打不进去。
//
// 只复制这三类内容，不整目录 cpSync：dist/ 里可能有调试日志等临时文件，
// 整目录复制会把它们带进发布包。
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { currentTarget } from './platforms.ts'
import { count, mb, ok, step } from './report.ts'

const ROOT = join(import.meta.dir, '..')
const DIST = join(ROOT, 'dist')
const PACKAGES = join(ROOT, 'packages')

/** 发布包里的运行期资源目录名（避开 npm 对 node_modules 的强制排除）。 */
export const VENDOR_DIR = 'vendor'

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
  mkdirSync(distOut, { recursive: true })

  const binary = join(DIST, target.binary)
  if (!existsSync(binary)) {
    console.error(`[platforms] 缺少编译产物 ${binary}，先运行 bun run build`)
    process.exit(1)
  }

  step('Platform Package', 'package')
  copyFileSync(binary, join(distOut, target.binary))
  ok(`Binary: dist/${target.binary}`)

  // 运行期资源：只复制 node_modules（改名为 vendor），以及 dist/ 顶层的伴生动态库。
  cpSync(join(DIST, 'node_modules'), join(distOut, VENDOR_DIR), { recursive: true })
  const libs = readdirSync(DIST, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.dll'))
  for (const lib of libs) copyFileSync(join(DIST, lib.name), join(distOut, lib.name))
  ok(`Companion libs: ${count(libs.length)}`)

  ok(`Package: packages/${target.slug} (${mb(directorySize(outDir))})`)
}
