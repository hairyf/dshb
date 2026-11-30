// 构建编排：平台清单 → 内置注册表 → 运行期资源 → 编译可执行文件 → 移入平台包。
//
// 为什么不用 AOT（`bun build --compile --aot`）：
// dsh 的子进程（PTC worker、沙箱 runner、subprocess runner）靠 `BUN_BE_BUN=1`
// 让 exe 以 Bun 运行时身份执行磁盘上的脚本。AOT 产物不含 Bun 命令行，
// BUN_BE_BUN 直接报 "this executable doesn't include the Bun command line" 并退出 70，
// pwsh / glob / grep / PTC 全部不可用。上游修复（oven-sh/bun#48041）仍是 draft，
// 且需要 `trim: { allow: ["run"] }`。在它落地前只能用 JIT 构建。
//
// 前四步在仓库根的 dist/ 里工作，最后一步由 package.platform.ts 把整个 dist/
// **移动**到 packages/<slug>/dist/ —— 不复制，所以不会出现两份 195 MB 的资源。
//
// 五个生成脚本各自有 import.meta.main 守卫，所以用子进程串行调用；
// 步骤编号通过 DSHB_BUILD_STEPS / DSHB_BUILD_STEP 环境变量传给子进程。
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { dshBuildPlugin } from '../preload/build.ts'
import { EMBED_STAGE_DIR } from './assets.gen.ts'
import { currentTarget } from './platforms.ts'
import { beginBuild, count, endBuild, fail, mb, ok, step } from './report.ts'

const ROOT = join(import.meta.dir, '..')
// 编译产物从 entry.ts 起步：它先引入 preload 再跑 index.ts。
const ENTRY = join(ROOT, 'entry.ts')

const TARGET = currentTarget()
if (TARGET === undefined) {
  fail(`不支持的平台: ${process.platform}-${process.arch}`)
  process.exit(1)
}
const DIST = join(ROOT, 'dist')
const OUTFILE = join(DIST, TARGET.binary)
const RUNTIME = join(DIST, 'node_modules')
/** 嵌入用的暂存目录：只含可嵌入的资源子集（约 35 MB），不是整棵 node_modules。 */
const EMBED_STAGE = join(ROOT, EMBED_STAGE_DIR)

/** 串行跑一个生成脚本，失败即中止构建。 */
async function runGenerator(script: string, index: number): Promise<void> {
  const proc = Bun.spawn([
    process.execPath,
    join(ROOT, 'scripts', script),
  ], {
    cwd: ROOT,
    // 步骤编号要显式传给子进程：process.env 是快照，父进程后续的修改不会自动同步。
    env: {
      ...process.env,
      DSHB_BUILD_STEPS: '5',
      DSHB_BUILD_STEP: String(index - 1),
    },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const code = await proc.exited
  if (code !== 0) {
    fail(`${script} exited with code ${code}`)
    process.exit(1)
  }
}

if (import.meta.main) {
  const started = Date.now()
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
  beginBuild(5, version)

  await runGenerator('platforms.gen.ts', 1)
  await runGenerator('builtins.gen.ts', 2)
  await runGenerator('assets.gen.ts', 3)

  // 前三步在子进程里跑，父进程的计数器还是 0，这里显式对齐到第 4 步。
  process.env.DSHB_BUILD_STEPS = '5'
  process.env.DSHB_BUILD_STEP = '3'
  step('Binary & Patches', 'binary')

  // 先跑一遍补丁自检：上游升级后补丁可能整体失配，那时构建必须失败，
  // 而不是产出一个「能启动但功能缺失」的可执行文件。
  const { checkPatches } = await import('./checks.ts')
  const patches = checkPatches(false)
  const skipped = patches.skipped.length > 0
    ? `, skipped ${count(patches.skipped.length)} (${patches.skipped.join(', ')})`
    : ''
  ok(`Code patches: applied ${count(patches.applied)} (${count(patches.files)} files)${skipped}`)
  ok(`Module resolve: redirected ${count(patches.resolved)}`)
  if (patches.failures !== 0) {
    fail(`Patch verify: ${count(patches.failures)} check(s) failed — run "bun run check:patches" for details`)
    process.exit(1)
  }
  ok(`Patch verify: all ${count(patches.applied + patches.resolved)} checks passed`)

  if (!existsSync(RUNTIME)) {
    fail(`缺少 ${RUNTIME}，先运行 bun run build:assets`)
    process.exit(1)
  }

  const buildStarted = Date.now()
  const result = await Bun.build({
    entrypoints: [ENTRY],
    plugins: [dshBuildPlugin],
    target: 'bun',
    // 压空白 + 语法折叠，但**不改标识符**。
    // dsh-api-gateway 用 Function.prototype.toString 提取参数名做 RPC 绑定，
    // minify.identifiers 会把参数名改成 a/b/c 从而破坏它。
    minify: { whitespace: true, syntax: true },
    compile: {
      outfile: OUTFILE,
      autoloadBunfig: false,
      assets: [EMBED_STAGE],
    },
  })
  for (const log of result.logs) console.error(log)
  if (!result.success) {
    fail('Binary compilation failed')
    process.exit(1)
  }

  const size = statSync(OUTFILE).size
  ok(`Output binary: ${OUTFILE.slice(ROOT.length + 1)} (${mb(size)}, ${((Date.now() - buildStarted) / 1000).toFixed(1)}s)`)

  // 最后一步：把整个 dist/ 移进平台包，仓库根不再留下产物。
  process.env.DSHB_BUILD_STEP = '4'
  await runGenerator('package.platform.ts', 5)

  endBuild(started)
}
