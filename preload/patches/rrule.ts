import type { ResolvePatch } from '../utils/patch.ts'
// 补丁：rrule 的入口
//
// rrule 的 ESM 构建（package.json 的 module 字段）只导出具名符号，没有默认导出；
// 而 dsh-util-time 用的是 `import rrulePackage from "rrule"`。
// Node 走 main（CJS）所以没问题，Bun 打包器优先 module（ESM）就会报
// "No matching export ... for import default"。这里显式指回 CJS 入口。
import { createRequire } from 'node:module'

let cjsEntry: string | undefined

/** 惰性解析：只在真的遇到 rrule 时才查一次。 */
function rruleCjs(): string | undefined {
  if (cjsEntry !== undefined)
    return cjsEntry
  try {
    cjsEntry = createRequire(import.meta.url).resolve('rrule')
  }
  catch {
    cjsEntry = undefined
  }
  return cjsEntry
}

export const rruleCjsEntry: ResolvePatch = {
  name: 'rrule-cjs',
  filter: /^rrule$/,
  resolve: (path) => {
    const entry = path === 'rrule'
      ? rruleCjs()
      : undefined
    return entry === undefined
      ? undefined
      : { path: entry }
  },
}
