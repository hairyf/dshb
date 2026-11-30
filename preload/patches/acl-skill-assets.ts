// 补丁：dsh-sandbox-windows-acl 的诊断技能资源路径
//
// registerAclDiagnosisSkill() 用 import.meta.url 定位 assets/：
//   const packaged = fileURLToPath(new URL(`../assets/${ACL_DIAGNOSIS_SKILL}/`, import.meta.url));
// 编译产物里这个模块被打进 exe，import.meta.url 是虚拟根（B:/~BUN/root/dsh），
// 于是 ../assets/ 指向 B:/~BUN/root/assets/ —— 那里没有文件，技能注册静默失败。
//
// 磁盘上该包的 assets/ 是存在的（由 scripts/assets.gen.ts 保留），
// 所以这里改成「虚拟路径读不到就退回安装目录的真实路径」。
import type { LoadPatch } from '../utils/patch.ts'

// eslint-disable-next-line no-template-curly-in-string -- 这是上游源码的逐字副本，不是模板
const ORIGINAL = 'const packaged = fileURLToPath(new URL(`../assets/${ACL_DIAGNOSIS_SKILL}/`, import.meta.url));'

const REPLACEMENT = `const packaged = (() => {
	const fromModule = fileURLToPath(new URL(\`../assets/\${ACL_DIAGNOSIS_SKILL}/\`, import.meta.url));
	if (existsSync(fromModule)) return fromModule;
	// 编译产物：模块在虚拟根里，资源在安装目录的磁盘副本上。
	const installRoot = globalThis.__DSH_INSTALL_ROOT__;
	if (installRoot !== void 0) {
		const onDisk = join(installRoot, "@deepseek-ai", "dsh-sandbox-windows-acl", "assets", ACL_DIAGNOSIS_SKILL);
		if (existsSync(onDisk)) return onDisk + "/";
	}
	return fromModule;
})();`

export const aclSkillAssets: LoadPatch = {
  name: 'acl-skill-assets',
  filter: /dsh-sandbox-windows-acl[\\/]lib[\\/]types-.*\.js$/,
  requires: [ORIGINAL],
  apply: (code) => {
    if (!code.includes(ORIGINAL))
      return undefined
    const patched = code.replace(ORIGINAL, REPLACEMENT)
    // 补丁体用到 existsSync / join：原文件已有同名导入就复用，没有才补。
    const missing: string[] = []
    if (!/\bexistsSync\b/.test(code))
      missing.push('import { existsSync } from "node:fs";')
    if (!/\bjoin\b/.test(code))
      missing.push('import { join } from "node:path";')
    return missing.length === 0
      ? patched
      : `${missing.join('\n')}\n${patched}`
  },
}
