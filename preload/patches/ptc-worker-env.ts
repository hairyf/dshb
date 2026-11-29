// 补丁：dsh-ptc-runtime-node 的 worker 环境白名单
//
// PTC 用 [process.execPath, process.js, ...] 起 worker。编译产物里 execPath 就是 dsh.exe，
// 需要 BUN_BE_BUN=1 让它以 bun 的身份运行脚本。但 worker 的环境是「只保留白名单」构造的
// （见 STARTUP_ENVIRONMENT_NAMES），BUN_BE_BUN 会被显式删除，子进程于是把脚本路径当成
// profile 名，报 "error: --profile <name> is required"。
//
// 把 BUN_BE_BUN 加进白名单，让它随环境传给 worker。
import type { LoadPatch } from '../utils/patch.ts'

export const ptcWorkerEnv: LoadPatch = {
  name: 'ptc-worker-env',
  filter: /dsh-ptc-runtime-node[\\/]lib[\\/]index\.js$/,
  apply: (code) => {
    const marker = 'const STARTUP_ENVIRONMENT_NAMES = new Set(['
    if (!code.includes(marker))
      return undefined
    const patched = code.replace(
      /const STARTUP_ENVIRONMENT_NAMES = new Set\(\[/,
      `const STARTUP_ENVIRONMENT_NAMES = new Set([\n\t"BUN_BE_BUN",`,
    )
    return patched === code
      ? undefined
      : patched
  },
}
