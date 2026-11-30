// 构建期补丁插件：把兼容补丁写进产物。
//
// 这个文件只做一件事——导出一个 BunPlugin 并注册它，不做任何构建编排。
// 两种加载方式：
//   - bunfig.toml 的 [build] preload = ["./preload/build.ts"]（Bun 1.5+ 支持）
//   - scripts/build.ts 里 import 后传给 Bun.build({ plugins })
// 补丁定义见 preload/patches/，与运行期 preload/plugins.ts 完全共用同一张表。
import type { BunPlugin } from 'bun'
import { readFileSync } from 'node:fs'
import { plugin } from 'bun'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES, VIRTUAL_MODULES } from './patches/index.ts'
import { applyPatchGroup, VIRTUAL_NAMESPACE } from './utils/patch.ts'

/** 已经打印过的补丁名，避免同一个补丁在多个文件上重复刷屏。 */
const reported = new Set<string>()

/** 构建插件：裸模块名重定向 + 源码改写。 */
export const dshBuildPlugin: BunPlugin = {
  name: 'dsh-build-compat',
  setup(build) {
    for (const patch of RESOLVE_PATCHES) {
      build.onResolve({ filter: patch.filter }, args => patch.resolve(args.path))
    }

    build.onLoad({ filter: /.*/, namespace: VIRTUAL_NAMESPACE }, args => ({
      contents: VIRTUAL_MODULES[args.path] ?? 'export default undefined;',
      loader: 'js',
    }))

    for (const group of LOAD_PATCH_GROUPS) {
      build.onLoad({ filter: group.filter }, (args) => {
        const code = readFileSync(args.path, 'utf8')
        const { code: patched, applied } = applyPatchGroup(group, code, args.path)
        // 补丁明细只在调试时打印；正常构建由 scripts/build.ts 汇总成一行。
        if (process.env.DSH_BUN_DEBUG === '1') {
          for (const name of applied) {
            if (reported.has(name))
              continue
            reported.add(name)
            console.error(`  patch: ${name}`)
          }
        }
        return { contents: patched, loader: 'js' }
      })
    }
  },
}

// 被 bunfig [build] preload 加载时（`bun build` 命令行），这里把插件注册进构建。
// 被 scripts/build.ts import 时，调用方自己把 dshBuildPlugin 传给 Bun.build。
plugin(dshBuildPlugin)
