// 把仓库根的 dist/ 移进当前平台的发布包目录。
//
// 用 rename（移动）而不是复制：dist/ 有近 200 MB，复制既慢又多占一份空间，
// 而且会让「仓库根还有没有产物」变得含糊。移动之后仓库根不再有 dist/。
//
// 必须在**目标平台原生运行**：libreoffice 引擎、sharp、node-pty、koffi 都是
// 平台原生模块，交叉编译拿不到对应产物。CI 的 matrix 里每个平台跑一次。
//
// 产出：
//   packages/<slug>/dist/dsh[.exe]
//   packages/<slug>/dist/vendor/**        运行期资源（原名 node_modules）
//   packages/<slug>/dist/*.dll            伴生动态库
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { currentTarget, RUNTIME_DIR } from './platforms.ts'
import { mb, ok, step } from './report.ts'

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
    console.error('[platforms] 缺少 dist/，先运行 bun run build:binary')
    process.exit(1)
  }

  const outDir = join(PACKAGES, target.slug)
  const distOut = join(outDir, 'dist')

  step('Platform Package', 'package')

  // 清掉上一次的产物，只保留 package.json（由 platforms.gen.ts 生成）。
  rmSync(distOut, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  // 资源目录改名：npm/bun 打包无条件排除 node_modules，改名才能进 tarball。
  const modules = join(DIST, 'node_modules')
  if (existsSync(modules))
    renameSync(modules, join(DIST, RUNTIME_DIR))

  // 整个 dist/ 一次移动过去 —— 二进制、资源、伴生库都在里面。
  renameSync(DIST, distOut)

  const binary = join(distOut, target.binary)
  if (!existsSync(binary)) {
    console.error(`[platforms] 缺少编译产物 ${binary}`)
    process.exit(1)
  }
  ok(`Binary: dist/${target.binary}`)
  ok(`Runtime: dist/${RUNTIME_DIR} (${mb(directorySize(join(distOut, RUNTIME_DIR)))})`)
  ok(`Package: packages/${target.slug} (${mb(directorySize(outDir))})`)
}
