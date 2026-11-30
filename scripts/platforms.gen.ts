// 生成 packages/* 下的平台包清单。
//
// 布局（npm 多平台分发的标准做法，与 @deepseek-ai/libreoffice-kit 一致）：
//   packages/<slug>/dist/dsh[.exe]   编译产物
//   packages/<slug>/dist/node_modules 运行期资源
//   根 package.json                   @dshb/dsh，optionalDependencies 引用全部 6 个平台包
//
// 二进制由 CI 在**各自平台原生构建**（不能交叉编译：libreoffice 引擎、sharp、
// node-pty、koffi 都是平台原生模块，交叉编译拿不到对应产物）。
// 平台包是纯数据包，不声明 bin；唯一的可执行入口是主包的 bin/dshb.mjs。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLATFORM_SCOPE, PLATFORM_TARGETS, platformPackageName, ROOT_PACKAGE } from './platforms.ts'
import { count, ok, step } from './report.ts'

const ROOT = join(import.meta.dir, '..')
const PACKAGES = join(ROOT, 'packages')

/** 读根 package.json 里的版本号，平台包与它保持一致。 */
function rootVersion(): string {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version?: string }
  return manifest.version ?? '0.0.0'
}

/** 一个平台包的清单：只含 dist/，不声明 bin。 */
function platformManifest(slug: string, os: string, cpu: string, version: string): string {
  return `${JSON.stringify({
    name: `${PLATFORM_SCOPE}/${slug}`,
    version,
    description: `dshb prebuilt distribution for ${slug}`,
    license: 'MIT',
    repository: {
      type: 'git',
      url: 'git+https://github.com/hairyf/dsh-bun.git',
    },
    os: [os],
    cpu: [cpu],
    files: ['dist'],
    preferUnplugged: true,
  }, null, 2)}\n`
}

/**
 * 主包的 optionalDependencies：引用全部平台包，按名字排序（eslint jsonc/sort-keys）。
 *
 * 仓库内用 workspace:*，pnpm/bun 发布时会自动替换成实际版本号；
 * 这样本地 bun install 就能把 packages/* 链进 node_modules，无需先发版。
 */
function optionalDependencies(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const target of [...PLATFORM_TARGETS].sort((a, b) => a.slug.localeCompare(b.slug)))
    out[platformPackageName(target)] = 'workspace:*'
  return out
}

if (import.meta.main) {
  const version = rootVersion()

  for (const target of PLATFORM_TARGETS) {
    const dir = join(PACKAGES, target.slug)
    mkdirSync(join(dir, 'dist'), { recursive: true })
    writeFileSync(
      join(dir, 'package.json'),
      platformManifest(target.slug, target.os, target.cpu, version),
    )
  }

  // 主包清单：把 optionalDependencies 与发布用字段写回去，其余字段保持原样。
  const rootPath = join(ROOT, 'package.json')
  const root = JSON.parse(readFileSync(rootPath, 'utf8')) as Record<string, unknown>
  root.name = ROOT_PACKAGE
  root.optionalDependencies = optionalDependencies()
  // 主包只发布启动器，二进制与资源在各平台包里。
  root.files = ['bin']
  writeFileSync(rootPath, `${JSON.stringify(root, null, 2)}\n`)

  step('Platform Packages', 'platforms')
  ok(`Generated ${count(PLATFORM_TARGETS.length)} platform packages & optionalDependencies`)
}
