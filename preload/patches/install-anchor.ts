// 补丁：dsh 的安装锚点 INSTALL_ANCHOR
//
// 它由 import.meta.url 推出（../package.json），编译产物里指向不存在的虚拟目录，
// 而 profile 系统要用它对每个包做 realpath 与 node_modules 查找。
// 编译产物下改为指向 exe 同目录的 node_modules；源码模式保持原值。
import type { LoadPatch } from '../utils/patch.ts'

const ORIGINAL = 'const INSTALL_ANCHOR = fileURLToPath(new URL("../package.json", import.meta.url));'

const REPLACEMENT = `const INSTALL_ANCHOR = (() => {
	const fromModule = fileURLToPath(new URL("../package.json", import.meta.url));
	if (existsSync(fromModule)) return fromModule;
	const installRoot = globalThis.__DSH_INSTALL_ROOT__ ?? join(dirname(process.execPath), "node_modules");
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
