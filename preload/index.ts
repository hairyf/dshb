// 运行期补丁的唯一入口。
//
// 两种加载方式都指向这里：
//   - 源码模式：bunfig.toml 的 preload = ["./preload/index.ts"]
//   - 编译产物：index.ts 里 import './preload/index.ts'（exe 没有 bunfig.toml）
//
// 顺序有意义：toString / undici 是底层运行时行为，worker 依赖它们，
// plugins 注册 Bun.plugin 供后续模块加载使用，realpath / install 是编译产物专属。
import './toString.ts'
import './undici.ts'
import './worker.ts'
import './plugins.ts'
import './realpath.ts'
import './install.ts'
import './virtual-stream.ts'
import './resolve-fallback.ts'
