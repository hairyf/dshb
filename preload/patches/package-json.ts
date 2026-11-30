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
// 只覆盖 @deepseek-ai 的 lib：运行期 onLoad 返回的 contents 一律按 ESM 解析，
// 命中第三方 CJS 依赖（hosted-git-info、@babel/code-frame、ipaddr.js 等）会丢掉导出。
// 第三方插件从磁盘按真实 import.meta.url 加载，不需要内联清单。
const ANY_PACKAGE = /node_modules[\\/]@deepseek-ai[\\/][^\\/]+[\\/]lib[\\/].*\.(?:js|mjs|cjs)$/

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
  ],
  apply: (code, filePath) => {
    // 两个改写必须在同一遍里完成：Bun 只用第一个命中的 onLoad，
    // 单独开窄 filter 会抢走整个文件，另一个改写就永远不会跑。
    const inlined = inlinePackageManifest(code, filePath) ?? code
    const shimmed = shimExportsWildcard(inlined) ?? inlined
    return shimmed === code
      ? undefined
      : shimmed
  },
}
