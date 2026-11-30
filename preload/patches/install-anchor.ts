// 补丁：dsh 的安装锚点 INSTALL_ANCHOR
//
// 上游用 import.meta.url 推出 ../package.json，编译产物里指向虚拟根，
// 而 profile 系统要用它对每个包做 realpath 与 node_modules 查找。
//
// 注意不能先试 existsSync(fromModule)：Bun 对 `~BUN` 下的路径会给出假阳性
// （不存在的文件也返回 true），那样永远命中虚拟根。编译产物一律用
// preload/install.ts 算好的安装根（globalThis.__DSH_INSTALL_ROOT__），
// 源码模式（没有嵌入资源）才保留原值。
import type { LoadPatch } from '../utils/patch.ts'

const ORIGINAL = 'const INSTALL_ANCHOR = fileURLToPath(new URL("../package.json", import.meta.url));'

const REPLACEMENT = `const INSTALL_ANCHOR = (() => {
	const installRoot = globalThis.__DSH_INSTALL_ROOT__;
	if (installRoot === undefined) return fileURLToPath(new URL("../package.json", import.meta.url));
	return join(installRoot, "@deepseek-ai", "dsh", "package.json");
})();`

export const installAnchor: LoadPatch = {
  name: 'install-anchor',
  filter: /dsh[\\/]lib[\\/]profile-boot-.*\.js$/,
  requires: [ORIGINAL],
  apply: (code) => {
    const patched = code.replace(ORIGINAL, REPLACEMENT)
    return patched === code
      ? undefined
      : patched
  },
}
