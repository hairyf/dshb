import { existsSync, statSync } from 'node:fs'
// 让 createRequire(...).resolve() 认得发布包的目录命名。
//
// 发布包里资源目录叫 vendor/（npm 打包无条件排除名为 node_modules 的目录），
// 于是 createRequire(x).resolve("<pkg>/<sub>") 的 Node 查找链全部落空。
// 实测后果：dsh-client-modules 靠它定位每个插件的 package.json 与 client 资源，
// 解析失败时它静默返回空清单——页面照常 200，但 __DSH_BOOT__.entries 是空的，
// 浏览器端一个模块都不加载。启动日志里没有任何错误，很容易被漏掉。
//
// 这里在原生解析失败后，按 <installRoot>/<spec>、<embedRoot>/<spec> 直接探测。
// 只覆盖「包名 + 子路径」的用法；裸包名仍按原生失败抛出，避免返回错误入口。
import Module from 'node:module'
import { isAbsolute, join } from 'node:path'

/**
 * 在安装根与嵌入根下找 spec 对应的真实文件。
 * @param spec 解析目标，形如 @scope/pkg/sub/file.js。
 * @returns 命中时返回绝对路径。
 */
function probeRoots(spec: string): string | undefined {
  if (spec.startsWith('.') || isAbsolute(spec))
    return undefined
  const roots = [globalThis.__DSH_INSTALL_ROOT__, globalThis.__DSH_EMBED_ROOT__]
  for (const root of roots) {
    if (root === undefined)
      continue
    const candidate = join(root, ...spec.split('/'))
    try {
      if (existsSync(candidate) && statSync(candidate).isFile())
        return candidate
    }
    catch {
      // 继续下一个根。
    }
  }
  return undefined
}

if (globalThis.__DSH_INSTALL_ROOT__ !== undefined || globalThis.__DSH_EMBED_ROOT__ !== undefined) {
  const originalCreateRequire = Module.createRequire
  const patched = function createRequirePatched(filename: string | URL): NodeJS.Require {
    const require = originalCreateRequire(filename as string)
    const nativeResolve = require.resolve
    const resolve = function resolvePatched(
      this: NodeJS.Require,
      spec: string,
      options?: { paths?: string[] },
    ): string {
      try {
        return nativeResolve.call(this, spec, options as never)
      }
      catch (error) {
        const fallback = probeRoots(spec)
        if (fallback !== undefined)
          return fallback
        throw error
      }
    }
    ;(resolve as unknown as { paths: typeof nativeResolve.paths }).paths = nativeResolve.paths
    require.resolve = resolve as NodeJS.Require['resolve']
    return require
  }
  Module.createRequire = patched as typeof Module.createRequire
}
