// 补丁：dsh-typert-loader 的 ./typert 产物导入
//
// 它按文件路径 import 各包的 typert 宿主面产物。编译产物里从磁盘加载的模块无法解析裸包名，
// 于是这些产物必须走内置注册表（gen-builtins 会把每个包的 <name>/typert 一并打进去）。
import type { LoadPatch } from '../utils/patch.ts'

const IMPORT_CALL = /import\(__rewriteRelativeImportExtension\(pathToFileURL\(path\)\.href\)\)/
const IMPORT_CALL_ALL = new RegExp(IMPORT_CALL.source, 'g')
const DECLARATION = 'const __dshBuiltinTypert = (pkgName) => globalThis.__DSH_BUILTIN_PLUGINS__?.[pkgName + "/typert"]?.();'

export const typertRegistry: LoadPatch = {
  name: 'typert-registry',
  filter: /dsh-typert-loader[\\/].*\.(?:js|mjs|cjs)$/,
  apply: (code) => {
    let patched = code.replaceAll(
      IMPORT_CALL_ALL,
      '(__dshBuiltinTypert(pkgName) ?? import(__rewriteRelativeImportExtension(pathToFileURL(path).href)))',
    )
    if (patched === code)
      return undefined
    // 声明只能注入一次：同一个文件里可能有多个调用点，补丁也可能被重复应用。
    // 以前打包器按模块作用域隔离，重复声明看不出来；改成运行期从磁盘加载后，
    // 同一文件里出现两份 const 就是 "has already been declared"。
    if (!patched.startsWith(DECLARATION))
      patched = `${DECLARATION}\n${patched}`
    return patched
  },
}
