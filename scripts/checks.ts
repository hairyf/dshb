// 补丁自检：升级 @deepseek-ai/dsh 之后先跑这个。
//
// 每条补丁按「函数名 / 语句形状」匹配上游源码，上游改实现就可能失配。
// 这里对当前 node_modules 逐条试跑，命中数为 0（MISS）或补丁顺序被遮蔽（SHADOW）都算失败。
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES } from '../preload/patches/index.ts'
import { applyPatchGroup } from '../preload/utils/patch.ts'

const ROOT = join(import.meta.dir, '..')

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
 * @returns 失败项数量；0 表示全部命中且无遮蔽。
 */
export function checkPatches(): number {
  const files = [
    ...walk(join(ROOT, 'node_modules', '@deepseek-ai')),
  ].filter(path => /\.(?:js|mjs|cjs)$/.test(path))
  let failures = 0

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
        console.log(`MISS marker  ${patch.name}: 上游源码里已找不到 ${JSON.stringify(marker.slice(0, 60))}`)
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
    console.log(`${matched > 0
      ? 'OK  '
      : optional ? 'SKIP' : 'MISS'} ${String(matched).padStart(3)} file(s)  ${names}`)
  }

  for (const patch of RESOLVE_PATCHES) console.log(`OK   resolve      ${patch.name}`)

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
      console.log(`SHADOW ${names(group)} 被 ${names(shadow)} 遮蔽`)
      failures += 1
    }
  }

  console.log(failures === 0
    ? '补丁自检通过'
    : `补丁自检失败：${failures} 项`)
  return failures
}

if (import.meta.main) {
  process.exit(checkPatches() === 0
    ? 0
    : 1)
}
