// 构建编排：跑补丁自检、调用 Bun.build 产出可执行文件。
//
// 补丁插件本身在 preload/build.ts，与运行期 preload 放在一起，
// 这样 bunfig.toml 的 [build] preload 与这里的 import 指向同一个模块。
import { join } from 'node:path'
import { dshBuildPlugin } from '../preload/build.ts'
import { EMBED_STAGE_DIR } from './assets.gen.ts'

const ROOT = join(import.meta.dir, '..')
// 编译产物从 entry.ts 起步：它先引入 preload 再跑 index.ts。
// bun build 在 Bun 1.4.5 下不读 bunfig 的 preload，所以补丁必须由入口自己带。
const ENTRY = join(ROOT, 'entry.ts')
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
