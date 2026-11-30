// 编译产物的入口：先装运行期补丁，再跑 CLI。
//
// 为什么单独一个文件：Bun 1.4.5 的 `bun build` 不读 bunfig.toml 的 preload
// （实测顶层 preload 对 bun build 完全不生效），所以编译产物必须自己引入补丁。
// 源码模式走 bunfig.toml 的 preload，index.ts 保持干净。
import './preload/index.ts'
import './index.ts'
