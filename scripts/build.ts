// 构建编排：生成平台清单 → 内置注册表 → 磁盘资源 → 编译可执行文件。
//
// 四个生成脚本各自有 import.meta.main 守卫，所以用子进程串行调用；
// 步骤编号通过 DSHB_BUILD_STEPS / DSHB_BUILD_STEP 环境变量传给子进程，
// 输出格式由 scripts/report.ts 统一管理。
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import process from 'node:process'
import { dshBuildPlugin } from '../preload/build.ts'
import { EMBED_STAGE_DIR, SCOPED_DIR, subprocessClosure } from './assets.gen.ts'
import { beginBuild, count, endBuild, fail, mb, ok, step } from './report.ts'

const ROOT = join(import.meta.dir, '..')
// 编译产物从 entry.ts 起步：它先引入 preload 再跑 index.ts。
// bun build 在 Bun 1.4.5 下不读 bunfig 的 preload，所以补丁必须由入口自己带。
const ENTRY = join(ROOT, 'entry.ts')
const OUTFILE = join(ROOT, 'dist', process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh')

/**
 * 语音转写包名里的平台标识：Windows 写作 win，其余与 process.platform 一致。
 * 必须声明在 `import.meta.main` 之前——构建在那个代码块里就开始调用校验函数，
 * 声明在后面会被 TDZ 拦下（`Cannot access before initialization`）。
 */
const SHERPA_PLATFORM = process.platform === 'win32'
  ? 'win'
  : process.platform

/**
 * 是否把暂存的可嵌入资源打进可执行文件。
 *
 * 必须是**开启**的：`scripts/assets.gen.ts` 先把可嵌入资源分拣到
 * `.temp/embed-stage/node_modules`，只有这里真的嵌入，那些文件才存在。
 * 早先这一行是 `process.env.DSH_BUN_EMBED_ASSETS === '1'`，而全仓库没有任何
 * 地方设置它——于是暂存区每次都白建、可嵌入文件一个都没进 exe，像
 * dsh-session-persistence-sqlite 这种不在磁盘保留集里的包，运行期连
 * `resources/sql/*.sql` 都找不到。
 *
 * 需要临时关掉做对比时设 DSH_BUN_NO_EMBED=1。
 */
const EMBED_ASSETS = process.env.DSH_BUN_NO_EMBED !== '1'

/**
 * 嵌入用的暂存目录：compile.assets 只有包含列表、没有排除项，
 * 所以先把可嵌入的资源复制到 .temp/embed-stage/node_modules，再整体嵌入。
 * 它的相对路径与 dist/node_modules 一致，嵌入后落在 <虚拟根>/node_modules。
 */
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

  const buildStarted = Date.now()
  const result = await Bun.build({
    entrypoints: [ENTRY],
    plugins: [dshBuildPlugin],
    target: 'bun',
    // 记录「哪些文件被内联进了 exe」：打包后的 pruneBundledSources 用它删掉磁盘上的
    // 重复副本。复用这一次构建，不额外跑一遍打包。
    metafile: true,
    // 压空白 + 语法折叠，但**不改标识符**。
    // dsh-api-gateway 用 Function.prototype.toString 提取参数名做 RPC 绑定，
    // minify.identifiers 会把参数名改成 a/b/c 从而破坏它；
    // whitespace 与 syntax 都保留形参名（实测 toString 仍是 "(alpha,beta,gamma)"）。
    // 暂不设 mainFields：收益与代价都测不出来，保持默认以减少变量。
    //
    // 官方文档指出编译产物对 import 优先 `"module"`，而 `bun run` / Node 优先
    // `"main"`；依赖里 142 个包同时声明两者，理论上存在「exe 与源码模式加载不同
    // 产物」的偏差。加 `mainFields: ['main','module']` 实测：体积不变（128.5 MB）、
    // 功能全绿（测试 + PTY + web + BUN_BE_BUN），但冷启动 256/257/259 ms，
    // 回退后同一台机器反而 259/269 ms —— 本机噪声大于差异，无法下结论。
    //
    // 也就是说：没有证据表明它修好了什么，也没有证据表明它拖慢了谁。
    // 按「不为测不准的收益增加变量」的取舍保持默认。若将来真的遇到某个包因
    // 字段顺序而行为不一致，再单独加这一行并做前后对比。
    minify: { whitespace: true, syntax: true },
    // 不能用 bytecode（Bun 1.4.5 / 1.4.6 实测）：
    // 字节码编译器不支持顶层 await，报
    //   '"await" can only be used inside an "async" function'
    // 官方文档说大应用能快 2-4 倍，所以专门查过到底有多少处 TLA——只有两处：
    //   dsh/lib/bin.js           `if (import.meta.main) { … await runCli() … }`
    //   dsh/lib/bin-W6I3O0EG.js  `if (import.meta.main) await runCli();`
    // （外加我们自己的 index.ts）。这两处都在 `import.meta.main` 分支里，
    // 被打包成依赖时该值恒为 false，是死代码。
    //
    // 试着把它们整块删掉后重新构建：字节码仍然报
    //   `BuildMessage: Failed to generate bytecode`，
    // 产出的 exe 反而涨到 174 MB 且启动即报
    //   `SyntaxError: import.meta is only valid inside modules`
    // —— 删块破坏了模块形态。也就是说要真正启用字节码，得改写 CLI 分发核心并
    // 反复试错，属于「大范围特殊化」，与本项目的薄垫片层原则冲突，因此不做。
    // 不用 compile.trim：它与 BUN_BE_BUN 不兼容，且保留所需功能后体积反而更大。
    // 实测（Bun 1.4.6 canary）：
    //   trim: true                    106.2 MB，但 BUN_BE_BUN 报 exit 70
    //   trim: { allow: ["run"] }      151.4 MB，仍报 exit 70
    //   trim: { allow: ["run","bundler"] } 152.0 MB，仍报 exit 70
    // 不 trim 是 128.5 MB。dsh 的每个子进程工具（pwsh/glob/grep/run_code）
    // 都靠 BUN_BE_BUN 让 exe 以 Bun 身份跑磁盘脚本，这个能力不能丢。
    //
    // 不用 compile.jitPolicy：实测收益落在噪声里。
    // 放大 tier-up 阈值确实能让 --version 快几毫秒（247 → 238 ms），但
    // p90 反而更差（264 → 280 ms），而且一旦在启动后调 setJITPolicy(1)
    // 恢复交互性能，收益就完全消失（回到 247 ms）。为一个测不准的收益
    // 引入「何时恢复 JIT」的时序耦合不值得。
    compile: {
      outfile: OUTFILE,
      // 关掉两个「Bun 有、官方 Node 没有」的自动加载：
      //   autoloadBunfig  会读取**当前目录**的 bunfig.toml 并执行其中的 preload——
      //                   等于让任何项目往我们的 CLI 里注入代码（实测确实会跑）。
      //   autoloadDotenv  会读取当前目录的 .env。官方 dsh 跑在 Node 上，两者都不做。
      // 二者都影响启动期的行为一致性，不只是几毫秒的问题。
      autoloadBunfig: false,
      autoloadDotenv: false,
      assets: EMBED_ASSETS
        ? [EMBED_STAGE]
        : [],
    },
  })
  for (const log of result.logs) console.error(log)
  if (!result.success) {
    fail('Binary compilation failed')
    process.exit(1)
  }

  const size = statSync(OUTFILE).size
  ok(`Output binary: ${OUTFILE.slice(ROOT.length + 1)} (${mb(size)}, ${((Date.now() - buildStarted) / 1000).toFixed(1)}s)`)

  pruneBundledSources(result.metafile)

  // 最后一步：把整个 dist/ 移进平台包，仓库根不再留下产物。
  process.env.DSHB_BUILD_STEP = '4'
  await runGenerator('package.platform.ts', 5)

  // 打包后再验一遍关键路径。
  //
  // 这些文件不是「锦上添花」：dsh-doc 技能按 DSH_INSTALL_DIR/docs 找资料，
  // 客户端模块清单要靠各包的 lib/client*.js 才建得起来，原生模块少一个就直接
  // 起不来。它们被静默裁掉时页面照样能开、日志也没有错误，所以在交付前拦一道，
  // 让上游升级导致的结构变化当场炸掉，而不是等用户发现功能没了。
  verifyPackagedLayout(join(ROOT, 'packages', `${process.platform}-${process.arch}`, 'dist'))

  endBuild(started)
}

/**
 * 删掉已经内联进 exe 的 `lib/*.js`。
 *
 * 这些文件的字节已经在 bundle 里，运行期不会再从磁盘读第二遍，留着就是纯粹的
 * 重复。判定依据是打包器自己给的 metafile，而不是「lib 目录一律算数」——
 * 子进程闭包里的包必须原样保留，它们会被真实进程按绝对路径 import。
 * @param metafile 编译产物的 metafile；缺失时宁可一个都不删。
 */
function pruneBundledSources(metafile: { inputs: Record<string, unknown> } | null | undefined): void {
  if (metafile === null || metafile === undefined) {
    fail('Compile produced no metafile; keeping every file on disk')
    return
  }
  // metafile 的键是相对仓库根的 node_modules 路径，而磁盘副本在 dist/node_modules 下，
  // 两者要映射到同一棵树才能比对。
  const inlined = new Set(
    Object.keys(metafile.inputs)
      .map(path => path.replaceAll('\\', '/'))
      .filter(path => path.startsWith('node_modules/'))
      .map(path => join(ROOT, 'dist', ...path.split('/')).replaceAll('\\', '/')),
  )
  const closure = subprocessClosure(join(ROOT, 'node_modules'))
  const scope = join(ROOT, 'dist', 'node_modules', SCOPED_DIR)
  if (!existsSync(scope))
    return
  let removed = 0
  let bytes = 0
  const walk = (dir: string, qualified: string): void => {
    if (closure.has(qualified))
      return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, qualified)
        continue
      }
      if (!/\.(?:js|mjs|cjs)$/.test(entry.name))
        continue
      if (!inlined.has(full.replaceAll('\\', '/')))
        continue
      bytes += statSync(full).size
      rmSync(full)
      removed += 1
    }
  }
  for (const entry of readdirSync(scope, { withFileTypes: true })) {
    if (!entry.isDirectory())
      continue
    const lib = join(scope, entry.name, 'lib')
    if (existsSync(lib))
      walk(lib, `${SCOPED_DIR}/${entry.name}`)
  }
  // 删完文件会留下空目录（实测 148 个，例如只含已内联代码的 `<pkg>/lib`）。
  // 空目录不占空间，但交付目录要求「零空文件夹」：它们会让「这个包是不是空了」
  // 这类判断产生歧义，也会出现在 tar 列表里。自底向上逐层删除。
  let dirsRemoved = 0
  const pruneEmptyDirs = (dir: string): boolean => {
    let empty = true
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (!entry.isDirectory()) {
        empty = false
        continue
      }
      if (pruneEmptyDirs(full)) {
        rmdirSync(full)
        dirsRemoved += 1
      }
      else {
        empty = false
      }
    }
    return empty
  }
  for (const entry of readdirSync(scope, { withFileTypes: true })) {
    if (entry.isDirectory())
      pruneEmptyDirs(join(scope, entry.name))
  }
  ok(`Pruned inlined sources: ${count(removed)} files (${mb(bytes)}), ${count(dirsRemoved)} empty dirs`)
}

/**
 * 统计目录体积（跳过符号链接/目录联接，避免把同一批文件数两遍）。
 * @param dir 目录。
 * @returns 字节数。
 */
function directorySize(dir: string): number {
  if (!existsSync(dir))
    return 0
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isSymbolicLink())
      continue
    total += entry.isDirectory()
      ? directorySize(full)
      : statSync(full).size
  }
  return total
}

/**
 * 只在源包确实存在时才校验的交付路径。
 *
 * 这些是平台相关的可选依赖：上游对某些平台（例如 win32-arm64 的 ripgrep、sherpa）
 * 并不发布对应包，此时 dist 里本来就不会有，写死路径只会让构建误报——上一次
 * win32-arm64 的发布就是这样被打回的。源包在 node_modules 里存在，才说明这个平台
 * 应该带上它。
 * @param packageName node_modules 下的包名。
 * @param relative 交付目录里的相对路径。
 * @returns 需要校验的路径；该平台没有这个包时返回 undefined。
 */
function platformPath(packageName: string, relative: string): string | undefined {
  const source = join(ROOT, 'node_modules', ...packageName.split('/'))
  return existsSync(join(source, 'package.json'))
    ? relative
    : undefined
}

/**
 * 校验交付目录里的关键路径。
 * @param dist 平台包里的 dist 目录。
 */
function verifyPackagedLayout(dist: string): void {
  const required = [
    // 文档：官方 npm 布局规定的位置，dsh-doc 技能照此查找。
    'vendor/@deepseek-ai/dsh/docs/user/index.md',
    // 源码与包根 README：dsh-doc 技能读完文档后按需翻实现文件，AI 也直接读它们。
    // 这些文件运行期一个都不会加载，被裁掉时构建与测试全绿——所以在这里点名。
    'vendor/@deepseek-ai/dsh/src/bin.ts',
    'vendor/@deepseek-ai/dsh/README.md',
    'vendor/@deepseek-ai/dsh/package.json',
    // 搜索工具把 rg 当外部进程启动，二进制不在就会在每次 grep 时失败。
    platformPath(
      `@vscode/ripgrep-${process.platform}-${process.arch}`,
      `vendor/@vscode/ripgrep-${process.platform}-${process.arch}/bin/rg${process.platform === 'win32'
        ? '.exe'
        : ''}`,
    ),
    // 语音转写引擎：补丁按绝对路径加载这个 .node。包名里 Windows 写作 win 而不是 win32。
    platformPath(
      `sherpa-onnx-${SHERPA_PLATFORM}-${process.arch}`,
      `vendor/sherpa-onnx-${SHERPA_PLATFORM}-${process.arch}/sherpa-onnx.node`,
    ),
    // 原生模块：Windows 只有 conpty，POSIX 是 pty。
    platformPath(
      'node-pty',
      `vendor/node-pty/prebuilds/${process.platform}-${process.arch}/${process.platform === 'win32'
        ? 'conpty'
        : 'pty'}.node`,
    ),
    // inspector 的开发者工具界面：整棵目录都由 HTTP 发出，少一个 chunk 面板就打不开。
    // 曾经按文件名裁 lib/*.js 时把这里 20 MB 的 chunks 全剪掉了，页面照常、资源全 404。
    'vendor/@deepseek-ai/dsh-experimental-inspector/lib/devtools/entrypoints',
  ]
  const missing = required
    .filter((relative): relative is string => relative !== undefined)
    .filter(relative => !existsSync(join(dist, ...relative.split('/'))))

  // LibreOffice 引擎的平台差异太多，不适合写死路径：包名带平台与 libc 后缀
  // （libreoffice-kit-win32-x64 / -linux-x64-glibc / -darwin-arm64 …），入口在
  // Windows 是 bin/dsoffice.exe，POSIX 的布局和文件名都不一样，靠名字去找只会
  // 在 CI 上翻车（本项目为此连挂了两轮）。
  // 这里改为校验「引擎确实被打进去了」：包存在，且体积达到引擎量级。
  const scoped = join(dist, 'vendor', '@deepseek-ai')
  const engineDirs = existsSync(scoped)
    ? readdirSync(scoped).filter(name => name.startsWith('libreoffice-kit'))
    : []
  const engineMb = engineDirs
    .map(name => directorySize(join(scoped, name)))
    .reduce((max, bytes) => Math.max(max, bytes), 0) / (1024 * 1024)
  if (engineDirs.length === 0 || engineMb < 50)
    missing.push(`vendor/@deepseek-ai/libreoffice-kit* (>50 MB, got ${engineMb.toFixed(1)} MB)`)

  if (missing.length > 0) {
    fail(`Packaged layout is missing: ${missing.join(', ')}`)
    process.exit(1)
  }
  ok(`Packaged layout: ${required.filter(Boolean).length} critical paths + engine (${engineDirs.join(', ')}, ${engineMb.toFixed(0)} MB) present`)

  verifyPublishManifest(dist)
}

/**
 * 校验「发布清单 == dist 目录」。
 *
 * 两者不一致是最难发现的一类问题：本地跑的 dist 与用户装到的 tarball 不同，
 * 而所有测试都只验证前者。已经遇到过一次——dsh-app-boot 自带的
 * node_modules/ajv 在 dist 里、却被 npm pack 无条件丢弃。
 *
 * bun pm pack --dry-run 会逐条列出「将会打包哪些文件」，且不做压缩，比真打包
 * 快两个数量级。这里把它与 dist 里的实际文件集合对比，多一个少一个都中断构建。
 * @param dist 平台包里的 dist 目录。
 */
function verifyPublishManifest(dist: string): void {
  const pkgDir = join(dist, '..')
  // 用正在运行的 bun 可执行文件，而不是 PATH 里的 'bun'：本机与 CI 都未必把
  // 它加进 PATH，找不到时 spawnSync 返回 status=null，看起来像打包失败。
  const result = spawnSync(process.execPath, ['pm', 'pack', '--dry-run'], { cwd: pkgDir, encoding: 'utf8' })
  if (result.status !== 0) {
    // 这条命令依赖 bun 的版本行为，CI 的 macOS runner 上曾经以空 stderr 退出非零。
    // 工具链差异不该拦住发布，真正的清单不一致才拦——所以这里降级为警告，
    // 但把两路输出都打出来，免得失败原因又被吞掉。
    console.log(`  ⚠ Publish manifest check skipped: bun pm pack --dry-run exited ${result.status}`)
    for (const stream of [result.stdout, result.stderr]) {
      const text = (stream ?? '').trim()
      if (text !== '')
        console.log(`      ${text.split('\n').slice(0, 4).join('\n      ')}`)
    }
    return
  }
  const listed = new Set<string>()
  for (const line of (result.stdout ?? '').split('\n')) {
    const match = /^packed\s+\S+\s+(dist\/.+)$/.exec(line.trim())
    if (match !== null)
      listed.add((match[1] ?? '').replaceAll('\\', '/'))
  }
  if (listed.size === 0) {
    fail('bun pm pack --dry-run produced no dist/ entries; packaging rules changed?')
    process.exit(1)
  }
  const actual = new Set<string>()
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isSymbolicLink())
        continue
      if (entry.isDirectory())
        walk(full)
      else
        actual.add(`dist/${relative(pkgDir, full).split(sep).slice(1).join('/')}`)
    }
  }
  walk(dist)

  // 按小写比对：macOS 的文件系统大小写不敏感，pack 的输出与 readdir 拿到的
  // 路径大小写可能不同（undici 的 EventSource 目录就踩到过），那属于同一条路径。
  const fold = (paths: Iterable<string>): Map<string, string> => {
    const map = new Map<string, string>()
    for (const path of paths) map.set(path.toLowerCase(), path)
    return map
  }
  const listedByFold = fold(listed)
  const actualByFold = fold(actual)
  const dropped = [
    ...actualByFold.keys(),
  ].filter(key => !listedByFold.has(key)).map(key => actualByFold.get(key) ?? key)
  const extra = [
    ...listedByFold.keys(),
  ].filter(key => !actualByFold.has(key)).map(key => listedByFold.get(key) ?? key)
  if (dropped.length > 0 || extra.length > 0) {
    const detail = [
      dropped.length > 0
        ? `dropped by pack (${dropped.length}): ${dropped.slice(0, 5).join(', ')}`
        : '',
      extra.length > 0
        ? `only in pack (${extra.length}): ${extra.slice(0, 5).join(', ')}`
        : '',
    ].filter(Boolean).join(' | ')
    fail(`Publish manifest does not match dist: ${detail}`)
    process.exit(1)
  }
  ok(`Publish manifest: ${listed.size} files, identical to dist`)
}
