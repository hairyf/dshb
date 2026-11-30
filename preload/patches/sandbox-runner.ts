// 补丁：dsh-sandbox-local 的 Windows ACL runner 入口
//
// 它用 import.meta.resolve("@deepseek-ai/dsh-sandbox-windows-acl/runner") 定位子进程脚本。
// 编译产物里 import.meta.resolve 只认打进 exe 的模块，磁盘包一律解析失败，
// 于是 pwsh 工具报 "cannot start pwsh: Cannot find package ..."。
// 这里改成「先 import.meta.resolve，失败再走磁盘解析器」。
//
// 子进程本身是 [process.execPath, runner.js, ...]，编译产物里 process.execPath 就是 exe，
// 直接跑会把 runner.js 当成 profile 名。runner.js 在 Bun 下能正常工作（实测），
// 所以改用它自己的运行时；runner 的依赖闭包由 scripts/assets.gen.ts 完整落到磁盘。
import type { LoadPatch } from '../utils/patch.ts'

// 注意返回值：调用点是 fileURLToPath(import.meta.resolve(...))，所以这里必须统一
// 返回 file: URL。磁盘解析器给的是普通路径，要再包一层 pathToFileURL。
const RESOLVE_FALLBACK = `const __dshResolveModule = (specifier) => {
	try {
		return import.meta.resolve(specifier);
	} catch {
		const onDisk = globalThis.__DSH_RESOLVE_SPECIFIER__?.(specifier);
		if (onDisk === void 0) return specifier;
		return onDisk.startsWith("file:") ? onDisk : pathToFileURL(onDisk).href;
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
    // runner 用 [process.execPath, runner.js, ...] 启动。编译产物里 execPath 是 dsh.exe，
    // 直接跑会把 runner.js 当成 profile 名；但 runner.js 本身在 Bun 下能正常工作，
    // 所以换成 Bun 运行时（编译产物里就是 exe 自己，带 BUN_BE_BUN 让它以 bun 身份运行）。
    patched = patched.replaceAll(
      /\[process\.execPath, builtEntry\]/g,
      '[globalThis.__DSH_BUN_EXECUTABLE__ ?? process.execPath, builtEntry]',
    )
    // 功能探针 spawnSync(program, [...], { stdio: "ignore" }) 不传 env，会继承 process.env；
    // 但子进程环境可能被重建，BUN_BE_BUN 不一定在。显式补上，否则 exe 会走 CLI 解析而失败。
    patched = patched.replace(
      '\t\tstdio: "ignore"\n\t}).status === 0;',
      '\t\tstdio: "ignore",\n\t\tenv: { ...process.env, BUN_BE_BUN: "1" }\n\t}).status === 0;',
    )
    if (patched === code)
      return undefined
    // 补丁体用到 pathToFileURL，确保它在模块作用域可见。
    const header = 'import { pathToFileURL } from "node:url";'
    return `${header}\n${RESOLVE_FALLBACK}\n${patched}`
  },
}
