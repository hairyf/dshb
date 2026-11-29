// 编译产物里读 package.json 的两条路径都要改写：
//   - getDshRuntimeVersion() 用 fileURLToPath(new URL("../package.json", import.meta.url))
//   - 各插件用 createRequire(import.meta.url)("../package.json")
// 它们的共同点是「相对 import.meta.url」，而编译产物的 import.meta.url 指向虚拟根目录。
// 这里统一提供「按文件位置读同级清单」和「内联成字面量」两件工具。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 读取模块所属包的清单版本号；读不到返回 undefined。 */
export function readPackageVersion(filePath: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(dirname(filePath), '..', 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof manifest.version === 'string'
      ? manifest.version
      : undefined
  }
  catch {
    return undefined
  }
}

/** 内联清单用的匹配式；只认这一种写法，避免误伤其他字符串。 */
const MANIFEST_REQUIRE = /createRequire\(import\.meta\.url\)\("\.\.\/package\.json"\)/g

/**
 * 把 `createRequire(import.meta.url)("../package.json")` 替换成清单字面量。
 * @returns 改写后的源码；文件不含该写法或同级没有清单时返回 undefined。
 */
export function inlinePackageManifest(code: string, filePath: string): string | undefined {
  if (!code.includes('../package.json'))
    return undefined
  let manifest: string
  try {
    manifest = readFileSync(join(dirname(filePath), '..', 'package.json'), 'utf8')
  }
  catch {
    return undefined
  }
  const patched = code.replace(MANIFEST_REQUIRE, `(${manifest.trim()})`)
  return patched === code
    ? undefined
    : patched
}
