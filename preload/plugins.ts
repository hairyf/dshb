import { readFileSync } from 'node:fs'
// 运行期兼容层：`bun index.ts` 直接跑源码时，用 Bun.plugin 在模块加载阶段套用补丁。
// 补丁定义见 preload/patches.ts，与构建期完全共用。
import { plugin } from 'bun'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES, VIRTUAL_MODULES } from './patches/index.ts'
import { applyPatchGroup, VIRTUAL_NAMESPACE } from './utils/patch.ts'

plugin({
  name: 'dsh-bun-compat',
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
        return { contents: applyPatchGroup(group, code, args.path).code, loader: 'js' }
      })
    }
  },
})
