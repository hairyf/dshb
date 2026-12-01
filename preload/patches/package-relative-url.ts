// 补丁：包内相对资源路径（new URL('../skills/x.md', import.meta.url)）
//
// 上游多个包用 import.meta.url 定位随包分发的资源：
//   dsh-creation-recommendations  ../skills/personalized-pages.md
//   dsh-plugin-recommendations    ../skills/official-plugins.md
//   dsh-speech-to-text-sensevoice ../runtime/assets.json
//   dsh-sandbox-windows-acl       ../assets/<skill>/
//
// 编译产物里 import.meta.url 指向 exe 自身（file:///B:/~BUN/root/dsh.exe），
// 于是 ../skills/ 解析到 B:/~BUN/skills/ —— 那里没有文件，读取静默失败，
// 技能与提示词随之缺失。这是同一类根因，用一个通用垫片统一修：
// 先按原路径找，再找嵌入根下的 node_modules/<pkg>/，最后找安装目录的磁盘副本。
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

export const packageRelativeUrl: LoadPatch = {
  name: 'package-relative-url',
  filter: /@deepseek-ai[\\/](?:dsh-creation-recommendations|dsh-plugin-recommendations|dsh-experimental-speech-to-text-sensevoice|dsh-sandbox-windows-acl|dsh-host-directory-picker-native|dsh-plugin-market|dsh-session-persistence-jsonl|dsh-session-persistence-sqlite)[\\/]lib[\\/].*\.js$/,
  // 每个包各自的标记：任一包的上游改写了这些语句，自检就会报 MISS。
  requires: [
    'new URL("../skills/personalized-pages.md", import.meta.url)',
    'new URL("../skills/official-plugins.md", import.meta.url)',
    // eslint-disable-next-line no-template-curly-in-string -- 上游源码的逐字副本
    'new URL(`../assets/${ACL_DIAGNOSIS_SKILL}/`, import.meta.url)',
    'new URL("./worker.cjs", import.meta.url)',
    // eslint-disable-next-line no-template-curly-in-string -- 上游源码的逐字副本
    'new URL(`../resources/sql/${name}.sql`, import.meta.url)',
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
