// 定位并替换打包后 JS 里的函数定义。
// 用括号扫描而不是匹配固定结尾文本：上游改函数体不会让补丁失配。

/**
 * 定位 `function NAME(...) { ... }` 的范围。
 * @returns 函数起始下标与收尾 `}` 的下标；找不到返回 undefined。
 */
export function findFunctionRange(code: string, name: string): { start: number, end: number } | undefined {
  const match = new RegExp(`(?:^|[\\s;])function\\s+${name}\\s*\\(`).exec(code)
  if (match === null)
    return undefined
  const fnIndex = code.indexOf('function', match.index)
  const bodyStart = code.indexOf('{', fnIndex)
  if (fnIndex === -1 || bodyStart === -1)
    return undefined
  let depth = 0
  for (let index = bodyStart; index < code.length; index += 1) {
    const char = code[index]
    if (char === '"' || char === '\'' || char === '`') {
      index = skipString(code, index)
      continue
    }
    if (char === '/' && code[index + 1] === '/') {
      const newline = code.indexOf('\n', index)
      index = newline === -1
        ? code.length
        : newline
      continue
    }
    if (char === '/' && code[index + 1] === '*') {
      const close = code.indexOf('*/', index + 2)
      index = close === -1
        ? code.length
        : close + 1
      continue
    }
    if (char === '{') {
      depth += 1
    }
    else if (char === '}') {
      depth -= 1
      if (depth === 0)
        return { start: fnIndex, end: index }
    }
  }
  return undefined
}

/** 跳过一段字符串字面量（含模板串的 `${` 嵌套），返回收尾引号的下标。 */
function skipString(code: string, start: number): number {
  const quote = code[start]
  let depth = 0
  for (let index = start + 1; index < code.length; index += 1) {
    const char = code[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (quote === '`' && char === '$' && code[index + 1] === '{') {
      depth += 1
      index += 1
      continue
    }
    if (quote === '`' && char === '}' && depth > 0) {
      depth -= 1
      continue
    }
    if (char === quote && depth === 0)
      return index
  }
  return code.length - 1
}

/**
 * 用 `replacement` 替换整个函数定义。
 * @returns 改写后的源码；找不到该函数时返回 undefined。
 */
export function replaceFunction(code: string, name: string, replacement: string): string | undefined {
  const range = findFunctionRange(code, name)
  if (range === undefined)
    return undefined
  return code.slice(0, range.start) + replacement + code.slice(range.end + 1)
}

/** 转义正则元字符。 */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
