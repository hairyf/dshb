// 编译产物的安装目录与包解析。
//
// 编译后 import.meta.url 指向虚拟根目录 B:/~BUN，Bun 的 import.meta.resolve 与
// require.resolve 都无法从真实磁盘的 node_modules 解析裸包名；profile 系统还要对包目录做
// realpath 和 node_modules 查找，虚拟路径一律不成立。
// 这里把「安装目录」和「纯路径探测解析器」挂到 globalThis，供 module-loader 补丁使用。
//
// 源码模式下本文件不做任何事：裸包名本来就能正常解析。
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, delimiter as pathDelimiter, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BUILTIN_PLUGINS as registryBuiltins, LAZY_MODULES as registryLazy } from './generated/builtin-plugins.ts'

/** 静态引入的注册表；见下方使用处的说明。 */
const registry = { BUILTIN_PLUGINS: registryBuiltins, LAZY_MODULES: registryLazy }

declare global {

  var __DSH_BUILTIN_PLUGINS__: Record<string, () => Promise<unknown>> | undefined

  var __DSH_INSTALL_ROOT__: string | undefined

  var __DSH_INSTALL_BASE_URL__: string | undefined

  var __DSH_RESOLVE_SPECIFIER__: ((specifier: string, base?: string) => string | undefined) | undefined

  var __DSH_LAZY_MODULES__: Record<string, unknown> | undefined

  var __DSH_BUN_EXECUTABLE__: string | undefined

  var __DSH_PRELOAD__: string | undefined
  var __DSH_EMBED_ROOT__: string | undefined
}

/** 源码模式：本文件在 <项目>/preload 下，项目根的 node_modules 就在上一级。 */
const sourceRoot = join(import.meta.dir, '..', 'node_modules')
const isSourceMode = existsSync(join(sourceRoot, '@deepseek-ai', 'dsh', 'package.json'))

if (isSourceMode) {
  // PTC worker 以 `bun <process.js>` 启动，只能靠 cwd 发现 bunfig.toml 里的 preload。
  // worker 的 cwd 是 agent 工作目录，未必是项目根；找不到 bunfig 就会漏掉补丁，
  // process.js 的 node:module 导入随即抛 SyntaxError 并立即退出。
  // 记下 preload 入口的绝对路径，由 ptc-launch 补丁在启动参数里显式注入。
  globalThis.__DSH_PRELOAD__ = join(import.meta.dir, 'index.ts')
}

/**
 * 保证 exe 同目录有一个规范的 node_modules 链接指向 vendor。
 *
 * npm/bun 打包会无条件丢弃名为 node_modules 的目录，所以发布包里资源目录只能叫
 * vendor。但 Node 的模块解析链只认 node_modules：名字不对时
 * createRequire().resolve() 与 cordis loader 的 resolveSync 会静默落空，
 * dsh-client-modules 的 locatePkgJson() 返回 undefined，客户端模块清单变空——
 * 页面照常 200，浏览器端一个模块都不加载，日志里没有任何错误。
 *
 * 所以每次启动都重建这个链接（不是只建一次：目录可能被清理，链接也可能被换成
 * 真实目录）。Windows 用 junction（不需要特权），POSIX 用目录符号链接。
 * 只动链接，绝不动 vendor 本身；遇到同名真实目录（不是链接）时保持原样。
 * @param binaryDir exe 所在目录。
 */
function ensureCanonicalModulesLink(binaryDir: string): void {
  const target = resolve(binaryDir, 'vendor')
  const link = resolve(binaryDir, 'node_modules')
  if (!existsSync(join(target, '@deepseek-ai', 'dsh', 'package.json')))
    return
  try {
    const existing = lstatSync(link)
    if (!existing.isSymbolicLink())
      return
    rmSync(link, { recursive: true, force: true })
  }
  catch {}
  try {
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(target, link, 'junction')
  }
  catch {}
}

if (!isSourceMode) {
  /** 调试开关：设置 DSH_BUN_DEBUG=1 打印解析轨迹。 */
  const debug = process.env.DSH_BUN_DEBUG === '1'
  // 资源可以随 exe 一起分发（磁盘），也可以被 --asset 嵌进 exe（虚拟文件系统）。
  // 两者路径形态不同：磁盘上是 <exe 目录>/vendor，嵌入后是 <虚拟根>/node_modules。
  // 发布包里资源目录叫 vendor：npm/bun 打包时无条件排除 node_modules。
  // 先看 exe 同目录有没有真包，没有就退回虚拟根——readFileSync / statSync /
  // createRequire().resolve() 在虚拟根上都能工作，realpath 由 preload/realpath.ts 兜住。
  const embeddedRoot = fileURLToPath(new URL('./node_modules', import.meta.url))
  const binaryDir = dirname(process.execPath)
  ensureCanonicalModulesLink(binaryDir)
  // 链接建好之后两个名字都认：优先 node_modules（规范名），退回 vendor。
  const diskRoot = [
    join(binaryDir, 'node_modules'),
    join(binaryDir, 'vendor'),
  ]
    .find(root => existsSync(join(root, '@deepseek-ai', 'dsh', 'package.json')))
  const installRoot = process.env.DSH_BUN_INSTALL_ROOT ?? diskRoot ?? embeddedRoot
  const requireFromInstall = createRequire(join(installRoot, '@deepseek-ai', 'dsh', 'package.json'))

  /** 包清单缓存：解析一个裸包名会反复探测同一批目录。 */
  const manifests = new Map<string, { exports?: unknown, module?: string, main?: string } | null>()

  function manifestOf(packageDir: string) {
    const cached = manifests.get(packageDir)
    if (cached !== undefined)
      return cached
    let manifest: { exports?: unknown, module?: string, main?: string } | null = null
    try {
      manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
    }
    catch {
      manifest = null
    }
    manifests.set(packageDir, manifest)
    return manifest
  }

  /** 按 package.json 的 exports/main 把子路径映射到包内文件。 */
  function exportTarget(packageDir: string, subpath: string): string | undefined {
    const manifest = manifestOf(packageDir)
    if (manifest === null)
      return undefined
    const key = subpath === ''
      ? '.'
      : `.${subpath}`
    const field = manifest.exports
    let target: string | undefined
    if (typeof field === 'string') {
      if (key === '.')
        target = field
    }
    else if (field !== null && typeof field === 'object') {
      const entry = (field as Record<string, unknown>)[key]
      if (typeof entry === 'string') {
        target = entry
      }
      else if (entry !== null && typeof entry === 'object') {
        const conditions = entry as Record<string, unknown>
        const value = conditions.bun ?? conditions.import ?? conditions.default ?? conditions.require
        if (typeof value === 'string')
          target = value
      }
    }
    if (target === undefined) {
      if (key !== '.')
        target = key.slice(2)
      else target = manifest.module ?? manifest.main ?? 'index.js'
    }
    return join(packageDir, target)
  }

  /** 从某个目录开始向上收集 node_modules 候选目录（模拟 Node 的查找链）。 */
  function nodeModulesChain(from: string): string[] {
    const chain: string[] = []
    let current = from
    while (true) {
      chain.push(join(current, 'node_modules'))
      const parent = dirname(current)
      if (parent === current)
        return chain
      current = parent
    }
  }

  /**
   * 解析裸包名到文件 URL。
   * 只用纯路径计算加目录探测，不触发模块加载，因此在编译产物里同样可用。
   * @param specifier 裸包名或带子路径的包名。
   * @param base 可选的基准 URL（通常是发起 import 的模块地址）；给了就在它的
   *   node_modules 链里找，用于 profile 自己安装的插件（如 dsh-neartoken）。
   */
  function resolveSpecifier(specifier: string, base?: string): string | undefined {
    const parts = specifier.split('/')
    const packageName = specifier.startsWith('@')
      ? parts.slice(0, 2).join('/')
      : (parts[0] ?? specifier)
    const subpath = specifier.slice(packageName.length)

    if (debug)
      console.error('[dsh-bun] resolve base', specifier, '<-', base ?? '(none)')

    const searchPaths: string[] = []
    if (base !== undefined) {
      try {
        const basePath = base.startsWith('file:')
          ? fileURLToPath(base)
          : base
        // base 可能指向目录（profile 根，带结尾分隔符），也可能指向模块文件。
        const startDir = /[\\/]$/.test(basePath)
          ? basePath
          : dirname(basePath)
        searchPaths.push(...nodeModulesChain(startDir))
      }
      catch {
        // base 不是文件路径就忽略。
      }
    }
    searchPaths.push(...(requireFromInstall.resolve.paths(packageName) ?? []))

    for (const searchPath of searchPaths) {
      const packageDir = join(searchPath, packageName)
      if (!existsSync(join(packageDir, 'package.json')))
        continue
      const target = exportTarget(packageDir, subpath)
      if (target === undefined)
        continue
      if (debug)
        console.error('[dsh-bun] resolve', specifier, '->', target)
      return pathToFileURL(target).href
    }
    if (debug)
      console.error('[dsh-bun] resolve', specifier, '-> MISS')
    return undefined
  }

  // 宿主会用 [process.execPath, script.js, ...] 起子进程。编译产物里 process.execPath
  // 就是本 exe，直接跑脚本会被 dsh CLI 当成 profile 名，所以子进程需要以 bun 身份运行。
  //
  // PTC worker 与沙箱 runner 原本依赖 Node 独有的 module.registerHooks，现在由
  // preload/patches/ptc-bun-runtime.ts 在构建期改写掉，两者都能直接在 Bun 上跑，
  // 因此不再需要系统 Node.js —— 整个分发只依赖 dsh.exe 自己。
  //
  // 子进程需要 BUN_BE_BUN=1 才会以 bun 运行时身份执行脚本（而不是走 dsh CLI 的 profile 解析）。
  // 注意不能设在当前进程上：Bun 在 BUN_BE_BUN 下会改变自身的文件写入语义，
  // 导致 dsh 写 profile 目录时 EPERM。所以只记下路径，由各 spawn 点显式传 env。
  globalThis.__DSH_BUN_EXECUTABLE__ = process.execPath

  // 内嵌的 .node 释放到临时目录后 dlopen，伴生动态库按 PATH 查找；
  // 把它们放在 exe 同目录并加进 PATH，原生扩展才能加载完整。
  const exeDir = dirname(process.execPath)
  const pathEntries = (process.env.PATH ?? '').split(pathDelimiter)
  if (!pathEntries.includes(exeDir))
    process.env.PATH = [exeDir, ...pathEntries].join(pathDelimiter)

  // 注册表在文件顶部静态引入：它只是一张 `() => import(...)` 的惰性表，
  // 本身不加载任何插件，静态引入不会拖慢启动。
  const { BUILTIN_PLUGINS, LAZY_MODULES } = registry

  // 可选依赖（node-pty / sharp / koffi / @xterm/*）在 exe 里已打包，但调用方用的是
  // createRequire 的裸包名 require，编译产物解析不到，所以由 lazy-require 补丁查这张表兜底。
  //
  // 表本身是惰性的：这些模块加起来几十 MB（node-pty 26MB、libvips 18MB），
  // 启动时全加载会让每次 CLI 调用多花几百毫秒，而绝大多数命令根本用不到它们。
  // 这里用 getter 表，第一次真正 require 时才求值。
  const lazyModules: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (const [specifier, load] of Object.entries(LAZY_MODULES)) {
    let resolved = false
    let value: unknown
    Object.defineProperty(lazyModules, specifier, {
      enumerable: true,
      configurable: true,
      get() {
        if (!resolved) {
          resolved = true
          try {
            value = load()
          }
          catch (error) {
            if (debug)
              console.error('[dsh-bun] lazy module failed', specifier, String(error))
          }
        }
        return value
      },
    })
  }
  globalThis.__DSH_LAZY_MODULES__ = lazyModules

  globalThis.__DSH_BUILTIN_PLUGINS__ = BUILTIN_PLUGINS
  globalThis.__DSH_INSTALL_ROOT__ = installRoot
  globalThis.__DSH_EMBED_ROOT__ = embeddedRoot
  globalThis.__DSH_INSTALL_BASE_URL__ = pathToFileURL(join(installRoot, '@deepseek-ai', 'dsh', 'index.js')).href
  globalThis.__DSH_RESOLVE_SPECIFIER__ = resolveSpecifier

  if (debug)
    console.error('[dsh-bun] install root', installRoot)
}
