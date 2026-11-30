#!/usr/bin/env node
// dshb 启动器：把命令转发给当前平台的编译产物。
//
// package.json 的 bin 不能写平台相关路径（Windows 是 dist/dsh.exe，POSIX 是 dist/dsh），
// 所以 bin 指向这个脚本，由它在运行期挑对文件再 exec。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const binary = join(root, 'dist', process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh')

if (!existsSync(binary)) {
  console.error(`dshb: 找不到编译产物 ${binary}`)
  console.error('dshb: 先运行 "bun run build" 生成它')
  process.exit(1)
}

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
