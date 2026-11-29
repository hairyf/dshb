// 补丁：dsh-hmr 的 canonicalPath()
//
// 它从文件名一路 realpath 到根目录。编译产物里的路径在虚拟文件系统上，realpath 到盘符根
// 会抛 ENOENT，而 HMR 在启动阶段就要解析入口，于是整个启动失败。
// 根目录无法解析时按原样返回，让 HMR 静默降级（JSC 没有可替换的 ESM 模块缓存，热重载本就不可用）。
import type { LoadPatch } from '../utils/patch.ts'

export const hmrCanonicalPath: LoadPatch = {
  name: 'hmr-canonical-path',
  filter: /dsh-hmr[\\/].*\.(?:js|mjs|cjs)$/,
  apply: (code) => {
    const patched = code.replace(
      /(\bconst parent = dirname\(filename\);\s*)if \(parent === filename\) throw error;/,
      '$1if (parent === filename) return filename;',
    )
    return patched === code
      ? undefined
      : patched
  },
}
