import { runCli } from '@deepseek-ai/dsh/lib/bin.js'
// CLI 入口。编译产物没有 bunfig.toml，运行期补丁必须在这里显式引入；
// 源码模式下这几行与 bunfig 的 preload 重复，但模块只会执行一次。
import './preload/toString.ts'
import './preload/undici.ts'
import './preload/worker.ts'
import './preload/realpath.ts'
import './preload/install.ts'

await runCli()
