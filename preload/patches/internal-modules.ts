import type { LoadPatch } from '../utils/patch.ts'
// 补丁：dsh-app-boot 的 internalModules()
//
// 它返回 Node 私有 ESM/CJS loader，用来做插件包解析。JSC 没有这些内部模块，
// 而调用方（installRuntimeInterception）没有降级路径，直接抛错会让整个启动失败。
// 这里用公开 API 拼一个等价对象：解析走 import.meta.resolve，CJS 侧用 node:module 的 Module。
import { replaceFunction } from '../utils/source.ts'

const SHIM = `function internalModules() {
	const Module = createRequire(import.meta.url)("node:module");
	const resolveToUrl = (specifier, parentURL) => {
		let parent;
		try { parent = parentURL ? new URL(parentURL) : void 0; } catch { parent = void 0; }
		const url = parent ? import.meta.resolve(specifier, parent) : import.meta.resolve(specifier);
		return { url: typeof url === "string" ? url : url.href };
	};
	const esm = {
		resolveSync(parent, request) {
			return resolveToUrl(request.specifier, typeof parent === "string" ? parent : void 0);
		},
		resolve(parent, request) {
			return resolveToUrl(request.specifier, typeof parent === "string" ? parent : void 0);
		},
		getOrCreateModuleJob() {
			throw new Error("[dsh-bun] internal module jobs are unavailable");
		}
	};
	return {
		esm,
		esmDefaultResolve: (specifier, context) => resolveToUrl(specifier, context?.parentURL),
		esmConditions: ["node", "import"],
		cjs: Module.Module ?? Module,
		cjsConditions: ["node", "require"],
		modern: true
	};
}`

export const internalModules: LoadPatch = {
  name: 'internal-modules',
  filter: /dsh-app-boot[\\/].*\.(?:js|mjs|cjs)$/,
  apply: code => replaceFunction(code, 'internalModules', SHIM),
}
