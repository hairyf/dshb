// 补丁：node-pty 的原生模块定位
//
// node-pty 用 node-gyp-build 在 **安装时** 把原生模块的绝对路径写进
// lib/utils.js 的 binaries 表，例如：
//   "conpty": "E:\\projects\\dsh-bun\\node_modules\\node-pty\\prebuilds\\win32-x64\\conpty.node"
// 打进发布包后这个路径在用户机器上不存在，dlopen 失败报
//   Failed to get conpty.node module handle, error code: 126（ERROR_MOD_NOT_FOUND）
//
// 也不能用 __dirname 相对定位：编译产物里 __dirname 是**构建机**的源码目录，
// 而 import.meta.dir 是虚拟根，两者都不是发布包所在的磁盘位置。
// 唯一可靠的锚点是 preload/install.ts 算好的安装根（exe 同目录的 vendor/）。
import type { LoadPatch } from '../utils/patch.ts'

const ORIGINAL = /const binaries = \{[\s\S]*?\};/

const REPLACEMENT = `const __dshNodePtyDir = (() => {
		const installRoot = globalThis.__DSH_INSTALL_ROOT__;
		if (installRoot !== void 0) return require("node:path").join(installRoot, "node-pty");
		return require("node:path").join(__dirname, "..");
	})();
	const binaries = {
		"conpty": require("node:path").join(__dshNodePtyDir, "prebuilds", process.platform + "-" + process.arch, "conpty.node"),
		"conpty_console_list": require("node:path").join(__dshNodePtyDir, "prebuilds", process.platform + "-" + process.arch, "conpty_console_list.node"),
	};`

export const nodePtyNative: LoadPatch = {
  name: 'node-pty/native-path',
  filter: /node-pty[\\/]lib[\\/]utils\.js$/,
  // 替换源码是 CJS（require / __dirname），只在打包时用；运行期按 ESM 解析会丢导出。
  buildOnly: true,
  requires: ['function loadNativeModule('],
  apply: (code) => {
    const patched = code.replace(ORIGINAL, REPLACEMENT)
    return patched === code
      ? undefined
      : patched
  },
}
