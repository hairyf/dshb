// 补丁：让 realpath 认识编译产物内的虚拟路径（B:/~BUN/...）。
//
// 把资源用 --asset 嵌进 exe 后，包目录位于 Bun 的虚拟文件系统里：readFileSync /
// statSync / createRequire().resolve() 都正常，唯独 realpath 会去 lstat 盘符根
// （B:\）然后 ENOENT。dsh 的安装锚点、插件管理、技能扫描都要对包目录做 realpath，
// 所以这里把虚拟路径原样返回——它本来就是规范形式，没有符号链接可解。
//
// 真实磁盘路径完全不受影响：仍然交给原生实现。
//
// 两个入口都要补：dsh 的 realModuleDirectory() 在「非打包」分支用的是
// realpathSync.native，普通分支用的是 realpathSync 本身。
import { realpathSync } from 'node:fs'

/** 编译产物内的虚拟根：B:/~BUN（Windows）或 /$bunfs（POSIX）。 */
function isVirtualPath(path: unknown): boolean {
  const text = typeof path === 'string'
    ? path
    : path instanceof URL
      ? path.pathname
      : ''
  return text.includes('~BUN') || text.includes('$bunfs')
}

const native = realpathSync as unknown as ((path: unknown, options?: unknown) => string) & { native?: unknown }

/** 虚拟路径原样返回，其它交给原生实现。 */
function patched(path: unknown, options?: unknown): string {
  if (isVirtualPath(path)) {
    return typeof path === 'string'
      ? path
      : (path as URL).pathname
  }
  return native.call(realpathSync, path, options)
}

// 具名导入拿到的是模块求值时就绑定的函数对象，改不了；但 fs.realpathSync 与
// fs.realpathSync.native 这两个属性是运行期可写的，覆盖它们就能覆盖绝大多数调用点。
Object.assign(patched, { native: patched })
Object.assign(realpathSync, { native: patched })
