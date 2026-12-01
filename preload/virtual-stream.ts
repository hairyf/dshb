// 给虚拟文件系统补上流式读取。
//
// 官方文档列出的可读 API 是 `existsSync` / `statSync` / `readdirSync` /
// `readFileSync` 与 `Bun.file()`——**不含 createReadStream**。实测确认：
//
//   exists: true  readFileSync: 1909 chars
//   createReadStream ERROR: ENOENT ... 'B:\\~BUN\\root\\node_modules\\...'
//
// dsh-client-modules 正是用 createReadStream 把 /plugins/<pkg>/client.js 流式
// 返回给浏览器，于是嵌入 exe 的客户端模块一律 404：页面能打开，脚本加载失败。
// 这里把虚拟路径的读取改走 `Bun.file().stream()`（文档推荐的 API），
// 让包可以整体嵌入而不必留在磁盘。
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

/** 虚拟根；只在独立可执行文件里生效，源码模式下 import.meta.dir 是仓库目录。 */
const VIRTUAL_ROOT = Bun.isStandaloneExecutable
  ? import.meta.dir.replace(/\\/g, '/')
  : undefined

/**
 * 把 createReadStream 的入参统一成字符串路径。
 * @param path 原始入参（字符串、Buffer 或 file: URL）。
 * @returns 规范化后的路径；无法判定时返回 undefined。
 */
function asPath(path: unknown): string | undefined {
  if (typeof path === 'string')
    return path.replace(/\\/g, '/')
  if (Buffer.isBuffer(path))
    return path.toString().replace(/\\/g, '/')
  if (path instanceof URL) {
    if (path.protocol !== 'file:')
      return undefined
    return fileURLToPath(path).replace(/\\/g, '/')
  }
  return undefined
}

if (VIRTUAL_ROOT !== undefined) {
  const original = fs.createReadStream
  const patched = function createReadStreamPatched(
    path: Parameters<typeof fs.createReadStream>[0],
    options?: Parameters<typeof fs.createReadStream>[1],
  ): ReturnType<typeof fs.createReadStream> {
    const resolved = asPath(path)
    // 只在「虚拟根下确实存在」时接管：不存在的路径仍交给原生实现，
    // 这样调用方拿到的还是标准的 ENOENT，404 语义不变。
    if (resolved !== undefined && resolved.startsWith(VIRTUAL_ROOT) && fs.existsSync(resolved)) {
      const stream = Bun.file(resolved).stream()
      return Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]) as unknown as ReturnType<typeof fs.createReadStream>
    }
    return original.call(fs, path, options)
  }
  fs.createReadStream = patched as typeof fs.createReadStream
}
