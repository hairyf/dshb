// 补丁自检：升级 @deepseek-ai/dsh 之后先跑这个。
//
// 每条补丁按「函数名 / 语句形状」匹配上游源码，上游改实现就可能失配。
// 这里对当前 node_modules 逐条试跑，命中数为 0（MISS）或补丁顺序被遮蔽（SHADOW）都算失败。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES } from '../preload/patches/index.ts'
import { applyPatchGroup } from '../preload/utils/patch.ts'
import { ANCHOR_PACKAGES, NATIVE_LAZY_PACKAGES } from './assets.gen.ts'
import { count, fail, ok, warn } from './report.ts'

const ROOT = join(import.meta.dir, '..')

/** 自检结果，供构建编排器汇总。 */
export interface PatchReport {
  /** 实际生效的补丁组数。 */
  readonly applied: number
  /** 生效的补丁涉及的文件数。 */
  readonly files: number
  /** 只在该包被打包时才命中的补丁（命中 0 属正常）。 */
  readonly skipped: readonly string[]
  /** 模块解析重定向补丁数。 */
  readonly resolved: number
  /** 失败项数量；0 表示全部命中且无遮蔽。 */
  readonly failures: number
}

/** 递归列出目录下的文件。 */
function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      yield* walk(path)
    else yield path
  }
}

/**
 * 统计每个补丁的命中数，并检查补丁顺序。
 * @param verbose 是否逐组打印明细（独立运行时为 true）。
 * @returns 自检结果。
 */
export function checkPatches(verbose = true): PatchReport {
  // 除作用域包外，还要扫非作用域的磁盘保留包（node-pty 等），
  // 它们同样有补丁，漏扫会让补丁失配悄悄溜过构建。
  const files = [
    ...walk(join(ROOT, 'node_modules', '@deepseek-ai')),
    ...[...NATIVE_LAZY_PACKAGES].flatMap((name) => {
      const dir = join(ROOT, 'node_modules', name)
      return existsSync(dir)
        ? [
            ...walk(dir),
          ]
        : []
    }),
  ].filter(path => /\.(?:js|mjs|cjs)$/.test(path))
  let failures = 0
  let appliedGroups = 0
  let appliedFiles = 0
  const skipped: string[] = []

  for (const group of LOAD_PATCH_GROUPS) {
    const names = group.patches.map(patch => patch.name).join(', ')
    let matched = 0
    // 该组命中的文件内容，用于校验每个补丁声明的上游标记是否还在。
    const hitContents: string[] = []
    for (const file of files) {
      if (!group.filter.test(file))
        continue
      const code = readFileSync(file, 'utf8')
      hitContents.push(code)
      if (applyPatchGroup(group, code, file).applied.length > 0)
        matched += 1
    }
    // 逐条校验 requires：上游把被改写的语句改掉时，这里必须报 MISS，
    // 否则会产出一个「能启动但功能缺失」的可执行文件。
    for (const patch of group.patches) {
      for (const marker of patch.requires ?? []) {
        if (hitContents.some(code => code.includes(marker)))
          continue
        if (verbose)
          fail(`MISS marker  ${patch.name}: 上游源码里已找不到 ${JSON.stringify(marker.slice(0, 60))}`)
        failures += 1
      }
    }
    // 这两类补丁只在「该包真的被打包」时才命中，命中 0 属正常：
    //   package-json/inline  只对读取 ../package.json 的文件生效
    //   embed/*              只对真正 import 了原生包的产物生效
    const optional = group.patches.every(
      patch => patch.name.startsWith('package-json/inline') || patch.name.startsWith('embed/'),
    )
    if (matched === 0 && !optional)
      failures += 1
    if (matched > 0) {
      appliedGroups += 1
      appliedFiles += matched
    }
    else if (optional) {
      skipped.push(...group.patches.map(patch => patch.name))
    }
    if (verbose) {
      const status = matched > 0
        ? 'OK  '
        : optional ? 'SKIP' : 'MISS'
      console.log(`${status} ${String(matched).padStart(3)} file(s)  ${names}`)
    }
  }

  if (verbose) {
    for (const patch of RESOLVE_PATCHES) console.log(`OK   resolve      ${patch.name}`)
  }

  // 顺序检查：宽 filter 排在窄 filter 前面会让后面的补丁永远不生效。
  for (let later = 1; later < LOAD_PATCH_GROUPS.length; later += 1) {
    const group = LOAD_PATCH_GROUPS[later]
    if (group === undefined)
      continue
    for (let earlier = 0; earlier < later; earlier += 1) {
      const shadow = LOAD_PATCH_GROUPS[earlier]
      if (shadow === undefined)
        continue
      if (!group.filter.source.includes(shadow.filter.source))
        continue
      const names = (g: typeof group) => g.patches.map(patch => patch.name).join(', ')
      if (verbose)
        fail(`SHADOW ${names(group)} 被 ${names(shadow)} 遮蔽`)
      failures += 1
    }
  }

  failures += checkAnchorPackages(verbose)

  return {
    applied: appliedGroups,
    files: appliedFiles,
    skipped,
    resolved: RESOLVE_PATCHES.length,
    failures,
  }
}

/**
 * 校验锚点包（dsh 自身与两个 bundle）的入口文件都在。
 *
 * 上游 dsh-app-boot 用 `createRequire(安装锚点).resolve.paths()` 按包名找 bundle，
 * 找不到就把整个 profile 静默跳过——服务照样起来，但 Web UI 与核心插件全没了。
 * 这类失效必须在这里大声中断构建，而不是等到运行期才发现。
 *
 * @param verbose 是否打印逐项明细。
 * @returns 失败项数量。
 */
function checkAnchorPackages(verbose: boolean): number {
  let failures = 0
  for (const name of ANCHOR_PACKAGES) {
    const dir = join(ROOT, 'node_modules', '@deepseek-ai', name)
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) {
      if (verbose)
        fail(`MISS anchor   @deepseek-ai/${name}: 找不到 package.json`)
      failures += 1
      continue
    }
    // bundle 的入口是 lib/index.js；dsh 自身的入口由 bin 字段指定。
    const entry = name === 'dsh'
      ? 'lib/bin.js'
      : 'lib/index.js'
    if (!existsSync(join(dir, entry))) {
      if (verbose)
        fail(`MISS anchor   @deepseek-ai/${name}: 缺少入口 ${entry}`)
      failures += 1
      continue
    }
    if (verbose)
      ok(`anchor        @deepseek-ai/${name}`)
  }
  return failures
}

if (import.meta.main) {
  const report = checkPatches(true)
  if (report.failures === 0) {
    ok(`Patch verify: all ${count(report.applied + report.resolved)} checks passed`)
  }
  else {
    warn(`补丁自检失败：${report.failures} 项`)
  }
  process.exit(report.failures === 0
    ? 0
    : 1)
}
