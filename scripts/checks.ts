// 补丁自检：升级 @deepseek-ai/dsh 之后先跑这个。
//
// 每条补丁按「函数名 / 语句形状」匹配上游源码，上游改实现就可能失配。
// 这里对当前 node_modules 逐条试跑，命中数为 0（MISS）或补丁顺序被遮蔽（SHADOW）都算失败。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES } from '../preload/patches/index.ts'
import { relativeUrlCovered, relativeUrlTargets } from '../preload/patches/package-relative-url.ts'
import { applyPatchGroup } from '../preload/utils/patch.ts'
import { NATIVE_LAZY_PACKAGES } from './assets.gen.ts'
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

  // 上游新增「用相对 URL 读随包资源」的包却没加进补丁名单时，构建必须中断：
  // 这类资源在 exe 里会解析到虚拟根，读不到又不报错，属于最难发现的缺失。
  const uncovered = uncoveredRelativeUrlPackages()
  if (uncovered.length > 0) {
    if (verbose)
      fail(`UNCOVERED 这些包的 lib 用相对 URL 读资源，但不在 packageRelativeUrl 名单里: ${uncovered.join(', ')}`)
    failures += uncovered.length
  }

  return {
    applied: appliedGroups,
    files: appliedFiles,
    skipped,
    resolved: RESOLVE_PATCHES.length,
    failures,
  }
}

/**
 * 找出用了相对 URL 读资源、但补丁没覆盖的包。
 *
 * 判据是源码里出现 `new URL('<./ 或 ../ 开头>', import.meta.url)`。只扫
 * @deepseek-ai/* 的 lib：那是随包发资源的地方，宿主自己的 preload 不适用。
 *
 * @returns 缺少补丁覆盖的包名。
 */
function uncoveredRelativeUrlPackages(): string[] {
  const scope = join(ROOT, 'node_modules', '@deepseek-ai')
  if (!existsSync(scope))
    return []
  const missing: string[] = []
  for (const entry of readdirSync(scope, { withFileTypes: true })) {
    if (!entry.isDirectory() || relativeUrlCovered(entry.name))
      continue
    const lib = join(scope, entry.name, 'lib')
    if (!existsSync(lib))
      continue
    let usesRelativeUrl = false
    for (const file of walk(lib)) {
      if (!/\.(?:js|mjs|cjs)$/.test(file))
        continue
      // 与补丁共用同一份匹配规则，避免两处正则漂移。
      if (relativeUrlTargets(readFileSync(file, 'utf8')).length > 0) {
        usesRelativeUrl = true
        break
      }
    }
    if (usesRelativeUrl)
      missing.push(entry.name)
  }
  return missing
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
