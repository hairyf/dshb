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

// --- exports 通配符兜底 ---------------------------------------------------
//
// 上游 dsh-client-modules 用 createRequire(manifestPath).resolve(`${pkg}/assets/${file}`)
// 定位前端静态资源。包的 exports 里声明了 "./assets/*": "./lib/assets/*"。
// Node 会按通配符映射到真实文件；Bun 1.4.5 的 createRequire().resolve() **不做**这种映射，
// 直接抛 "Cannot find module"，于是 /plugins/<pkg>/assets/* 一律 404。
//
// 这段垫片必须和 inlinePackageManifest 在同一个补丁里：Bun 只用第一个命中的 onLoad，
// 单独开一个窄 filter 会抢走 dsh-client-modules 这个文件，让 ../package.json 失去内联。

/** 需要兜底的调用形态。 */
const RESOLVE_CALL = 'createRequire(record.meta.manifestPath).resolve('

/** 运行时垫片源码。 */
const EXPORTS_HELPER = `const __dshMapExportsWildcard = (manifestPath, specifier) => {
	let manifest;
	try {
		manifest = JSON.parse(__dshManifestFs.readFileSync(manifestPath, "utf8"));
	} catch {
		return void 0;
	}
	const table = manifest.exports;
	if (table === void 0 || typeof table !== "object") return void 0;
	const pkgName = manifest.name;
	if (typeof pkgName !== "string") return void 0;
	if (!specifier.startsWith(pkgName + "/")) return void 0;
	const sub = "./" + specifier.slice(pkgName.length + 1);
	const dir = __dshManifestPath.dirname(manifestPath);
	for (const [key, target] of Object.entries(table)) {
		const star = key.indexOf("*");
		if (star === -1 || !key.startsWith("./")) continue;
		const prefix = key.slice(0, star);
		const suffix = key.slice(star + 1);
		if (!sub.startsWith(prefix) || !sub.endsWith(suffix)) continue;
		const middle = sub.slice(prefix.length, sub.length - suffix.length);
		const mapped = typeof target === "string" ? target : target?.default;
		if (typeof mapped !== "string") continue;
		const file = __dshManifestPath.join(dir, mapped.replace("*", middle));
		if (__dshManifestFs.existsSync(file)) return file;
	}
	return void 0;
};
const __dshRequireResolve = (manifestPath, specifier) => {
	const req = createRequire(manifestPath);
	try {
		return req.resolve(specifier);
	} catch (error) {
		const mapped = __dshMapExportsWildcard(manifestPath, specifier);
		if (mapped !== void 0) return mapped;
		throw error;
	}
};`

/**
 * 给 createRequire(manifestPath).resolve(spec) 套一层 exports 通配符兜底。
 * @returns 改写后的源码；文件不含该调用时返回 undefined。
 */
export function shimExportsWildcard(code: string): string | undefined {
  if (!code.includes(RESOLVE_CALL))
    return undefined
  if (code.includes('const __dshRequireResolve ='))
    return undefined
  const patched = code.replaceAll(
    RESOLVE_CALL,
    '__dshRequireResolve(record.meta.manifestPath, ',
  )
  const header = [
    'import * as __dshManifestFs from "node:fs";',
    'import * as __dshManifestPath from "node:path";',
  ].join('\n')
  return `${header}\n${EXPORTS_HELPER}\n${patched}`
}
