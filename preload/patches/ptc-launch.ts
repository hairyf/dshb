import type { LoadPatch } from '../utils/patch.ts'
// 补丁：dsh-ptc-runtime-node 的 worker 启动
//
// 两处都需要改写：
//
// 1. resolveLaunch() —— worker 脚本 (lib/process.js) 依赖 module.registerHooks，
//    那是 Node 独有 API，Bun/JSC 没有实现，所以 worker 必须跑在真正的 Node.js 上。
//    编译产物里 process.execPath 是 dsh.exe，默认会拿它当 Node 用。
//
// 2. scriptBootstrapArgs() —— 它用 import.meta.url 拼 worker 脚本路径，
//    编译产物里那是虚拟根 B:/~BUN，子进程根本找不到该文件。改成磁盘上的真实路径。
import { replaceFunction } from '../utils/source.ts'

const LAUNCH_SHIM = `	function resolveLaunch(config) {
		if (config !== void 0) return config;
		// worker 现在由 ptc-bun-runtime 补丁改造成能在 Bun 上运行，
		// 所以直接用当前可执行文件（编译产物就是 dsh.exe 自己），不再依赖系统 Node。
		return { kind: "node-script", executable: process.execPath };
	}`

/**
 * bootstrapArgs 对 node-script 会插 `--experimental-vm-modules` —— 那是 Node 参数，
 * Bun 不认，worker 一启动就退出（表现为 "worker-exit: Node process exited (0)"）。
 * 编译产物里 worker 跑在 Bun 上，按 embedded 分支只传 maxMessageBytes 即可。
 */
const BOOTSTRAP_ARGS_MARKER = 'case "node-script": return ["--experimental-vm-modules", ...scriptBootstrapArgs(fs, config.bootstrapPath, maxMessageBytes)];'

const BOOTSTRAP_ARGS_REPLACEMENT = 'case "node-script": return globalThis.__DSH_BUN_EXECUTABLE__ !== void 0 ? scriptBootstrapArgs(fs, config.bootstrapPath, maxMessageBytes) : ["--experimental-vm-modules", ...scriptBootstrapArgs(fs, config.bootstrapPath, maxMessageBytes)];'

/**
 * worker 的 env 由上游逐键重建：它把所有 process.env 键置 undefined（等于清空），
 * 再按需补几个。编译产物里 exe 必须以 Bun 运行时身份跑脚本，所以这里把
 * BUN_BE_BUN 补回去，否则 worker 走 dsh CLI 解析、启动即退出。
 */
const WORKER_ENV_MARKER = 'const env = Object.fromEntries(Object.keys(process.env).filter((key) => !STARTUP_ENVIRONMENT_NAMES.has(key.toUpperCase()) && key.toUpperCase() !== "ELECTRON_RUN_AS_NODE").map((key) => [key, void 0]));'

const WORKER_ENV_REPLACEMENT = `${WORKER_ENV_MARKER}
		// 编译产物：exe 需要 BUN_BE_BUN=1 才会以 bun 身份执行 worker 脚本。
		if (globalThis.__DSH_BUN_EXECUTABLE__ !== void 0) env.BUN_BE_BUN = "1";`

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
  apply: (code) => {
    let patched = replaceFunction(code, 'resolveLaunch', LAUNCH_SHIM)
    if (patched === undefined)
      return undefined
    patched = replaceFunction(patched, 'scriptBootstrapArgs', BOOTSTRAP_SHIM) ?? patched
    // index.js 里 worker 的 env 重建点；只有该文件含这段。
    if (patched.includes(WORKER_ENV_MARKER))
      patched = patched.replace(WORKER_ENV_MARKER, WORKER_ENV_REPLACEMENT)
    // Bun 下不能传 Node 专属的 --experimental-vm-modules。
    if (patched.includes(BOOTSTRAP_ARGS_MARKER))
      patched = patched.replace(BOOTSTRAP_ARGS_MARKER, BOOTSTRAP_ARGS_REPLACEMENT)
    // 补丁体用到 existsSync / join，确保它们在模块作用域可见。
    const header = 'import { existsSync } from "node:fs";\nimport { join } from "node:path";'
    return `${header}\n${patched}`
  },
}
