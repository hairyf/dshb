// 补丁：dsh-typert-loader 的 ./typert 产物导入
//
// 它按文件路径 import 各包的 typert 宿主面产物。编译产物里从磁盘加载的模块无法解析裸包名，
// 于是这些产物必须走内置注册表（gen-builtins 会把每个包的 <name>/typert 一并打进去）。
import type { LoadPatch } from '../utils/patch.ts'

const IMPORT_CALL = /import\(__rewriteRelativeImportExtension\(pathToFileURL\(path\)\.href\)\)/

export const typertRegistry: LoadPatch = {
  name: 'typert-registry',
  filter: /dsh-typert-loader[\\/].*\.(?:js|mjs|cjs)$/,
  apply: (code) => {
    const patched = code.replace(
      IMPORT_CALL,
      '(__dshBuiltinTypert(pkgName) ?? import(__rewriteRelativeImportExtension(pathToFileURL(path).href)))',
    )
    if (patched === code)
      return undefined
    return `const __dshBuiltinTypert = (pkgName) => globalThis.__DSH_BUILTIN_PLUGINS__?.[pkgName + "/typert"]?.();\n${patched}`
  },
}
