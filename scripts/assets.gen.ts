// 构建期：把运行期必须从真实磁盘读取的文件复制到 dist/node_modules。
//
// 宿主 JS 已经打进 exe，磁盘上只需要「会被按路径读取」的东西：
//   - package.json         profile 解析、插件元数据、兼容性检查
//   - cordis.patch.yml     profile 层
//   - lib/client*.js       浏览器端 bundle（由 web 服务器按路径读出）
//   - dist/**              前端静态资源
//   - locale / presets / 图标等非 JS 资源
//   - LibreOffice 引擎     整包复制：里面全是 exe/dll/字体，不能按扩展名过滤
// 源码、sourcemap、类型声明、文档、测试都不进分发目录；一个文件都不剩的包整包跳过。
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { embedCompanions } from '../preload/patches/embed.ts'
import { LOAD_PATCH_GROUPS } from '../preload/patches/index.ts'
import { applyPatchGroup } from '../preload/utils/patch.ts'
import { PLATFORM_TARGETS } from './platforms.ts'
import { count, mb, ok, step } from './report.ts'

/**
 * ── 打包策略（要调打包行为，改这一段）─────────────────────────
 */

/** 作用域目录名：本项目的包都挂在它下面。 */
export const SCOPED_DIR = '@deepseek-ai'

/** 作用域前缀，包全名用这个形式。 */
export const SCOPED_PREFIX = `${SCOPED_DIR}/`

/**
 * 永不嵌入的前缀：命中这些前缀的包一律整包落到 vendor/，不参与 compile.assets。
 *
 * 为什么整包保留而不按扩展名挑：挑拣已经栽过三次——docs/ 被剪掉让 dsh-doc
 * 找不到资料、包根 README.md 被剪掉让技能第一步落空、lib/devtools 被剪掉让
 * inspector 面板资源全 404，三次构建与测试都是绿的。
 */
export const NEVER_EMBED_PREFIXES: readonly string[] = [SCOPED_PREFIX]

/** 整包复制时仍剔除的产物后缀：运行期绝不可能加载。 */
export const ARTIFACT_SUFFIXES: readonly string[] = [
  '.map',
  '.d.ts',
  '.tsbuildinfo',
  '.pdb',
]

/**
 * 某个包是否永远不嵌入。
 * @param name 包全名（如 @deepseek-ai/dsh-base）。
 * @returns 命中 NEVER_EMBED_PREFIXES 时返回 true。
 */
export function isNeverEmbed(name: string): boolean {
  return NEVER_EMBED_PREFIXES.some(prefix => name.startsWith(prefix))
}

/** 永远不进分发的目录。 */
const SKIPPED_DIRS = new Set([
  'src',
  'tests',
  'test',
  'docs',
  'sources',
  'node_modules',
  '.git',
])

/**
 * 其它平台的预编译产物目录：`prebuilds/<platform>-<arch>/`。
 * 上游按 `prebuilds/${process.platform}-${process.arch}/` 只加载本机那一份，
 * 其余平台的原生二进制是纯多余副本（libreoffice-kit 的 frame-forwarding 就带了 4 份）。
 */
/** 平台目录名，例如 win32-x64 / darwin-arm64。 */
const PLATFORM_DIR = /^(?:win32|darwin|linux)-(?:x64|arm64|ia32|arm)$/

/** 运行期会被读取的文件类型（整包复制的包不受此限制）。 */
const KEPT_EXTENSIONS = new Set([
  '.json',
  '.yml',
  '.yaml',
  '.svg',
  '.png',
  '.ico',
  // 前端引导页与品牌图：由 /plugins/<pkg>/assets/* 路由流式返回。
  '.webp',
  '.avif',
  '.jpg',
  '.jpeg',
  '.gif',
  '.css',
  '.woff',
  '.woff2',
  '.wasm',
  // Worker 入口脚本：上游用 new URL('./worker.cjs', import.meta.url) 交给
  // Worker 线程加载，必须作为真实文件存在（宿主的 lib/*.js 已打进 exe，
  // 但 worker.cjs 是独立入口，不参与打包）。
  '.cjs',
])

/** 纯文档文件：运行期不会读，留着只会让包看起来「有内容」。 */
const DOC_FILE = /^(?:README|LICENSE|NOTICE|CHANGELOG|AGENTS|CLAUDE)(?:\..*)?$/i

/**
 * 运行期真的会被读取的 Markdown：技能正文（SKILL.md），以及 inspector
 * devtools 的 issue 说明（lib/devtools/models/issues_manager/descriptions/*.md）。
 * 其余 .md（README、CHANGELOG、第三方包的 doc/）只是文档，代码里即使出现
 * 也只是注释里的链接，运行期读不到文件。
 */
// references/*.md 是 dsh-creation-recommendations 用 import.meta.resolve 定位的
// UI 参考文档（main-page.md / session-tab.md / sidebar-entry.md / sidebar-right.md），
// 属于运行期资源而不是包文档。漏掉它们会让创建推荐面板读不到提示词。
const RUNTIME_MARKDOWN = /(?:^|[\\/])(?:SKILL\.md|descriptions[\\/][^\\/]*\.md|references[\\/][^\\/]*\.md)$/i

/**
 * 按路径读取的资源目录：包里的 skills/ 与 assets/ 存放提示词、技能正文与脚手架模板，
 * 代码用 `new URL('../skills/xxx.md', import.meta.url)` 直接读，文件名不固定，
 * 所以整个目录都要保留（不能只认 SKILL.md）。
 */
// resources/ 是同一类资源目录：dsh-session-persistence-sqlite 把建表与查询语句
// 存成 resources/sql/*.sql，运行时用
//   new URL(`../resources/sql/${name}.sql`, import.meta.url)
// 读出来交给 SQLite。文件名不固定且扩展名不在白名单里，必须整目录保留，
// 否则插件启动时就抛「SQL file ... cannot be read」。
const RUNTIME_RESOURCE_DIRS = /(?:^|[\\/])(?:skills|assets|resources)[\\/]/i

/**
 * 技能模板目录里的任意文件都要留：dsh-doc 技能把 templates/ 整个复制给用户当脚手架，
 * 里面有 index.js、preview.svg、DETAIL.md 等，扩展名不在白名单里。
 */
const RUNTIME_TEMPLATE_DIRS = /(?:^|[\\/])templates[\\/]/i

/**
 * 当前平台的原生引擎包名；其它平台的引擎不随本次构建分发。
 *
 * 必须查 PLATFORM_TARGETS，不能靠 `libreoffice-kit-<os>-<arch>` 拼：Linux 的
 * 实际包名带 libc 后缀（`libreoffice-kit-linux-x64-glibc`），拼出来的名字在
 * node_modules 里不存在，引擎于是永远进不了 FULL_COPY，被打成几百 KB 的壳——
 * 发布出去的 Linux 包里没有可用的 Office 引擎，而构建和测试都是绿的。
 * 这个坑是构建末尾的关键路径校验在 CI 上抓到的。
 */
export const ENGINE_PACKAGE = PLATFORM_TARGETS.find(
  target => target.os === process.platform && target.cpu === process.arch,
)?.engine.replace(/^@deepseek-ai\//, '')
?? `libreoffice-kit-${process.platform}-${process.arch}`

/** 需要整包复制的包：引擎目录里是 exe/dll/字体，扩展名过滤会把它们全剪掉。 */
export const FULL_COPY: ReadonlySet<string> = new Set(['libreoffice-kit', ENGINE_PACKAGE])

/**
 * 安装锚点包：dsh 自身、全部 bundle，以及 bundle patch 引用的插件。
 *
 * 上游 dsh-app-boot 用 `createRequire(安装锚点).resolve.paths()` 从 dsh 的
 * package.json 出发按包名找 bundle，再按包名解析 patch 里的每个插件。
 * 这意味着它们必须**同桌吃饭**：都在 vendor/ 里且 lib 完整，否则
 * 要么 bundle 被跳过，要么插件解析到旧副本被禁用——服务能起，但 Web UI
 * 与核心插件全没。
 */
const BUNDLE_DIR = join(import.meta.dir, '..', 'node_modules')
const BUNDLES = bundlePackages(BUNDLE_DIR)
export const ANCHOR_PACKAGES: ReadonlySet<string> = new Set([
  'dsh',
  ...BUNDLES,
  ...bundlePluginPackages(BUNDLE_DIR, BUNDLES),
])

/** 即使只剩清单也必须保留的包：锚点包缺了 lib 就无法被按包名解析。 */
const ALWAYS_KEPT = new Set(ANCHOR_PACKAGES)

/**
 * 由 exe 内的主模块按裸包名 require、且带原生二进制的包。
 *
 * dsh-subprocess-local 的 index.js 用 `createLazyRequire('node-pty', import.meta.url)`
 * 加载它，而 index.js 本身在 exe 里（只有 runner.js 落磁盘），所以子进程闭包
 * 的 BFS 走不到 node-pty。它的 conpty.node / pty.node 是真实原生模块，
 * 不能嵌入，必须整包留在磁盘上——否则终端报
 * `Failed to get conpty.node module handle, error code: 126`。
 */
export const NATIVE_LAZY_PACKAGES: ReadonlySet<string> = new Set([
  'node-pty',
])

/**
 * 这些包的 lib/*.js 会被当作子进程脚本启动，必须留在磁盘上。
 * dsh-sandbox-windows-acl 还带 assets/（ACL 诊断技能），它用 import.meta.url
 * 定位资源目录，嵌入后路径会变成虚拟根，所以整包留在磁盘。
 */
const KEEP_LIB_JS = new Set([
  'dsh-sandbox-windows-acl',
  'dsh-ptc-runtime-node',
  // dsh-subprocess-local 的 runner 以 [bun, lib/runner.js] 启动，
  // 且 spawnRunnerInvocation() 用 import.meta.resolve 定位它——编译产物里解析不到，
  // 必须让这个包的真实文件留在磁盘上。
  'dsh-subprocess-local',
])

/**
 * 前端按 HTTP 路由读取静态资源的包。
 *
 * dsh-client-modules 用 `createRequire(manifestPath).resolve('<pkg>/assets/<file>')`
 * 定位文件，再用 `createReadStream(file)` 流式返回。这两步都要求**真实磁盘文件**：
 * createReadStream 读不到 B:/~BUN 里的嵌入资产，createRequire 也只认真实 node_modules。
 * 所以带 assets/ 的前端包必须整包留在磁盘上，否则 /plugins/<pkg>/assets/* 一律 404。
 */
const HTTP_ASSET_PACKAGES = new Set([
  'dsh-client-ui-settings-account',
  'dsh-client-ui-brand-official',
])

/**
 * 必须留在磁盘上的包：它们要么由真实子进程按磁盘路径启动（PTC worker、沙箱
 * runner），要么是 190 MB 的原生引擎。其余资源都嵌进可执行文件。
 *
 * 子进程用真实 Node 跑，按磁盘路径解析 import，所以它们的整个依赖闭包
 * （@deepseek-ai/* 那 30 多个包）也必须留在磁盘上，见 diskOnlyPackages()。
 *
 * ## 嵌入与否的判定规则
 *
 * 编译产物把资源放在虚拟根（B:/~BUN/root/node_modules），节点 fs 能读，
 * 但**解析类 API 会失败**。实测（Bun 1.4.5，exe 内执行）：
 *
 * | 用法 | 嵌入后 | 结论 |
 * | --- | --- | --- |
 * | `createRequire(import.meta.url)("pkg")` | 正常 | 可嵌入，bundler 已打包 |
 * | `createRequire(...).resolve("pkg")` | Cannot find module | 必须落磁盘 |
 * | `createRequire(...).resolve.paths(pkg)` | 空数组 | 必须落磁盘 |
 * | `import.meta.resolve("pkg/sub")` | 解析到真实 node_modules 而非虚拟根 | 目标必须落磁盘 |
 * | `readFileSync(join(import.meta.dir, ...))` | 正常（虚拟根可读） | 可嵌入 |
 * | 子进程按磁盘路径启动脚本 | 虚拟根不可执行 | 必须落磁盘 |
 *
 * 所以「用 resolve 定位资源」和「被当作脚本启动」这两类必须进本集合；
 * 只是 require 模块的包可以放心嵌入。
 */
export const DISK_ONLY: ReadonlySet<string> = new Set([
  ...FULL_COPY,
  ...KEEP_LIB_JS,
  ...HTTP_ASSET_PACKAGES,
  // 锚点包需要真实目录（profile 按包名解析 bundle），但不需要 lib/：
  // 这些模块已经 bundle 进 exe。只保留 package.json、cordis.patch.yml、
  // locale/assets，以及浏览器要下载的 lib/client*.js（HTTP 路由按真实路径
  // 流式返回）。早期这项优化栽在 vendor 命名上——解析链断掉导致客户端模块
  // 清单为空——现在二进制启动时会建 node_modules 联接，前提已经成立。
  ...ANCHOR_PACKAGES,
])

/** 项目根目录。 */
const ROOT = join(import.meta.dir, '..')

/** 嵌入暂存目录名；相对路径与 dist/node_modules 一致，嵌入后落在 <虚拟根>/node_modules。 */
export const EMBED_STAGE_DIR = join('.temp', 'embed-stage', 'node_modules')

/**
 * 整包复制里仍然要剔除的纯源码文件。
 * 这些包因为含二进制/字体等非 JS 资源必须整包复制，但 TypeScript 源码、
 * C++ 源码、测试用例运行期一律读不到，留着只是让分发目录变大。
 */
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|cc|hh|cpp|hpp|cxx|hxx|inc|asm|S|def|pdb|lib)$/i

/** 整包复制里要剔除的源码/测试目录。 */
const SOURCE_DIRS = new Set([
  'tests',
  'test',
  '__tests__',
  'src',
  'vendor',
  'sources',
  'CMakeLists.txt',
])

/**
 * 第三方包里用不到的入口目录：宿主只按裸包名 import 主入口，
 * 这些子路径（旧大版本、语言包、文档、类型定义）运行期永远解析不到。
 * 键是包名，值是要跳过的包内相对路径前缀。
 */
const UNUSED_SUBPATHS: Readonly<Record<string, readonly string[]>> = {
  // node-pty 的 third_party/ 是 conpty 的 C++ 源码与各版本预编译产物（2.3 MB），
  // build/ 是 node-gyp 的中间产物（1.1 MB）。两者都只在**构建期**用得到：
  // 运行期 lib/utils.js 回退链是 build/Release → build/Debug → prebuilds/<platform>，
  // 而 preload/patches/node-pty.ts 已经把这条链改成直接用 prebuilds/<platform>，
  // 所以前两级永远不会被访问。
  'node-pty': [
    'third_party/',
    'build/',
    'src/',
    'scripts/',
    'binding.gyp',
  ],
  'zod': [
    'v3/', // 宿主只用裸 "zod"（v4），v3 是给旧代码的兼容入口
    'mini/',
    'v4-mini/',
    'locales/',
    'v4/locales/', // 129 个语言包，宿主不加载
    'compile.js',
    'compile.cjs',
    'compile.d.cts',
  ],
  'undici': [
    'docs/',
    'types/',
    'scripts/',
  ],
}

/**
 * 子进程会以 [bun, lib/xxx.js] 的形式在磁盘上真实运行这三个脚本。
 * 它们 import 的每个包都必须真实存在，否则启动即报 MODULE_NOT_FOUND。
 */
const SUBPROCESS_ENTRIES = [
  '@deepseek-ai/dsh-ptc-runtime-node/lib/process.js',
  '@deepseek-ai/dsh-sandbox-windows-acl/lib/runner.js',
  '@deepseek-ai/dsh-subprocess-local/lib/runner.js',
]

/**
 * 判断一个文件是否要复制。
 * @param parts 相对包目录的路径分段。
 * @param fullCopy 该包是否整包复制。
 * @param keepLibJs 该包的 lib/*.js 是否要作为子进程脚本保留。
 */
export function keep(parts: readonly string[], fullCopy: boolean, keepLibJs = false): boolean {
  // 包根目录的 README 一律保留。
  //
  // dsh-doc 技能的查找顺序是「先读这个包的 README.md，再读 src/ 下的实现文件」，
  // 所以 README 是它认知一个包的第一手材料。这里只放行包根下的 README（含
  // README.zh.md 这类带语言后缀的版本），目录里的其它 Markdown 仍按文档过滤。
  if (parts.length === 1 && /^README(?:\.[\w-]+)?\.md$/i.test(parts[0] ?? ''))
    return true
  // 只保留本平台的预编译产物，其它平台的目录整目录跳过。
  //
  // parts 已经按分隔符拆开，所以这里要找的是「prebuilds 之后的那一段」，
  // 例如 ["prebuilds", "darwin-arm64", "pty.node"] 里的 "darwin-arm64"。
  // 早先直接拿正则去匹配单个 path 段，而正则要求以 "prebuilds/" 开头，
  // 于是永远匹配不上，六个平台的产物全被打进了发布包。
  const prebuild = parts.indexOf('prebuilds')
  if (prebuild !== -1) {
    const platform = parts[prebuild + 1]
    if (platform !== undefined && PLATFORM_DIR.test(platform)
      && platform !== `${process.platform}-${process.arch}`) {
      return false
    }
  }
  // 嵌套的 node_modules 一律不复制。
  //
  // npm/bun 打包会无条件丢弃任何名为 node_modules 的目录，所以留在 dist 里只会
  // 造成「本地跑通、发布缺件」：实测 dsh-app-boot 带了 0.37 MB 的 ajv，而它的
  // 代码早已 bundle 进 exe（exe 里有 175 处 ajv 标记）。与其让 dist 与 tarball
  // 不一致，不如两边都没有。
  if (parts.includes('node_modules'))
    return false
  // 文档目录整棵保留。
  //
  // 官方 npm 布局规定文档在 <DSH_INSTALL_DIR>/docs/...，而 DSH_INSTALL_DIR 就是
  // @deepseek-ai/dsh 这个包目录；dsh-doc 技能照着这条路径找资料。文档必须留在
  // 磁盘上：AI 常用的 pwsh / bash / grep 都是真实进程，读不到 exe 里的虚拟文件，
  // 只有进程内的 read 工具读得到。所以 docs/ 不进嵌入，也不做裁剪。
  if (parts[0] === 'docs')
    return true
  // 整包复制优先：闭包里的包要能被真实 import。
  if (fullCopy) {
    const name = parts[parts.length - 1] ?? ''
    // 只剔运行期绝不可能加载的产物；Markdown 一律保留——文档被漏掉时功能是
    // 静默消失的，而它们加起来只有几 MB。
    if (ARTIFACT_SUFFIXES.some(suffix => name.toLowerCase().endsWith(suffix)))
      return false
    // koffi 的入口就在 src/koffi/ 下，那个目录必须留；
    // 其余 src / vendor / sources 只放源码与测试，运行期读不到。
    const inKoffiEntry = parts[0] === 'src' && parts[1] === 'koffi'
      && (name.endsWith('.cjs') || name.endsWith('.js'))
    if (inKoffiEntry)
      return true
    // 技能模板目录要整目录保留（脚手架会被原样复制给用户）。
    if (RUNTIME_TEMPLATE_DIRS.test(parts.join('/')))
      return true
    if (parts.some(part => SOURCE_DIRS.has(part)))
      return false
    return !SOURCE_FILE.test(name)
  }
  // 技能模板目录整目录保留，要放在 SKIPPED_DIRS 之前：
  // 模板里的 docs/ 是给用户看的说明，不是包自身的文档。
  if (RUNTIME_TEMPLATE_DIRS.test(parts.join('/')))
    return true
  if (parts.some(part => SKIPPED_DIRS.has(part)))
    return false
  const name = parts[parts.length - 1] ?? ''
  if (/\.(?:map|d\.ts|tsbuildinfo)$/i.test(name))
    return false
  // 只剔除纯文档；SKILL.md / descriptions/*.md 这类被运行期读取的保留。
  if (DOC_FILE.test(name) && !RUNTIME_MARKDOWN.test(parts.join('/')))
    return false
  if (keepLibJs && parts[0] === 'lib' && name.endsWith('.js'))
    return true
  // 技能包按路径读取 assets/ 下的脚本（例如 ACL 诊断技能的 .ps1），
  // 它们不是 KEPT_EXTENSIONS 里的类型，但运行期会 readFileSync。
  if (parts[0] === 'assets')
    return true
  // resources/ 与 assets/ 同理：包把运行期按路径读的数据放在这里，
  // 文件名与扩展名都不固定（sqlite 存的是 resources/sql/*.sql）。
  if (RUNTIME_RESOURCE_DIRS.test(parts.join('/')))
    return true
  // 技能模板目录整目录保留：dsh-doc 技能把 templates/ 原样复制成用户脚手架，
  // 里面有 index.js / preview.svg / DETAIL.md 等不在白名单里的扩展名。
  if (RUNTIME_TEMPLATE_DIRS.test(parts.join('/')))
    return true
  if (name === 'package.json')
    return true
  if (parts.includes('dist'))
    return true
  if (name === 'cordis.patch.yml')
    return true
  if (/^client.*\.js$/.test(name))
    return true
  // devtools 整个目录都通过 HTTP 发给浏览器（inspector 的开发者工具 UI）：
  // 里面的 chunks/*.js、entrypoints/*/*.js 有 20 MB 左右，按名字判断会全部误剪，
  // 结果是面板能打开、内部资源全 404。所以按目录整体放行。
  if (parts[0] === 'lib' && parts[1] === 'devtools')
    return true
  // Markdown 只放行运行期会读的那几种，其余（README/CHANGELOG/doc）不进分发。
  if (/\.md$/i.test(name)) {
    const path = parts.join('/')
    return RUNTIME_MARKDOWN.test(path) || RUNTIME_RESOURCE_DIRS.test(path)
  }
  const dot = name.lastIndexOf('.')
  return dot !== -1 && KEPT_EXTENSIONS.has(name.slice(dot).toLowerCase())
}

/** 非当前平台的引擎包直接跳过。 */
export function skipPackage(name: string): boolean {
  return name.startsWith('libreoffice-kit-') && name !== ENGINE_PACKAGE
}

/**
 * 一个包最终是否进分发目录。
 * @param packageName 包名。
 * @param kept 该包保留的文件（相对路径）。
 */
export function keepPackage(packageName: string, kept: readonly string[]): boolean {
  if (kept.length === 0)
    return false
  // 只剩 package.json 的包对运行期没有意义（宿主 JS 已在 exe 内），整包剔除。
  return !(kept.length === 1 && kept[0] === 'package.json' && !ALWAYS_KEPT.has(packageName))
}

/**
 * 把「可以嵌进可执行文件」的资源复制到暂存目录。
 * 判据是「运行期是否需要真实磁盘路径」：LibreOffice 引擎与两个子进程脚本必须留在
 * 磁盘上，其余（包清单、cordis.patch.yml、client*.js、前端静态文件、locale、preset、
 * 图标、Markdown）都能从 Bun 的虚拟文件系统读取。
 * @returns 复制了多少文件、多少字节。
 */
export function stageEmbeddable(
  keptPackages: ReadonlyMap<string, readonly string[]>,
  diskOnly: ReadonlySet<string>,
): { files: number, bytes: number } {
  const stage = join(ROOT, EMBED_STAGE_DIR)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  let files = 0
  let bytes = 0
  for (const [name, relativePaths] of keptPackages) {
    // 必须留在磁盘上的包不参与嵌入（LibreOffice 引擎、子进程闭包）。
    if (diskOnly.has(name))
      continue
    for (const relativePath of relativePaths) {
      const destination = join(stage, ...name.split('/'), ...relativePath.split('/'))
      mkdirSync(dirname(destination), { recursive: true })
      copyFileSync(join(ROOT, 'node_modules', ...name.split('/'), ...relativePath.split('/')), destination)
      files += 1
      bytes += statSync(destination).size
    }
  }
  return { files, bytes }
}

/** 递归收集一个包里要复制的文件（相对路径，`/` 分隔）。 */
function collect(packageDir: string, fullCopy: boolean, keepLibJs: boolean): string[] {
  const kept: string[] = []
  const stack = [packageDir]
  while (stack.length > 0) {
    const current = stack.pop() as string
    const stat = statSync(current)
    if (stat.isDirectory()) {
      for (const child of readdirSync(current)) stack.push(join(current, child))
      continue
    }
    const parts = relative(packageDir, current).split(sep)
    if (keep(parts, fullCopy, keepLibJs))
      kept.push(parts.join('/'))
  }
  return kept
}

if (import.meta.main) {
  const SOURCE = join(ROOT, 'node_modules', SCOPED_DIR)
  const TARGET = join(ROOT, 'dist', 'node_modules', SCOPED_DIR)

  let packages = 0
  let skipped = 0
  let files = 0
  let bytes = 0
  // 先清空：裁剪规则会随上游变化，留着上一轮的产物会让「已删除」的文件继续分发。
  rmSync(join(ROOT, 'dist', 'node_modules'), { recursive: true, force: true })
  mkdirSync(TARGET, { recursive: true })

  // 子进程脚本要真实解析 import，它们的依赖闭包必须原样落到磁盘上。
  const closure = subprocessClosure(join(ROOT, 'node_modules'))

  /** 每个包最终保留哪些文件；嵌入阶段复用同一份清单。 */
  const keptPackages = new Map<string, readonly string[]>()
  /** 必须留在磁盘上的包（含子进程闭包）。 */
  const diskOnly = diskOnlyPackages(join(ROOT, 'node_modules'), closure)

  for (const entry of readdirSync(SOURCE, { withFileTypes: true })) {
    if (!entry.isDirectory())
      continue
    const packageDir = join(SOURCE, entry.name)
    if (!existsSync(join(packageDir, 'package.json')))
      continue
    if (skipPackage(entry.name)) {
      skipped += 1
      continue
    }
    const qualified = SCOPED_PREFIX + entry.name
    const inClosure = closure.has(qualified)
    // 作用域包一律整包复制：只剔 .map / .d.ts / .tsbuildinfo / .pdb 这类
    // 运行期绝不可能加载的产物，不再按扩展名白名单挑拣。
    const kept = collect(packageDir, true, KEEP_LIB_JS.has(entry.name) || inClosure)
    if (!keepPackage(entry.name, kept)) {
      skipped += 1
      continue
    }
    keptPackages.set(qualified, kept)
    // 能嵌进 exe 的包不进磁盘：磁盘只留必须按真实路径存在的那几个。
    if (!diskOnly.has(qualified)) {
      skipped += 1
      continue
    }
    for (const relativePath of kept) {
      const destination = join(TARGET, entry.name, ...relativePath.split('/'))
      copyPatched(join(packageDir, ...relativePath.split('/')), destination)
      files += 1
      bytes += statSync(destination).size
    }
    packages += 1
  }

  // 闭包里的非作用域包（yaml / koffi / acorn / birpc …）只给子进程脚本用，
  // 子进程按真实路径解析 import，所以它们必须留在磁盘上。
  const rootTarget = join(ROOT, 'dist', 'node_modules')
  // 非作用域包（yaml / koffi / node-pty …）必须留在磁盘上：
  // 闭包里的那些给子进程脚本用，NATIVE_LAZY_PACKAGES 里的由 exe 内主模块
  // 按裸包名 require 且带原生二进制，两者都要求真实文件。
  const barePackages = new Set([
    ...closure,
    ...NATIVE_LAZY_PACKAGES,
  ])
  for (const name of [...barePackages].sort()) {
    if (name.startsWith('@'))
      continue
    const packageDir = join(ROOT, 'node_modules', name)
    if (!existsSync(join(packageDir, 'package.json')))
      continue
    const skip = UNUSED_SUBPATHS[name] ?? []
    const kept = collect(packageDir, true, false)
      .filter(relativePath => !skip.some(prefix => relativePath.startsWith(prefix)))
    keptPackages.set(name, kept)
    for (const relativePath of kept) {
      const destination = join(rootTarget, name, ...relativePath.split('/'))
      copyPatched(join(packageDir, ...relativePath.split('/')), destination)
      files += 1
      bytes += statSync(destination).size
    }
    packages += 1
  }

  // 原生扩展的伴生动态库：内嵌的 .node 释放后按 PATH 查找，所以放在 exe 同目录。
  let companions = 0
  for (const source of embedCompanions) {
    copyFileSync(source, join(ROOT, 'dist', basename(source)))
    companions += 1
  }

  // 嵌入暂存：compile.assets 只有包含列表、没有排除项，所以把「可以嵌进 exe」的
  // 那部分单独复制一份，构建时整体嵌入；磁盘上只留必须按真实路径存在的东西。
  const staged = stageEmbeddable(keptPackages, diskOnly)

  step('Static Assets', 'assets')
  ok(`Scanned disk: ${count(packages)} packages, ${count(files)} files (${mb(bytes)}), skipped ${count(skipped)} packages`)
  ok(`Native deps: engine ${ENGINE_PACKAGE}, ${count(companions)} companion libs`)
  ok(`Embedded assets: ${count(staged.files)} files (${mb(staged.bytes)}) -> ${EMBED_STAGE_DIR}`)
}

/**
 * 复制一个文件到分发目录；JS 文件先过一遍构建期补丁。
 *
 * 磁盘上的 JS（子进程脚本、按路径读取的模块）不会被 Bun 的构建插件处理，
 * 所以这里复用同一张补丁表——否则 exe 内的代码是打过补丁的，磁盘上的却没有，
 * 两者行为不一致（例如 sandbox runner 的 import.meta.resolve 回退）。
 * @param source 源文件绝对路径。
 * @param destination 目标文件绝对路径。
 */
function copyPatched(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true })
  if (!/\.(?:js|cjs|mjs)$/.test(source)) {
    copyFileSync(source, destination)
    return
  }
  const code = readFileSync(source, 'utf8')
  let patched = code
  for (const group of LOAD_PATCH_GROUPS) {
    if (!group.filter.test(source))
      continue
    patched = applyPatchGroup(group, patched, source).code
  }
  if (patched === code)
    copyFileSync(source, destination)
  else
    writeFileSync(destination, patched)
}

// ── 打包实现 ──────────────────────────────────────────────────

/**
 * bundle 包：带 cordis.patch.yml 的包，profile 按包名解析它们来组装插件树。
 *
 * 判据是文件本身而不是硬编码名单：上游随时会新增 bundle（例如
 * dsh-client-ui-connectors），写死名单会让新 bundle 静默缺失。
 * 缺了 lib 就报 "cannot resolve profile bundle"，profile 被跳过。
 *
 * @param rootDir 项目的 node_modules。
 * @returns bundle 包名（不含作用域前缀）。
 */
function bundlePackages(rootDir: string): Set<string> {
  const names = new Set<string>()
  const scope = join(rootDir, SCOPED_DIR)
  if (!existsSync(scope))
    return names
  for (const entry of readdirSync(scope, { withFileTypes: true })) {
    if (!entry.isDirectory())
      continue
    if (existsSync(join(scope, entry.name, 'cordis.patch.yml')))
      names.add(entry.name)
  }
  return names
}

/**
 * bundle patch 里 insert 的插件名。
 *
 * profile 组装时按包名逐个解析这些插件（resolveBundleDir → 磁盘查找）。
 * 它们不在 vendor 里就会落到别处的旧副本，触发
 * `Plugin @deepseek-ai/dsh-session@0.2.2-rc.1 is incompatible with dsh 0.2.3-alpha.3`
 * 这类版本错配，插件被禁用、依赖它的服务全部拿不到。
 *
 * @param rootDir 项目的 node_modules。
 * @param bundles bundle 包名。
 * @returns patch 引用的包名（不含作用域前缀）。
 */
function bundlePluginPackages(rootDir: string, bundles: ReadonlySet<string>): Set<string> {
  const names = new Set<string>()
  const scope = join(rootDir, SCOPED_DIR)
  for (const bundle of bundles) {
    const patchFile = join(scope, bundle, 'cordis.patch.yml')
    if (!existsSync(patchFile))
      continue
    const text = readFileSync(patchFile, 'utf8')
    for (const match of text.matchAll(/name:\s*['"]?(@deepseek-ai\/[^\s'"#]+)['"]?/g)) {
      const spec = match[1]
      if (spec === undefined)
        continue
      // 去掉子路径导出（dsh-plugin-manager/tools -> dsh-plugin-manager）。
      const parts = spec.split('/')
      const name = parts[1]
      if (name !== undefined)
        names.add(name)
    }
  }
  return names
}

/**
 * 磁盘保留集 = 固定名单 + 裸包 + 子进态闭包。
 *
 * 集合里的名字直接与 keptPackages 的键比对，所以必须**原样**写出包在
 * node_modules 里的名字：
 *   - 作用域包是 `@deepseek-ai/dsh-base`
 *   - 裸包是 `node-pty`、`koffi`、`yaml`、`undici`
 *
 * 早先无条件给 DISK_ONLY 里的名字补 `@deepseek-ai/` 前缀，裸包于是永远匹配
 * 不上，被当成「可嵌入」再打进 exe 一份——同一批文件在 vendor/ 里已经有一份
 * （裸包是无条件落盘的），实测重复 3.7 MB。
 *
 * @param rootDir 项目的 node_modules。
 * @param closure 预先算好的子进程闭包；不传则现算。
 * @returns 需要留在磁盘上的包名（作用域包带前缀，裸包不带）。
 */
export function diskOnlyPackages(rootDir: string, closure?: ReadonlySet<string>): Set<string> {
  const names = new Set<string>()
  // 命中 NEVER_EMBED_PREFIXES 的包一律落盘，理由见该常量的注释。
  for (const name of readdirSync(rootDir)) {
    if (!name.startsWith('@')) {
      if (existsSync(join(rootDir, name, 'package.json')))
        names.add(name)
      continue
    }
    for (const scoped of readdirSync(join(rootDir, name))) {
      const qualified = `${name}/${scoped}`
      if (isNeverEmbed(qualified) && existsSync(join(rootDir, name, scoped, 'package.json')))
        names.add(qualified)
    }
  }
  for (const name of DISK_ONLY) {
    // 裸包在 node_modules 顶层，加了作用域前缀就找不到；作用域短名才需要补。
    names.add(existsSync(join(rootDir, name, 'package.json'))
      ? name
      : SCOPED_PREFIX + name)
  }
  // 闭包里的包全部落盘：子进程按真实路径解析 import。闭包同时含作用域包与裸包。
  for (const name of closure ?? subprocessClosure(rootDir))
    names.add(name)
  for (const name of NATIVE_LAZY_PACKAGES)
    names.add(name)
  return names
}

/** 从源码里抽出所有模块说明符：静态 import/export、动态 import()、createLazyRequire()。 */
function specifiersOf(code: string): string[] {
  const found: string[] = []
  const patterns = [
    /(?:^|\n)\s*(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bcreateLazyRequire\s*\(\s*['"]([^'"]+)['"]/g,
  ]
  for (const pattern of patterns) {
    let match: RegExpExecArray | null = pattern.exec(code)
    while (match !== null) {
      const specifier = match[1]
      if (specifier !== undefined)
        found.push(specifier)
      match = pattern.exec(code)
    }
  }
  return found
}

/** 把说明符解析成磁盘文件；裸包名按 exports/main 映射。 */
function resolveSpecifier(specifier: string, fromFile: string, rootDir: string): string | undefined {
  if (specifier.startsWith('.')) {
    const base = resolve(dirname(fromFile), specifier)
    for (const candidate of [
      base,
      `${base}.js`,
      join(base, 'index.js'),
    ]) {
      if (existsSync(candidate))
        return candidate
    }
    return undefined
  }
  if (specifier.startsWith('node:'))
    return undefined
  const segments = specifier.split('/')
  const packageName = specifier.startsWith('@')
    ? segments.slice(0, 2).join('/')
    : (segments[0] as string)
  const subpath = specifier.slice(packageName.length)
  const packageDir = join(rootDir, ...packageName.split('/'))
  const manifestPath = join(packageDir, 'package.json')
  if (!existsSync(manifestPath))
    return undefined
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    exports?: Record<string, string | Record<string, string>>
    main?: string
  }
  const entry = subpath === ''
    ? manifest.exports?.['.'] ?? manifest.main ?? 'index.js'
    : manifest.exports?.[`.${subpath}`]
  // 条件导出里没有 default 的包（例如 koffi 只有 import/require），
  // 任取一个已声明的目标即可——这里只用来继续遍历依赖，不决定运行期解析。
  const target = typeof entry === 'string'
    ? entry
    : entry?.default ?? entry?.import ?? entry?.require ?? entry?.node
  return target === undefined
    ? undefined
    : join(packageDir, target)
}

/**
 * 收集子进程入口的真实依赖闭包（包名集合）。
 *
 * 关键：按**源码里真实出现的 import** 走，而不是按 package.json 的 dependencies。
 * 后者会把大量只给宿主用、子进程根本 import 不到的包也算进来
 * （实测声明闭包 45 个包，真实闭包只有 15 个）。
 * @param rootDir 项目的 node_modules。
 * @returns 需要留在磁盘上的包名（含作用域前缀）。
 */
export function subprocessClosure(rootDir: string): Set<string> {
  const packages = new Set<string>()
  const visited = new Set<string>()
  const walk = (file: string): void => {
    if (visited.has(file) || !existsSync(file))
      return
    visited.add(file)
    let code: string
    try {
      code = readFileSync(file, 'utf8')
    }
    catch {
      return
    }
    for (const specifier of specifiersOf(code)) {
      const next = resolveSpecifier(specifier, file, rootDir)
      if (next === undefined)
        continue
      // 相对路径不是包，只有裸包名才计入磁盘保留集。
      if (!specifier.startsWith('.') && !specifier.startsWith('node:')) {
        const segments = specifier.split('/')
        const packageName = specifier.startsWith('@')
          ? segments.slice(0, 2).join('/')
          : (segments[0] as string)
        packages.add(packageName)
      }
      walk(next)
    }
  }
  for (const entry of SUBPROCESS_ENTRIES)
    walk(join(rootDir, ...entry.split('/')))
  return packages
}
