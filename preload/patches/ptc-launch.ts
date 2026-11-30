import type { LoadPatch } from '../utils/patch.ts'
// 补丁：dsh-ptc-runtime-node 的 worker 启动
//
// 三处都需要改写：
//
// 1. resolveLaunch() —— worker 脚本 (lib/process.js) 依赖 module.registerHooks，
//    那是 Node 独有 API，Bun/JSC 没有实现，所以 worker 必须跑在真正的 Node.js 上。
//    编译产物里 process.execPath 是 dsh.exe，默认会拿它当 Node 用。
//
// 2. scriptBootstrapArgs() —— 它用 import.meta.url 拼 worker 脚本路径，
//    编译产物里那是虚拟根 B:/~BUN，子进程根本找不到该文件。改成磁盘上的真实路径。
//
// 3. bootstrapArgs() —— 源码模式下 worker 以 `bun <process.js>` 启动，只能靠 cwd
//    发现 bunfig.toml 的 preload；worker 的 cwd 是 agent 工作目录，未必是项目根，
//    找不到 bunfig 就漏掉补丁，process.js 的 node:module 导入随即抛 SyntaxError
//    并立即退出。把 preload 入口的绝对路径显式注入，与 cwd 无关。
import { replaceFunction } from '../utils/source.ts'

const LAUNCH_SHIM = `	function resolveLaunch(config) {
		if (config !== void 0) return config;
		// worker 现在由 ptc-bun-runtime 补丁改造成能在 Bun 上运行，
		// 所以直接用当前可执行文件（编译产物就是 dsh.exe 自己），不再依赖系统 Node。
		return { kind: "node-script", executable: process.execPath };
	}`

const BOOTSTRAP_ARGS_SHIM = `function bootstrapArgs(fs, config, maxMessageBytes) {
	switch (config.kind) {
		case "embedded": return [String(maxMessageBytes)];
		case "node-script": {
			// 源码模式下注入 preload 绝对路径，避免 worker 的 cwd 不在项目根时漏掉补丁。
			// 编译产物里 __DSH_PRELOAD__ 未设置，保持原样。
			const preload = globalThis.__DSH_PRELOAD__;
			const prelude = preload === void 0 ? [] : ["--preload", preload];
			return [...prelude, "--experimental-vm-modules", ...scriptBootstrapArgs(fs, config.bootstrapPath, maxMessageBytes)];
		}
		/* v8 ignore next -- Callers supply the resolved, closed LaunchConfig union. */
		default: return assertNever(config);
	}
}`

const BOOTSTRAP_SHIM = `function scriptBootstrapArgs(fs, bootstrapPath, maxMessageBytes) {
	if (bootstrapPath !== void 0) return [bootstrapPath, String(maxMessageBytes)];
	// 编译产物里 import.meta.url 指向虚拟根，worker 脚本必须从安装目录的真实路径启动。
	const installRoot = globalThis.__DSH_INSTALL_ROOT__;
	const onDisk = installRoot === void 0
		? void 0
		: join(installRoot, "@deepseek-ai", "dsh-ptc-runtime-node", "lib", "process.js");
	if (onDisk !== void 0 && existsSync(onDisk)) return [onDisk, String(maxMessageBytes)];
	const mapped = (path) => {
		const result = fs.processPathFromHostPath(path);
		if (result === void 0) throw new Error("PTC runtime bootstrap is unavailable in the subprocess execution world: " + path);
		return result;
	};
	return [mapped(fileURLToPath(new URL("./process.js", import.meta.url))), String(maxMessageBytes)];
}`

export const ptcLaunch: LoadPatch = {
  name: 'ptc-launch-node',
  filter: /dsh-ptc-runtime-node[\\/]lib[\\/](?:process|persistent-process|index)\.js$/,
  requires: ['function bootstrapArgs(fs, config, maxMessageBytes)', 'function scriptBootstrapArgs(fs, bootstrapPath, maxMessageBytes)'],
  apply: (code) => {
    let patched = replaceFunction(code, 'resolveLaunch', LAUNCH_SHIM)
    if (patched === undefined)
      return undefined
    patched = replaceFunction(patched, 'bootstrapArgs', BOOTSTRAP_ARGS_SHIM) ?? patched
    patched = replaceFunction(patched, 'scriptBootstrapArgs', BOOTSTRAP_SHIM) ?? patched
    // 补丁体用到 existsSync / join，确保它们在模块作用域可见。
    const header = 'import { existsSync } from "node:fs";\nimport { join } from "node:path";'
    return `${header}\n${patched}`
  },
}
