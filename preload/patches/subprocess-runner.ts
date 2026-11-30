// 补丁：dsh-subprocess-local 的 runner 入口解析与 Windows Job 启动
//
// 两处问题：
//
// 1. runner-launch-*.js 的 spawnRunnerInvocation() 用 import.meta.resolve 定位
//    "@deepseek-ai/dsh-subprocess-local/runner"。编译产物里 import.meta.resolve
//    只认打进 exe 的模块，磁盘包一律抛 "Cannot find package"，于是 pwsh 工具报
//    "cannot start pwsh: The URL must be of scheme file"（错误文本来自
//    enhanced-resolve 的 fileURLToPath，它收到的是裸 specifier）。
//    改成「先 import.meta.resolve，失败再走磁盘解析器」，并保证返回 file: URL。
//
// 2. runner.js 用 process.argv.slice(2) 取目标命令，并强制第一个参数是 "--"。
//    但 Bun 会吞掉命令行里的 "--"，Node 不会：
//      node runner.js -- cmd /c echo hi  ->  ["--", "cmd", "/c", "echo", "hi"]
//      bun  runner.js -- cmd /c echo hi  ->  ["cmd", "/c", "echo", "hi"]
//    于是 runner 一启动就报错退出（exit 127）。
//    放宽解析：有 "--" 就按原样切，没有就整段当目标命令。
import type { LoadPatch } from '../utils/patch.ts'

const RESOLVE_FALLBACK = `const __dshResolveModule = (specifier) => {
	try {
		return import.meta.resolve(specifier);
	} catch (error) {
		const onDisk = globalThis.__DSH_RESOLVE_SPECIFIER__?.(specifier);
		if (process.env.DSH_BUN_DEBUG === "1") console.error("[dsh-bun] subprocess resolve", specifier, "->", onDisk ?? "(miss)", String(error).slice(0, 80));
		if (onDisk === void 0) return specifier;
		return onDisk.startsWith("file:") ? onDisk : pathToFileURL(onDisk).href;
	}
};`

/** 源码模式才需要的 tsconfig 路径；编译产物里没有这个文件。 */
const SOURCE_TSCONFIG = 'const SOURCE_TSCONFIG_PATH = fileURLToPath(new URL("../../../../tsconfig.base.json", import.meta.url));'

/** runner.js 的 argv 分隔符校验。 */
const ARGV_SEPARATOR = 'if (argv[0] !== "--" || argv.length < 2) throw new Error("subprocess runner requires target argv after a private -- delimiter");'

export const subprocessRunner: LoadPatch = {
  name: 'subprocess-runner-entry',
  filter: /dsh-subprocess-local[\\/]lib[\\/](?:runner-launch-.*|runner|index)\.js$/,
  requires: [
    // runner-launch-*.js：入口解析
    'import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner")',
    // runner-launch-*.js：子进程环境
    'function childEnv(extra) {',
    // runner.js：argv 分隔符校验
    'if (argv[0] !== "--" || argv.length < 2) throw new Error("subprocess runner requires target argv after a private -- delimiter");',
    // index.js：Windows Job 启动点
    'const targetStdin = child.stdio[4];',
  ],
  apply: (code) => {
    // 幂等：同一个文件可能被应用两次（assets.gen 写磁盘副本 + Bun.build 打包），
    // 已经注入过 shim 就直接返回，避免重复声明。
    if (code.includes('const __dshResolveModule ='))
      return undefined
    let patched = code

    // --- runner-launch-*.js：入口解析 ---
    if (patched.includes('import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner")')) {
      patched = patched.replaceAll(
        /import\.meta\.resolve\("(@deepseek-ai\/dsh-subprocess-local[^"]*)"\)/g,
        '__dshResolveModule("$1")',
      )
      // 编译产物里 import.meta.url 是 file:///B:/~BUN/root/dsh，fileURLToPath 能处理；
      // 但整个模块被打进 exe 后，extname 判断仍会走 built 分支。
      // 这里直接跳过判断，永远走「已构建」路径，避免依赖源码模式的 tsx。
      patched = patched.replace(
        /if \(extname\(fileURLToPath\(import\.meta\.url\)\) !== "\.ts"\) return \[process\.execPath, fileURLToPath\(import\.meta\.resolve\("@deepseek-ai\/dsh-subprocess-local\/runner"\)\);?/,
        'return [process.execPath, fileURLToPath(__dshResolveModule("@deepseek-ai/dsh-subprocess-local/runner"))];',
      )
      patched = patched.replace(
        /if \(extname\(fileURLToPath\(import\.meta\.url\)\) !== "\.ts"\)/g,
        'if (true)',
      )
      // tsconfig 只在源码模式存在；编译产物里它指向虚拟根，求值即抛。
      if (patched.includes(SOURCE_TSCONFIG)) {
        patched = patched.replace(
          SOURCE_TSCONFIG,
          'const SOURCE_TSCONFIG_PATH = (() => { try { return fileURLToPath(new URL("../../../../tsconfig.base.json", import.meta.url)); } catch { return ""; } })();',
        )
      }
    }

    // --- runner.js：放宽 "--" 分隔符校验（Bun 会吞掉它） ---
    if (patched.includes(ARGV_SEPARATOR)) {
      patched = patched.replace(
        ARGV_SEPARATOR,
        `if (argv.length < 1) throw new Error("subprocess runner requires target argv after a private -- delimiter");
	// Bun 会吞掉命令行里的 "--"，此时 argv 已经是目标命令本身。
	if (argv[0] === "--") return [...argv.slice(1)];
	return [...argv];`,
      )
    }

    // --- runner-launch-*.js：子进程环境补 BUN_BE_BUN ---
    // 编译产物里 process.execPath 是 dsh.exe，子进程需要 BUN_BE_BUN=1 才会以 bun
    // 运行时身份执行脚本；否则它会走 dsh CLI 的 profile 解析并失败。
    // childEnv() 重建环境（剥掉 DSH_* / 敏感键），这里显式补回。
    if (patched.includes('function childEnv(extra) {')) {
      patched = patched.replace(
        'function childEnv(extra) {',
        'function childEnv(extra) {\n\t// 编译产物：子进程必须以 bun 身份运行脚本，见 preload/install.ts。\n\tif (globalThis.__DSH_BUN_EXECUTABLE__ !== void 0) extra = { BUN_BE_BUN: "1", ...extra };',
      )
    }

    // --- index.js：runner 的 stderr 透传（失败时 dsh 只报 exit code 1） ---
    if (patched.includes('const targetStdin = child.stdio[4];')) {
      patched = patched.replace(
        'const targetStdin = child.stdio[4];',
        `const targetStdin = child.stdio[4];
	if (process.env.DSH_BUN_DEBUG === "1") {
		child.stdio[6]?.on?.("data", (chunk) => console.error("[dsh-bun] runner stderr:", String(chunk).slice(0, 800)));
		child.on("exit", (code, signal) => console.error("[dsh-bun] runner exit:", code, signal));
		child.on("error", (error) => console.error("[dsh-bun] runner error:", String(error).slice(0, 400)));
	}`,
      )
    }

    if (patched === code)
      return undefined
    if (!patched.includes('__dshResolveModule'))
      return patched
    // 补丁体用到 pathToFileURL：文件里已有该导入就复用，没有才补一行。
    const hasImport = /import\s*\{[^}]*\bpathToFileURL\b[^}]*\}\s*from\s*["']node:url["']/.test(patched)
    const header = hasImport ? '' : 'import { pathToFileURL } from "node:url";\n'
    return `${header}${RESOLVE_FALLBACK}\n${patched}`
  },
}
