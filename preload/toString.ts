// 为什么需要这个补丁：JSC（Bun）与 V8 对「原生函数」的 Function.prototype.toString 输出格式不同。
//   V8      ："function Object() { [native code] }"        —— 单行
//   旧版 JSC："function Object() {\n    [native code]\n}"  —— 多行 + 缩进
// 上游 dsh 会把 toString() 的返回值当源码文本做结构判断（JSON Schema 校验、Cordis 插件守卫），
// 多出来的换行会让这些判断失败。这里只把原生函数的输出压成 V8 的单行形态；
// 普通函数的源码必须逐字返回，一个字都不能动。
//
// 现状（Bun 1.4.5）：扫过全局 707 个函数 + node: 内置模块 324 个导出，没有一个是「原生且带换行」的，
// 所以这条补丁目前不改写任何输出，纯属守卫 —— 防的是 JSC 版本回退或个别内建函数的格式差异。
// 代价只有每次原生 toString 调用一次 includes()。
//
// 稳健性：主线程与 Worker 线程都会 preload 本文件，用标记位保证每个 realm 只包一层，
// 否则每多一层包装就多一次字符串扫描与函数调用。

const PATCHED = Symbol.for('dsh-bun.toString.patched')
const original = Function.prototype.toString

if (typeof original === 'function' && (original as any)[PATCHED] !== true) {
  // 用具名函数表达式，让 name（"toString"）与 length（0）和原生 toString 保持一致。
  const patched = function toString(this: unknown): string {
    const text = original.call(this)
    // 非原生函数原样返回：上游可能拿源码做指纹，改写会引入难以定位的差异。
    if (typeof text !== 'string' || !text.includes('[native code]'))
      return text
    // JSC 与 V8 的差异只在空白（换行、缩进），压缩空白即可对齐，其余字符不动。
    return text.replace(/\s+/g, ' ')
  }
  Object.defineProperty(patched, PATCHED, { value: true })
  try {
    Function.prototype.toString = patched
  }
  catch {
    // 理论上不可写；真遇到就保持原样 —— preload 抛错会让 CLI 起不来，代价远大于补丁失效。
  }
}
