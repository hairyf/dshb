// 补丁：包内相对资源路径（new URL('../skills/x.md', import.meta.url)）
//
// 上游多个包用 import.meta.url 定位随包分发的资源：
//   dsh-creation-recommendations  ../skills/personalized-pages.md
//   dsh-plugin-recommendations    ../skills/official-plugins.md
//   dsh-speech-to-text-sensevoice ../runtime/assets.json
//   dsh-sandbox-windows-acl       ../assets/<skill>/
//
// 编译产物里 **所有** 被打包的模块共享入口的 import.meta.url，它指向 exe 自身
// （实测 file:///B:/~BUN/root/probe2，即使该模块在 lib/inner.ts 里也一样），
// 于是 ../skills/ 解析到 B:/~BUN/skills/ —— 那里没有文件，读取静默失败，
// 技能与提示词随之缺失。这是同一类根因，用一个通用垫片统一修：
//   1. 原路径（源码模式下直接命中）
//   2. <exe 目录>/node_modules/<pkg>/...（--asset 嵌入的落点，实测即此处）
//   3. <安装根>/<pkg>/...（该包整体落磁盘时的副本）
//
// 第 2 级最关键：`compile.assets: ['.temp/embed-stage/node_modules']` 只取路径
// 最后一段，嵌入后落在 <import.meta.dir>/node_modules，而 import.meta.dir 正是
// exe 所在目录，与这里的拼法完全对上。
import type { LoadPatch } from '../utils/patch.ts'

/** 匹配 new URL(<相对路径>, import.meta.url)，只处理 ./ 或 ../ 开头的字面量。 */
const QUOTES = ['"', '\'', '`'].join('')
const RELATIVE_URL = new RegExp(
  `new URL\\(\\s*([${QUOTES}])(\\.{1,2}/[^${QUOTES}]*)\\1\\s*,\\s*import\\.meta\\.url\\s*\\)`,
  'g',
)

/** package.json 由 inline-manifest 补丁处理，这里不碰。 */
const SKIP = /\\.json$/

/**
 * 运行时垫片：在三个位置依次查找同一份资源。
 * @param moduleUrl 调用方的 import.meta.url
 * @param rel 上游写的相对路径（可能含插值，已由调用方求值）
 * @param embedded 该资源相对包根的路径，用于拼嵌入根与安装目录
 */
// 用命名空间导入，避免与目标文件已有的 existsSync / pathToFileURL 冲突。
const HELPER = `import * as __dshFs from 'node:fs';
import * as __dshUrl from 'node:url';
const __dshAssetUrl = (moduleUrl, rel, embedded) => {
	const direct = new URL(rel, moduleUrl);
	if (__dshFs.existsSync(direct)) return direct;
	const root = new URL('./', moduleUrl);
	const inBundle = new URL('node_modules/' + embedded, root);
	if (__dshFs.existsSync(inBundle)) return inBundle;
	// __DSH_INSTALL_ROOT__ 本身已经是 .../node_modules，不要再拼一层。
	const installRoot = globalThis.__DSH_INSTALL_ROOT__;
	if (installRoot !== void 0) {
		const onDisk = new URL(embedded, __dshUrl.pathToFileURL(installRoot + '/'));
		if (__dshFs.existsSync(onDisk)) return onDisk;
	}
	return direct;
};`

/** 从绝对路径里取出包名，例如 @deepseek-ai/dsh-creation-recommendations。 */
function packageName(filePath: string): string | undefined {
  const norm = filePath.replace(/\\/g, '/')
  const marker = 'node_modules/'
  const at = norm.lastIndexOf(marker)
  if (at === -1)
    return undefined
  const parts = norm.slice(at + marker.length).split('/')
  if (parts[0]?.startsWith('@')) {
    return parts[1] === undefined
      ? undefined
      : `${parts[0]}/${parts[1]}`
  }
  return parts[0]
}

/**
 * 把 ../skills/x.md 这类相对 lib/ 的路径，换算成相对包根的路径。
 * 含插值的路径把插值原样保留（运行时求值后仍是同一段字符串）。
 */
function resolveRelative(filePath: string, pkgRoot: string, rel: string): string | undefined {
  // 从文件所在目录出发，按 rel 走一遍，得到绝对路径。
  const base = filePath.replace(/\\/g, '/').split('/').slice(0, -1)
  const out = [...base]
  for (const part of rel.split('/')) {
    if (part === '' || part === '.')
      continue
    if (part === '..') {
      if (out.length === 0)
        return undefined
      out.pop()
      continue
    }
    out.push(part)
  }
  const abs = out.join('/')
  const root = `${pkgRoot}/`
  if (!abs.startsWith(root))
    return undefined
  const tail = abs.slice(root.length)
  return tail.length === 0
    ? undefined
    : tail
}

/**
 * 受本补丁保护、会用相对 URL 读随包资源的包。
 *
 * 新增一个这样的包时，必须同时加进这里：checks.ts 会扫描源码，发现某个
 * @deepseek-ai/* 的 lib 里有 `new URL('../x', import.meta.url)` 却不在此
 * 名单，就中断构建——否则该资源在 exe 里会解析到虚拟根并静默读不到。
 */
export const RELATIVE_URL_PACKAGES: readonly string[] = [
  'dsh-creation-recommendations',
  'dsh-plugin-recommendations',
  'dsh-experimental-speech-to-text-sensevoice',
  'dsh-sandbox-windows-acl',
  'dsh-host-directory-picker-native',
  'dsh-plugin-market',
  'dsh-session-persistence-jsonl',
  'dsh-session-persistence-sqlite',
  'dsh-skill-badge',
  'dsh-skill-office',
]

/**
 * 同样出现相对 URL、但**不需要**本补丁的包，附原因。
 *
 * 它们要么由真实子进程按磁盘路径启动（包本身在 KEEP_LIB_JS / FULL_COPY 里），
 * 要么那个 URL 只是开发期兜底（外面套 try/catch），要么目标只是一个清单文件
 * 由 inline-manifest / install-anchor 单独处理。给它们注入垫片会打破模块格式
 * （把 CJS 变成 ESM），实测会让宿主启动报
 * `Export named 'stripTypeScriptTypes' not found in module 'node:module'`。
 *
 * 这张表的用处：上游**新增**一个用相对 URL 读资源的包时不在两张表里，
 * 构建会中断并指名道姓。
 */
const KNOWN_SAFE_RELATIVE_URL: Readonly<Record<string, string>> = {
  'dsh': '只读 ../package.json，由 install-anchor 单独改定位',
  'dsh-app-boot': '只读 ../package.json，由 inline-manifest 处理',
  'dsh-cua': '../lib/bridge.js 作为模块 URL 交给 PTC，走 __DSH_INSTALL_ROOT__ 解析',
  'dsh-experimental-inspector': './worker.js 由 Bun 的 Worker 从虚拟根加载，无需落盘',
  'dsh-harness-dev-context': '../../../.. 只用于开发期定位仓库根，套在 try 里',
  'dsh-ptc-runtime-node': './process.js 由子进程按磁盘路径启动，包本身在 KEEP_LIB_JS',
  'dsh-sandbox-local': '../../../../tsconfig.base.json 只是开发期兜底',
  'dsh-subprocess-local': 'tsconfig 只用于开发期兜底；./bin.ts 在产物里不存在',
  'libreoffice-kit': '入口路径交给子进程，包本身在 FULL_COPY 整包落盘',
  'node-addon-system': '无原生绑定可加载，Windows 上不启用',
}

/**
 * 判断某个包是否已经被相对 URL 垫片覆盖或明确不需要。
 *
 * @param name 包名（不含作用域前缀）。
 * @returns 需要补丁却没覆盖时返回 false。
 */
export function relativeUrlCovered(name: string): boolean {
  return RELATIVE_URL_PACKAGES.includes(name)
    || Object.hasOwn(KNOWN_SAFE_RELATIVE_URL, name)
}

export const packageRelativeUrl: LoadPatch = {
  name: 'package-relative-url',
  filter: new RegExp(
    `@deepseek-ai[\\\\/](?:${RELATIVE_URL_PACKAGES.join('|')})[\\\\/]lib[\\\\/].*\\.js$`,
  ),
  // 每个包各自的标记：任一包的上游改写了这些语句，自检就会报 MISS。
  requires: [
    'new URL("../skills/personalized-pages.md", import.meta.url)',
    'new URL("../skills/official-plugins.md", import.meta.url)',
    // eslint-disable-next-line no-template-curly-in-string -- 上游源码的逐字副本
    'new URL(`../assets/${ACL_DIAGNOSIS_SKILL}/`, import.meta.url)',
    'new URL("./worker.cjs", import.meta.url)',
    // eslint-disable-next-line no-template-curly-in-string -- 上游源码的逐字副本
    'new URL(`../resources/sql/${name}.sql`, import.meta.url)',
    'new URL("../assets/dsh-badge.md", import.meta.url)',
    'new URL("../assets/", import.meta.url)',
  ],
  apply: (code, filePath) => {
    // 幂等：同一个文件可能被应用两次（assets.gen 写磁盘副本 + Bun.build 打包）。
    if (code.includes('const __dshAssetUrl ='))
      return undefined
    const pkg = packageName(filePath)
    if (pkg === undefined)
      return undefined

    // 包根 = 文件所在目录（lib/ 或 lib/types/）往上找到包名目录为止。
    const segments = filePath.replace(/\\/g, '/').split('/')
    const nmAt = segments.lastIndexOf('node_modules')
    if (nmAt === -1)
      return undefined
    const scope = segments[nmAt + 1]?.startsWith('@')
      ? 2
      : 1
    const pkgRoot = segments.slice(0, nmAt + 1 + scope).join('/')

    let changed = false
    const patched = code.replace(RELATIVE_URL, (whole, quote: string, rel: string) => {
      if (SKIP.test(rel))
        return whole
      const resolved = resolveRelative(filePath, pkgRoot, rel)
      if (resolved === undefined)
        return whole
      changed = true
      // 第三个参数是「相对 node_modules 的路径」，嵌入根与安装目录都按它拼。
      return `__dshAssetUrl(import.meta.url, ${quote}${rel}${quote}, ${quote}${pkg}/${resolved}${quote})`
    })
    if (!changed)
      return undefined

    return `${HELPER}\n${patched}`
  },
}

/**
 * 找出源码里所有「用相对 URL 读随包资源」的目标路径。
 *
 * 构建自检（scripts/checks.ts）与补丁本身共用这一份规则，避免两处正则漂移：
 * 早先自检只认单引号，双引号的用法整个漏报。
 *
 * @param code 文件内容。
 * @returns 相对路径列表，已剔除 package.json。
 */
export function relativeUrlTargets(code: string): string[] {
  const targets: string[] = []
  for (const match of code.matchAll(RELATIVE_URL)) {
    const rel = match[2]
    if (rel === undefined || SKIP.test(rel))
      continue
    targets.push(rel)
  }
  return targets
}
