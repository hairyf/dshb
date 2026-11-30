import type { LoadPatch } from '../utils/patch.ts'
// 补丁：编译产物里的 package.json 读取
//
// 上游有两处「相对 import.meta.url 读同级清单」的写法，编译后 import.meta.url 指向虚拟根目录
// B:/~BUN，相对路径一律不存在：
//   1. dsh-app-boot 的 getDshRuntimeVersion()  —— fileURLToPath(new URL("../package.json", ...))
//   2. 各插件的 createRequire(import.meta.url)("../package.json")
// 前者内联成版本号字面量，后者内联成清单对象字面量。
import { inlinePackageManifest, readPackageVersion, shimExportsWildcard } from '../utils/manifest.ts'
import { replaceFunction } from '../utils/source.ts'

const APP_BOOT = /dsh-app-boot[\\/].*\.(?:js|mjs|cjs)$/
// 覆盖任意包的 lib：第三方插件（如 dsh-neartoken）同样会读自己的 ../package.json。
const ANY_PACKAGE = /node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+[\\/]lib[\\/].*\.(?:js|mjs|cjs)$/

/** 把 getDshRuntimeVersion() 换成构建期读到的版本号。 */
export const runtimeVersion: LoadPatch = {
  name: 'package-json/runtime-version',
  filter: APP_BOOT,
  apply: (code, filePath) => {
    const version = readPackageVersion(filePath)
    if (version === undefined)
      return undefined
    return replaceFunction(
      code,
      'getDshRuntimeVersion',
      `function getDshRuntimeVersion() {\n\treturn ${JSON.stringify(version)};\n}`,
    )
  },
}

/**
 * 把 createRequire(import.meta.url)("../package.json") 内联成对象字面量。
 * 它的 filter 覆盖所有包的 lib，必须排在所有专用补丁之后 —— Bun 只会用第一个命中的 onLoad。
 */
export const inlineManifest: LoadPatch = {
  name: 'package-json/inline-manifest',
  filter: ANY_PACKAGE,
  requires: [
    // 上游 dsh-client-modules 的资源定位调用；改了实现就说明兜底需要重新审视。
    'createRequire(record.meta.manifestPath).resolve(',
    // 前端包目录定位；rewritePackageAssetLookup 依赖这个形状。
    'path: createRequire(baseUrl).resolve(',
  ],
  apply: (code, filePath) => {
    // 所有改写必须在同一遍里完成：Bun 只用第一个命中的 onLoad，
    // 单独开窄 filter 会抢走整个文件，其余改写就永远不会跑。
    const inlined = inlinePackageManifest(code, filePath) ?? code
    const shimmed = shimExportsWildcard(inlined) ?? inlined
    const located = rewritePackageAssetLookup(shimmed) ?? shimmed
    return located === code
      ? undefined
      : located
  },
}

/**
 * dsh-client-modules 用 `createRequire(baseUrl).resolve('<pkg>/package.json')`
 * 定位前端包目录，再用 createReadStream 按 /plugins/<pkg>/assets/* 流式返回。
 * 编译产物里 baseUrl 指向虚拟根，Bun 的 createRequire().resolve() 解析不到磁盘上的
 * 裸包名，于是这些资源一律 404（logo、引导图全裂）。
 *
 * 改成优先走 preload/install.ts 挂好的纯路径解析器：它按安装根（exe 同目录的
 * vendor/）逐级探测并返回 file URL，这里转回真实路径，createReadStream 才读得到。
 *
 * @param code 已内联清单的源码。
 * @returns 改写后的源码；没有可改写的调用时返回 undefined。
 */
function rewritePackageAssetLookup(code: string): string | undefined {
  // 上游源码里是模板字符串，这里用普通字符串拼出来，避免 linter 误判成插值。
  const ORIGINAL = `path: createRequire(baseUrl).resolve(\`\${expectedPackageName}/package.json\`),`
  if (!code.includes(ORIGINAL))
    return undefined
  const REPLACEMENT = [
    'path: (() => {',
    '\tconst resolved = globalThis.__DSH_RESOLVE_SPECIFIER__?.(expectedPackageName + "/package.json", baseUrl);',
    '\tif (resolved !== void 0) return fileURLToPath(resolved);',
    '\treturn createRequire(baseUrl).resolve(expectedPackageName + "/package.json");',
    '})(),',
  ].join('\n')
  return code.replace(ORIGINAL, REPLACEMENT)
}
