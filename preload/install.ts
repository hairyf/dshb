// 编译产物的安装目录与包解析。
//
// 编译后 import.meta.url 指向虚拟根目录 B:/~BUN，Bun 的 import.meta.resolve 与
// require.resolve 都无法从真实磁盘的 node_modules 解析裸包名；profile 系统还要对包目录做
// realpath 和 node_modules 查找，虚拟路径一律不成立。
// 这里把「安装目录」和「纯路径探测解析器」挂到 globalThis，供 module-loader 补丁使用。
//
// 源码模式下本文件不做任何事：裸包名本来就能正常解析。
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, delimiter as pathDelimiter } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BUILTIN_PLUGINS as registryBuiltins, LAZY_MODULES as registryLazy } from './generated/builtin-plugins.ts'

/** 静态引入的注册表；见下方使用处的说明。 */
const registry = { BUILTIN_PLUGINS: registryBuiltins, LAZY_MODULES: registryLazy }

/**
 * 发布包里运行期资源目录名。
 *
 * npm/bun 打包时无条件排除任何名为 node_modules 的目录，即使 files 字段显式
 * 写了也打不进去。所以发布包里改名 vendor，与 scripts/platforms.ts 的
 * RUNTIME_DIR 保持一致。
 */
const VENDOR_DIR = 'vendor'

declare global {

  var __DSH_BUILTIN_PLUGINS__: Record<string, () => Promise<unknown>> | undefined

  var __DSH_INSTALL_ROOT__: string | undefined

  var __DSH_INSTALL_BASE_URL__: string | undefined

  var __DSH_RESOLVE_SPECIFIER__: ((specifier: string, base?: string) => string | undefined) | undefined

  var __DSH_LAZY_MODULES__: Record<string, unknown> | undefined

  var __DSH_BUN_EXECUTABLE__: string | undefined
}

/**
 * 源码模式判定。
 *
 * 不能用 existsSync 探测虚拟路径：编译产物里 import.meta.dir 是 `B:\~BUN\root`，
 * 而 Bun 对 `~BUN` 下的路径会给出假阳性（不存在的文件也返回 true），
 * 于是源码分支被误判命中，整个安装根改写被跳过。
 *
 * 改为看有没有嵌入资源：有就是编译产物，没有才是源码模式。
 */
const embeddedFiles = (Bun as unknown as { embeddedFiles?: { name: string }[] }).embeddedFiles ?? []
const isSourceMode = embeddedFiles.length === 0

if (!isSourceMode) {
  /** 调试开关：设置 DSH_BUN_DEBUG=1 打印解析轨迹。 */
  const debug = process.env.DSH_BUN_DEBUG === '1'
  // 资源可以随 exe 一起分发（磁盘），也可以被 --asset 嵌进 exe（虚拟文件系统）。
  // 磁盘上发布包用的是 vendor（npm/bun 打包无条件排除 node_modules）。
  //
  // 嵌入根的推导不能写死路径：Bun 的 --asset 会把传入路径原样保留成虚拟路径，
  // 前缀随 --asset 的写法变化。这里从 Bun.embeddedFiles 里挑一个已知文件反推
  // 它的 node_modules 目录，构建期传什么路径都不用改。
  const exeDir = dirname(process.execPath)
  const diskRoot = join(exeDir, VENDOR_DIR)
  const PROBE = '@deepseek-ai/dsh-web-app/package.json'
  const embeddedRoot = (() => {
    const files = (Bun as unknown as { embeddedFiles?: { name: string }[] }).embeddedFiles ?? []
    for (const file of files) {
      const name = file.name.replace(/\\/g, '/')
      const at = name.lastIndexOf(PROBE)
      if (at < 0)
        continue
      // name 形如 <任意前缀>/node_modules/@deepseek-ai/...；取 node_modules 之前的部分。
      const prefix = name.slice(0, at)
      const cut = prefix.lastIndexOf('node_modules/')
      if (cut < 0)
        continue
      return fileURLToPath(new URL(`./${prefix.slice(0, cut + 'node_modules'.length)}`, import.meta.url))
    }
    // 没有嵌入资源时退回虚拟根下的 node_modules（磁盘模式不会走到这里）。
    return fileURLToPath(new URL('./node_modules', import.meta.url))
  })()
  const installRoot = process.env.DSH_BUN_INSTALL_ROOT
    ?? (existsSync(join(diskRoot, '@deepseek-ai', 'dsh', 'package.json'))
      ? diskRoot
      : embeddedRoot)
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
    // 安装根自己就是包目录的父级：发布包里它叫 vendor/，不叫 node_modules，
    // 所以 Node 的 resolve.paths() 链会指向 vendor/node_modules（不存在）。
    // 直接按 <installRoot>/<packageName> 探测，与目录叫什么无关。
    searchPaths.push(installRoot)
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
  globalThis.__DSH_INSTALL_BASE_URL__ = pathToFileURL(join(installRoot, '@deepseek-ai', 'dsh', 'index.js')).href
  globalThis.__DSH_RESOLVE_SPECIFIER__ = resolveSpecifier

  if (debug)
    console.error('[dsh-bun] install root', installRoot)
}
