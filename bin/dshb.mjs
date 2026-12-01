#!/usr/bin/env node
// dshb 启动器：找到当前平台的预编译二进制并 exec。
//
// 二进制按平台拆成独立 npm 包（@dshb/<slug>），主包用 optionalDependencies 引用，
// npm 只装 os/cpu 匹配的那一个。平台包的布局与仓库内的 dist/ 完全一致：
//   @dshb/<slug>/dist/dsh[.exe]
//   @dshb/<slug>/dist/node_modules/**
//
// 二进制用 process.execPath 定位同目录的 node_modules，所以这里只负责启动它。
import { spawn } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import process from 'node:process'

/** 二进制文件名。 */
const BINARY = process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh'

/** 当前平台对应的包名后缀。 */
function platformSlug() {
  return `${process.platform}-${process.arch}`
}

const slug = platformSlug()

/** 解析已安装的平台包里的二进制路径。 */
function findBinary() {
  try {
    const require = createRequire(import.meta.url)
    const manifest = require.resolve(`@dshb/${slug}/package.json`)
    const candidate = join(dirname(manifest), 'dist', BINARY)
    if (existsSync(candidate))
      return candidate
  }
  catch {}
  return undefined
}

/**
 * 把平台包里的 vendor 改成 node_modules 再启动。
 *
 * npm/bun 打包会无条件丢弃名为 node_modules 的目录，所以发布包里只能叫 vendor；
 * 但 Node 的模块解析链只认 node_modules。改名之前 createRequire().resolve() 与
 * cordis loader 的 resolveSync 全部落空，客户端模块清单静默变空——页面能打开，
 * 浏览器端一个模块都不加载，日志里没有任何错误。
 * 只在本包自己的安装目录内改名；只读安装等失败情况保持原样，由二进制自行处理。
 * @param binaryPath 二进制路径。
 */
function ensureCanonicalLayout(binaryPath) {
  const distDir = dirname(binaryPath)
  const vendor = join(distDir, 'vendor')
  const canonical = join(distDir, 'node_modules')
  if (!existsSync(vendor) || existsSync(canonical))
    return
  try {
    renameSync(vendor, canonical)
  }
  catch {}
}

const binary = findBinary()

if (binary === undefined) {
  console.error(`dshb: 当前平台 (${slug}) 没有可用的二进制`)
  console.error(`dshb: 期望安装 @dshb/${slug}，可尝试重新安装 @dshb/dsh`)
  process.exit(1)
}

ensureCanonicalLayout(binary)

const child = spawn(binary, process.argv.slice(2), { stdio: 'inherit' })

// 转发退出信号，让 Ctrl-C 等交互与直接运行二进制一致。
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => child.kill(signal))
}

child.on('exit', (code, signal) => {
  if (signal !== null) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 1)
})

child.on('error', (error) => {
  console.error(`dshb: 启动失败: ${error.message}`)
  process.exit(1)
})
