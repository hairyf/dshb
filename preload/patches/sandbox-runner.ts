// 补丁：dsh-sandbox-local 的 Windows ACL runner 入口
//
// 它用 import.meta.resolve("@deepseek-ai/dsh-sandbox-windows-acl/runner") 定位子进程脚本。
// 编译产物里 import.meta.resolve 只认打进 exe 的模块，磁盘包一律解析失败，
// 于是 pwsh 工具报 "cannot start pwsh: Cannot find package ..."。
// 这里改成「先 import.meta.resolve，失败再走磁盘解析器」。
//
// 子进程本身是 [process.execPath, runner.js, ...]，编译产物里 process.execPath 就是 exe，
// 直接跑会把 runner.js 当成 profile 名。换成 install.ts 探测到的真 Node.js；
// runner 的依赖闭包由 scripts/assets.gen.ts 的 subprocessClosure 完整落到磁盘。
import type { LoadPatch } from '../utils/patch.ts'

const RESOLVE_FALLBACK = `const __dshResolveModule = (specifier) => {
	try {
		return import.meta.resolve(specifier);
	} catch {
		return globalThis.__DSH_RESOLVE_SPECIFIER__?.(specifier) ?? specifier;
	}
};`

export const sandboxRunner: LoadPatch = {
  name: 'sandbox-runner-entry',
  filter: /dsh-sandbox-local[\\/]lib[\\/]index\.js$/,
  apply: (code) => {
    if (!code.includes('import.meta.resolve("@deepseek-ai/dsh-sandbox-windows-acl'))
      return undefined
    let patched = code.replaceAll(
      /import\.meta\.resolve\("(@deepseek-ai\/dsh-sandbox-windows-acl[^"]*)"\)/g,
      '__dshResolveModule("$1")',
    )
    // runner 用 [process.execPath, runner.js, ...] 启动；换成真 Node。
    patched = patched.replaceAll(
      /\[process\.execPath, builtEntry\]/g,
      '[globalThis.__DSH_NODE_EXECUTABLE__ ?? process.execPath, builtEntry]',
    )
    if (patched === code)
      return undefined
    return `${RESOLVE_FALLBACK}\n${patched}`
  },
}
