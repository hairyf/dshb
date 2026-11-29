// 补丁：node-addon-require-builtin
//
// 上游用它绕过 --expose-internals 直接加载 Node 私有模块（internal/modules/esm/loader 等）。
// 它是针对 V8 内存布局的 C++ 插件，JavaScriptCore 里既没有这些内部模块，也没有对应结构，
// 加载必然失败。换成「调用即抛错」的虚拟模块，让 dsh-hmr / cordis-plugin-loader 的
// try-catch 降级路径生效（dsh-app-boot 没有降级路径，见 internal-modules.ts）。
import type { ResolvePatch } from '../utils/patch.ts'

/** 模块标识；虚拟模块源码见 VIRTUAL_SOURCE。 */
export const ADDON_MODULE = 'node-addon-require-builtin'

/** 虚拟模块内容：保持 CommonJS 互操作所需的 default 导出。 */
export const VIRTUAL_SOURCE = `export function requireBuiltin(id) {
	throw new Error('[dsh-bun] Builtin "' + id + '" is not supported in JavaScriptCore.');
}
export default { requireBuiltin };`

export const addonStub: ResolvePatch = {
  name: 'addon-stub',
  filter: new RegExp(`^${ADDON_MODULE}$`),
  resolve: path => (path === ADDON_MODULE
    ? { path, namespace: 'dsh-virtual' }
    : undefined),
}
