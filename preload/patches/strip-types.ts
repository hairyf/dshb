// 补丁：dsh-ptc-runtime-node 的 stripTypeScriptTypes
//
// 它从 node:module 导入 Node 22 的实验性 API，Bun 没有这个导出，导入阶段就会报
// "Export named 'stripTypeScriptTypes' not found"。
// 用 Bun.Transpiler 实现等价能力，并保持上游依赖的固定前后缀切片约定。
import type { LoadPatch } from '../utils/patch.ts'

const SHIM = `import * as __nodeModule from "node:module";
const __tsTranspiler = new Bun.Transpiler({ loader: "ts" });
const stripTypeScriptTypes = (code, options) => {
	if (typeof __nodeModule.stripTypeScriptTypes === "function") return __nodeModule.stripTypeScriptTypes(code, options);
	const PREFIX = "async function __dsh_program__() {\\n";
	const SUFFIX = "\\n}";
	if (code.startsWith(PREFIX) && code.endsWith(SUFFIX)) {
		const body = code.slice(PREFIX.length, code.length - SUFFIX.length);
		const out = __tsTranspiler.transformSync(PREFIX + body + SUFFIX);
		let inner = out.slice(PREFIX.length).replace(/\\s+$/, "");
		if (inner.endsWith("}")) inner = inner.slice(0, -1);
		return PREFIX + inner + SUFFIX;
	}
	return __tsTranspiler.transformSync(code);
};`

// filter 必须窄到只命中真正含该导入的文件（lib/index.js），否则它会遮蔽同一包里
// 更靠后的补丁 —— Bun 只使用第一个命中的 onLoad 钩子。
export const stripTypes: LoadPatch = {
  name: 'strip-types',
  filter: /dsh-ptc-runtime-node[\\/]lib[\\/](?:process|persistent-process|index)\.js$/,
  requires: ['stripTypeScriptTypes'],
  apply: (code) => {
    const patched = code.replace(/import\s*\{\s*stripTypeScriptTypes\s*\}\s*from\s*"node:module";/, SHIM)
    return patched === code
      ? undefined
      : patched
  },
}
