import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

// 为什么需要这个补丁：Bun 的 Worker 线程不会继承 bunfig.toml 的 preload（实测：主线程 preload 设下的
// 标记在 Worker 里读不到），而 dsh 的 PTC 等能力跑在子线程里，一样依赖这批补丁 —— 少了 undici，
// 子线程关闭阶段调 Agent.close() 会抛 TypeError；少了 toString / plugins，子线程里的源码判断与
// 模块垫片也会失效。所以构造 Worker 时把同一批 preload 显式注入进去。
//
// 两处容易踩空的地方：
//   1. 只包一层。Worker 自己也会 preload 本文件，不设标记就会一层套一层地包装 globalThis.Worker。
//   2. 补丁清单以 bunfig.toml 为准。它是源码模式下唯一的事实来源，新增 preload 文件不必再改这里；
//      编译产物里没有 bunfig.toml、import.meta.dir 也指向虚拟目录，此时退回内置清单。

const PRELOAD_DIR = import.meta.dir
const FALLBACK_PRELOADS = [
  'toString.ts',
  'worker.ts',
  'undici.ts',
  'plugins.ts',
].map(name =>
  join(PRELOAD_DIR, name),
)

/** 从 bunfig.toml 读出 preload 清单；任何一步不成立都返回 undefined，交给内置清单兜底。 */
function readBunfigPreloads(): string[] | undefined {
  try {
    // Bun.TOML 是 Bun 自有 API，用特性检测而不是假设它一定存在。
    const parseToml = (Bun as any)?.TOML?.parse
    if (typeof parseToml !== 'function')
      return undefined
    const bunfigPath = join(PRELOAD_DIR, '..', 'bunfig.toml')
    if (!existsSync(bunfigPath))
      return undefined
    const preload = parseToml(readFileSync(bunfigPath, 'utf8'))?.preload
    if (!Array.isArray(preload))
      return undefined
    const baseDir = dirname(bunfigPath)
    // bunfig 里的路径相对配置文件本身，这里统一转成绝对路径：Worker 的 cwd 未必与主线程一致。
    const files = preload
      .filter((entry: unknown): entry is string => typeof entry === 'string')
      .map((entry: string) => (isAbsolute(entry)
        ? entry
        : resolve(baseDir, entry)))
    return files.length > 0
      ? files
      : undefined
  }
  catch {
    return undefined
  }
}

function collectPreloads(): string[] {
  const files = readBunfigPreloads() ?? FALLBACK_PRELOADS
  // 真实目录下缺文件会让 Worker 启动即失败，此时宁可不注入也不要炸掉子线程；
  // 虚拟目录（编译产物）里 existsSync 恒为 false，所以只在 preload 目录真实存在时才过滤。
  if (!existsSync(PRELOAD_DIR))
    return files
  return files.filter(file => existsSync(file))
}

const PATCH_FLAG = Symbol.for('dsh-bun.worker.patched')
const OriginalWorker = (globalThis as any).Worker

// 每个 realm（主线程、每个 Worker 线程）各包一层，标记位随 realm 独立。
if (typeof OriginalWorker === 'function' && (globalThis as any)[PATCH_FLAG] !== true) {
  const PRELOAD_FILES = collectPreloads()

  class PatchedWorker extends OriginalWorker {
    // scriptURL 可能是字符串或 URL 对象，原样透传给原生构造函数，不做任何改写。
    constructor(scriptURL: string | URL, options?: WorkerOptions) {
      const base = options !== null && typeof options === 'object'
        ? options
        : {}
      const requested = (base as { preload?: string | string[] }).preload
      // Bun 允许 preload 写成单个字符串或字符串数组，两种都归一成数组。
      const existing = typeof requested === 'string'
        ? [requested]
        : Array.isArray(requested)
          ? requested
          : []
      // 调用方自己的 preload 排前面并保留，只补上缺的补丁文件（Set 去重）。
      const merged = Array.from(new Set([
        ...existing,
        ...PRELOAD_FILES,
      ]))
      super(scriptURL, { ...base, preload: merged })
    }
  }

  // 构造器名字与原生保持一致，避免依赖 Worker.name 的代码（含 instanceof 之外的判断）出现差异。
  try {
    Object.defineProperty(PatchedWorker, 'name', { value: 'Worker' })
  }
  catch {
    // 改不了名字不影响功能。
  }

  try {
    (globalThis as any).Worker = PatchedWorker;
    (globalThis as any)[PATCH_FLAG] = true
  }
  catch {
    // 全局不可写就保持原样：preload 抛错会让 CLI 起不来。
  }
}
