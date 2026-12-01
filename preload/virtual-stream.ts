// 给虚拟文件系统补上流式读取（兼容性保留）。
//
// 官方列出的可读 API 是 existsSync / statSync / readdirSync / readFileSync 与
// Bun.file()，**不含 createReadStream**；对嵌入到 exe 的资源路径，流式读取会
// 直接 ENOENT，而 readFileSync 正常。dsh-client-modules 正是用 createReadStream
// 把 /plugins/<pkg>/client.js 返回给浏览器，所以只要有任何资源走嵌入，缺了这层
// 兜底就会出现「页面能开、脚本全 404」。默认布局是全部落盘（真实路径），本补丁
// 在那种情况下不生效；保留它是为了让「部分嵌入」的配置也能正常工作。
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

/** 虚拟根；只在独立可执行文件里生效，源码模式下 import.meta.dir 是仓库目录。 */
const VIRTUAL_ROOT = Bun.isStandaloneExecutable
  ? import.meta.dir.replace(/\\\\/g, '/')
  : undefined

/**
 * 把 createReadStream 的入参统一成字符串路径。
 * @param path 原始入参（字符串、Buffer 或 file: URL）。
 * @returns 规范化后的路径；无法判定时返回 undefined。
 */
function asPath(path: unknown): string | undefined {
  if (typeof path === 'string')
    return path.replace(/\\\\/g, '/')
  if (Buffer.isBuffer(path))
    return path.toString().replace(/\\\\/g, '/')
  if (path instanceof URL) {
    if (path.protocol !== 'file:')
      return undefined
    return fileURLToPath(path).replace(/\\\\/g, '/')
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
    if (resolved !== undefined && resolved.startsWith(VIRTUAL_ROOT) && fs.existsSync(resolved)) {
      const stream = Bun.file(resolved).stream()
      return Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]) as unknown as ReturnType<typeof fs.createReadStream>
    }
    return original.call(fs, path, options)
  }
  fs.createReadStream = patched as typeof fs.createReadStream
}
