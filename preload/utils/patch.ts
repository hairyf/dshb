// 补丁的两种形态：改写源码，或把裸模块名重定向到别处。
// 每个补丁单独一个文件（见 preload/*.ts），由 preload/patches.ts 汇总。

/** 改写某个文件的源码。 */
export interface LoadPatch {
  /** 补丁名，出现在构建报告与告警里。 */
  readonly name: string
  /** 目标文件路径正则（对绝对路径匹配）。 */
  readonly filter: RegExp
  /**
   * 该补丁依赖的上游源码标记。给定时，自检要求每个标记都能在 filter 命中的
   * 文件里找到——上游改了实现就会 MISS，构建直接失败，而不是静默产出一个
   * 功能缺失的可执行文件。
   */
  readonly requires?: readonly string[]
  /**
   * 只在构建期生效，运行期（preload/plugins.ts）不注册。
   * 运行期 onLoad 返回的 contents 一律按 ESM 解析，命中 CJS 文件会丢掉导出；
   * 只服务于打包产物的补丁（内嵌 .node、改写 __dirname 等）必须跳过运行期。
   */
  readonly buildOnly?: boolean
  /** 返回改写后的源码；返回 undefined 表示该文件不需要改动。 */
  apply: (code: string, filePath: string) => string | undefined
}

/** 把裸模块名重定向到虚拟模块或指定入口。 */
export interface ResolvePatch {
  readonly name: string
  readonly filter: RegExp
  /**
   * 返回重定向目标，或 undefined 表示交给打包器默认处理。
   * 带 namespace 的走虚拟模块表，不带的按真实文件路径加载。
   */
  resolve: (path: string) => { path: string, namespace?: string } | undefined
}

/** 虚拟模块命名空间，避免与真实文件路径冲突。 */
export const VIRTUAL_NAMESPACE = 'dsh-virtual'

/** 同一 filter 的补丁合并成一组：Bun 只用第一个命中的 onLoad 钩子。 */
export interface LoadPatchGroup {
  readonly filter: RegExp
  readonly patches: readonly LoadPatch[]
}

/** 按 filter 分组，保持注册顺序。 */
export function groupLoadPatches(patches: readonly LoadPatch[]): LoadPatchGroup[] {
  const groups = new Map<string, { filter: RegExp, patches: LoadPatch[] }>()
  for (const patch of patches) {
    const key = patch.filter.source
    const group = groups.get(key) ?? { filter: patch.filter, patches: [] }
    group.patches.push(patch)
    groups.set(key, group)
  }
  return [
    ...groups.values(),
  ]
}

/**
 * 对一份源码依次应用一组补丁。
 * @returns 改写后的源码，以及实际生效的补丁名（用于构建报告）。
 */
export function applyPatchGroup(
  group: LoadPatchGroup,
  code: string,
  filePath: string,
): { code: string, applied: string[] } {
  let current = code
  const applied: string[] = []
  for (const patch of group.patches) {
    const next = patch.apply(current, filePath)
    if (next === undefined || next === current)
      continue
    current = next
    applied.push(patch.name)
  }
  return { code: current, applied }
}
