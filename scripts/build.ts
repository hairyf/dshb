import type { BunPlugin } from 'bun'
// 构建期插件：把兼容补丁写进产物。
//
// 两种用法：
//   bun preload/build.ts        直接打包（当前 Bun 版本走这条）
//   bunfig [build] preload      作为构建插件被加载（Bun 支持后即可用 bun build --compile）
// 补丁定义见 preload/patches/，与运行期 preload/plugins.ts 完全共用。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { plugin } from 'bun'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES, VIRTUAL_MODULES } from '../preload/patches/index.ts'
import { applyPatchGroup, VIRTUAL_NAMESPACE } from '../preload/utils/patch.ts'

const ROOT = join(import.meta.dir, '..')
const ENTRY = join(ROOT, 'index.ts')
const OUTFILE = join(ROOT, 'dist', process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh')

/** 已经打印过的补丁名，避免同一个补丁刷屏。 */
const reported = new Set<string>()

/** 构建插件：解析重定向 + 源码改写。 */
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
        for (const name of applied) {
          if (reported.has(name))
            continue
          reported.add(name)
          console.log(`  patch: ${name}`)
        }
        return { contents: patched, loader: 'js' }
      })
    }
  },
}

if (import.meta.main) {
  const started = Date.now()
  const result = await Bun.build({
    entrypoints: [ENTRY],
    plugins: [dshBuildPlugin],
    target: 'bun',
    compile: { outfile: OUTFILE, autoloadBunfig: false },
  })
  for (const log of result.logs) console.error(log)
  if (!result.success) {
    console.error('构建失败')
    process.exit(1)
  }
  console.log(`构建成功: ${OUTFILE} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
}
else {
  // 被 bunfig [build] preload 加载时，注册到构建插件表。
  plugin(dshBuildPlugin)
}
