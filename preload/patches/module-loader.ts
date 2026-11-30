import type { LoadPatch } from '../utils/patch.ts'
// 补丁：cordis-plugin-loader 的 ModuleLoader.fromInternal()
//
// 它返回 Node 私有 loader，Cordis 用它 import 插件。JSC 下拿不到，于是退回到 profile 目录的
// resolve.mjs —— 那会让 Bun 的 auto-install 去拉一份版本不匹配的插件。
// 换成基于 import.meta.resolve 的 loader：先查内置注册表（编译产物里插件都打在 exe 内，
// 必须与宿主共享同一模块实例），未命中的再按安装目录解析。
import { replaceFunction } from '../utils/source.ts'

const SHIM = `	function fromInternal() {
		if (_cachedLoader) return _cachedLoader;
		const selfUrl = import.meta.url;
		const resolveUrl = (specifier, base) => {
			if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("file:")) {
				return new URL(specifier, base ?? selfUrl).href;
			}
			// 先按发起方（profile 目录）的 node_modules 链找，profile 自己装的插件在这里；
			// 再退回安装目录，宿主内置包在那里。
			const probed = globalThis.__DSH_RESOLVE_SPECIFIER__?.(specifier, base ?? selfUrl);
			if (probed !== void 0) return probed;
			for (const parent of [globalThis.__DSH_INSTALL_BASE_URL__, base, selfUrl]) {
				if (!parent) continue;
				try {
					return import.meta.resolve(specifier, new URL(parent));
				} catch {}
			}
			return import.meta.resolve(specifier, new URL(selfUrl));
		};
		const loader = {
			version: "v2",
			resolveSync(parent, request) {
				return { url: resolveUrl(request.specifier, typeof parent === "string" ? parent : void 0) };
			},
			resolve(parent, request) {
				return { url: resolveUrl(request.specifier, typeof parent === "string" ? parent : void 0) };
			},
			async import(specifier, base, _attributes) {
				const builtin = globalThis.__DSH_BUILTIN_PLUGINS__?.[specifier];
				if (builtin !== void 0) return await builtin();
				return await import(resolveUrl(specifier, base));
			},
			getOrCreateModuleJob() {
				throw new Error("[dsh-bun] internal module jobs are unavailable");
			}
		};
		return _cachedLoader = loader;
	}`

export const moduleLoader: LoadPatch = {
  name: 'module-loader',
  filter: /cordis-plugin-loader[\\/].*\.(?:js|mjs|cjs)$/,
  requires: ['function fromInternal('],
  apply: code => replaceFunction(code, 'fromInternal', SHIM),
}
