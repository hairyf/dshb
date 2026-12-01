import { runCli } from '@deepseek-ai/dsh/lib/bin.js'

// CLI 入口。运行期补丁由 bunfig.toml 的 preload 提供（源码模式），
// 编译产物由 entry.ts 在本模块之前引入同一份 preload。
runCli().catch((error: any) => {
  console.error(error)
  process.exit(1)
})
