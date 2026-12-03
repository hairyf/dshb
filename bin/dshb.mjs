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
import { existsSync } from 'node:fs'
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

const binary = findBinary()

if (binary === undefined) {
  console.error(`dshb: 当前平台 (${slug}) 没有可用的二进制`)
  console.error(`dshb: 期望安装 @dshb/${slug}，可尝试重新安装 @dshb/dsh`)
  process.exit(1)
}

// 依赖在根 node_modules：把它的位置传给 exe。
function installRoot() {
  try {
    const require = createRequire(import.meta.url)
    const manifest = require.resolve('@deepseek-ai/dsh/package.json')
    return dirname(dirname(dirname(manifest)))
  }
  catch {
    return undefined
  }
}

const root = installRoot()
const child = spawn(binary, process.argv.slice(2), {
  stdio: 'inherit',
  env: {
    ...process.env,
    ...(root === undefined
      ? {}
      : { DSH_BUN_INSTALL_ROOT: root }),
  },
})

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
