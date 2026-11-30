import type { LoadPatch } from '../utils/patch.ts'
// 补丁：dsh-lazy-require 的 createLazyRequire()
//
// 它用 createRequire(import.meta.url)(specifier) 延迟加载可选的原生/CJS 依赖
// （node-pty、sharp、koffi、@xterm/headless …）。编译产物里 import.meta.url 是虚拟根
// B:/~BUN，require 解析不到任何裸包名，终端、附件、Windows 进程等能力全部退化成不可用。
//
// 这里加一条兜底：require 失败时查 install.ts 预先装好的模块表
// （globalThis.__DSH_LAZY_MODULES__），表里的模块是打进 exe 的同一份实例。
import { replaceFunction } from '../utils/source.ts'

const SHIM = `	function createLazyRequire(specifier, parentURL) {
		const require = createRequire(parentURL);
		let loaded = false;
		let value;
		return () => {
			if (!loaded) {
				try {
					value = require(specifier);
				} catch (error) {
					const bundled = globalThis.__DSH_LAZY_MODULES__?.[specifier];
					if (bundled === undefined) throw error;
					value = bundled;
				}
				loaded = true;
			}
			return value;
		};
	}`

export const lazyRequire: LoadPatch = {
  name: 'lazy-require',
  filter: /dsh-lazy-require[\\/]lib[\\/]index\.js$/,
  requires: ['function createLazyRequire('],
  apply: code => replaceFunction(code, 'createLazyRequire', SHIM),
}
