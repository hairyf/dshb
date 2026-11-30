// 补丁：dsh-app-boot 的 bundle 包目录解析
//
// 上游 `packageDirFromAnchor` 用 `createRequire(anchor).resolve.paths()` 走 Node 的
// node_modules 查找链。发布包里资源目录叫 vendor/（npm 打包无条件排除
// node_modules），所以那条链指向 vendor/node_modules —— 不存在，
// 于是 resolveBundleDir 找不到 dsh-base / dsh-web-app，profile 被静默跳过：
// 服务能起，但 Web UI 与核心插件全没。
//
// 改成先直接探测安装根（<installRoot>/<packageName>），与目录叫什么无关；
// 未命中再退回上游的查找链，保证源码模式与 profile 本地插件的行为不变。
import type { LoadPatch } from '../utils/patch.ts'
import { replaceFunction } from '../utils/source.ts'

const SHIM = `	function packageDirFromAnchor(anchor, packageName) {
		const installRoot = globalThis.__DSH_INSTALL_ROOT__;
		if (installRoot !== void 0) {
			const direct = join(installRoot, packageName);
			if (existsSync(join(direct, "package.json"))) return direct;
		}
		for (const searchPath of createRequire(anchor).resolve.paths(packageName) ?? []) {
			const candidate = join(searchPath, packageName);
			if (existsSync(join(candidate, "package.json"))) return candidate;
		}
	}`

export const bundleResolve: LoadPatch = {
  name: 'bundle-resolve',
  filter: /dsh-app-boot[\\/].*\.(?:js|mjs|cjs)$/,
  requires: ['function packageDirFromAnchor(anchor, packageName) {'],
  apply: code => replaceFunction(code, 'packageDirFromAnchor', SHIM),
}
