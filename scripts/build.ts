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
import { EMBED_STAGE_DIR } from './assets.gen.ts'

const ROOT = join(import.meta.dir, '..')
const ENTRY = join(ROOT, 'index.ts')
const OUTFILE = join(ROOT, 'dist', process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh')

/** 是否把 dist/node_modules 嵌进可执行文件；默认关闭，见 README「资产嵌入」。 */
const EMBED_ASSETS = process.env.DSH_BUN_EMBED_ASSETS === '1'

/**
 * 嵌入用的暂存目录：compile.assets 只有包含列表、没有排除项，
 * 所以先把可嵌入的资源复制到 .temp/embed-stage/node_modules，再整体嵌入。
 * 它的相对路径与 dist/node_modules 一致，嵌入后落在 <虚拟根>/node_modules。
 */
const EMBED_STAGE = join(ROOT, EMBED_STAGE_DIR)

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
  // 先跑一遍补丁自检：上游升级后补丁可能整体失配，那时构建必须失败，
  // 而不是产出一个「能启动但功能缺失」的可执行文件。
  const { checkPatches } = await import('./checks.ts')
  if (checkPatches() !== 0) {
    console.error('构建中止：补丁自检未通过（见上方 MISS / SHADOW）')
    process.exit(1)
  }
  const result = await Bun.build({
    entrypoints: [ENTRY],
    plugins: [dshBuildPlugin],
    target: 'bun',
    // 压空白 + 语法折叠，但**不改标识符**。
    // dsh-api-gateway 用 Function.prototype.toString 提取参数名做 RPC 绑定，
    // minify.identifiers 会把参数名改成 a/b/c 从而破坏它；
    // whitespace 与 syntax 都保留形参名（实测 toString 仍是 "(alpha,beta,gamma)"）。
    minify: { whitespace: true, syntax: true },
    compile: {
      outfile: OUTFILE,
      autoloadBunfig: false,
      assets: EMBED_ASSETS
        ? [EMBED_STAGE]
        : [],
    },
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
