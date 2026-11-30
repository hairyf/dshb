# dshb

在 Bun（JavaScriptCore）上运行 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，并打包成可执行文件。

[![CI](https://github.com/hairyf/dsh-bun/actions/workflows/ci.yml/badge.svg)](https://github.com/hairyf/dsh-bun/actions/workflows/ci.yml)

上游 dsh 需要 Node.js + pnpm 和一份 800 MB 以上的 `node_modules`。dshb 把这些换成
一个可执行文件加一份磁盘资源目录，两者一起移动即可运行，目标机器不需要 Node、pnpm 或 Bun。

## 直接运行

```bash
# 不安装，直接跑
bunx dshb web --port 3085

# 或者本地仓库里
bun install
bun index.ts web --port 3085
```

参数原样透传给 dsh：profile 名在前，选项在后。

```bash
bunx dshb --help
bunx dshb headless "run the tests"
```

## 打包

```bash
bun run build
```

产物是 `dist/` 下的三类文件：

| 路径 | 内容 | 体积 |
| --- | --- | ---: |
| `dist/dsh.exe`（POSIX 上是 `dist/dsh`） | 宿主程序：CLI 与全部插件模块都打进可执行文件 | 164 MB |
| `dist/node_modules/**` | 只能按真实路径读取的资源：`package.json`、`cordis.patch.yml`、`lib/client*.js`、前端静态文件、locale、preset、图标、LibreOffice 引擎 | 196 MB |
| `dist/*.dll` | 原生扩展的伴生动态库（sharp 的 libvips、node-pty 的 conpty） | 19 MB |

合计 379 MB。可执行文件里 110 MB 是 Bun 运行时本身（一个只 `console.log(1)` 的编译产物也是 110 MB），
剩下 54 MB 才是打进 exe 的宿主 JS。

### 内置插件注册表按平台生成

`preload/generated/builtin-plugins.ts` 由 `scripts/builtins.gen.ts` 扫描官方 profile 模板、
全部 bundle 补丁与 preset 生成。它包含**平台专属条目**——例如 `dsh-cua-windows` 的清单声明了
`os: ["win32", "linux"]`，只在对应平台安装。

提交进仓库的那份是在某一个平台上生成的，别的平台 typecheck 会报「找不到模块」。
所以 CI 在每个平台先跑一次 `bun run build:registry` 再 typecheck。

### 压缩只压空白与语法，绝不改标识符

构建用 `minify: { whitespace: true, syntax: true }`。`dsh-api-gateway` 在 RPC 绑定时用
`Function.prototype.toString` 提取**形参名**：

```js
const source = Function.prototype.toString.call(implementation)
const open = source.indexOf('(')
const close = source.indexOf(')', open + 1)
```

`minify.identifiers` 会把 `(alpha, beta, gamma)` 改成 `(a,b,c)`，RPC 参数绑定随即失效。
实测 `whitespace` 与 `syntax` 都保留形参名（`toString()` 仍是 `"(alpha,beta,gamma)"`），
类名 `constructor.name` 也不受影响，所以这两项是安全的。

可执行文件用 `process.execPath` 定位同目录的 `node_modules`，整个 `dist` 可以整体移动。

资源目录里 188 MB 是 LibreOffice 引擎（`bin/dsoffice.exe` 一个文件就 177 MB），
其余 5 MB 才是宿主真正要读的东西。构建时按规则裁剪：源码、测试、TypeScript 声明、
sourcemap、C++ 源文件都不进分发；只剩 `package.json` 的包整包剔除。
每次生成前会先清空目标目录，避免上一轮的残留文件继续分发。

**磁盘只放子进程真正 import 到的包**。三个子进程脚本（PTC worker、沙箱 runner、
subprocess runner）会以 `[dsh.exe, lib/xxx.js]` 的形式在磁盘上真实运行，它们 import 的
每个包都必须存在。构建时从这三个入口按**源码里真实出现的 import**（含 `import()` 与
`createLazyRequire()`）做闭包，而不是按 `package.json` 的 `dependencies`——后者会把大量
只给宿主用、子进程根本 import 不到的包也算进来（实测声明闭包 45 个包，真实闭包只有 15 个）。
结果是磁盘 21 个包 / 1090 个文件，而不是之前的 48 个包 / 1436 个文件。

**Markdown 只保留运行期真的会读的那几种**：技能正文 `SKILL.md`（`dsh-skill-filesystem`
会扫描 `assets/*/SKILL.md` 和 `skills/*/SKILL.md`），以及 inspector devtools 的
`descriptions/*.md`（issue 说明）。其余 `.md`（README、CHANGELOG、第三方包的 `doc/`）
只是文档——代码里即使出现也只是注释里的链接，运行期读不到文件，因此不进分发。

**`skills/`、`assets/`、`templates/` 整目录保留**。这些目录的文件名不固定，代码按路径直读：
`new URL('../skills/personalized-pages.md', import.meta.url)`、
`../assets/<skill>/scripts/*.ps1`、`templates/<name>/**`（脚手架会被原样复制给用户）。
按扩展名白名单裁剪会漏掉 `.ps1`、`preview.svg`、模板里的 `index.js`，
表现为技能静默消失——这类漏洞不会报错，只能靠逐目录比对源包与分发产物发现。

### 编译产物里的相对资源路径

上游多个包用 `import.meta.url` 定位随包分发的资源。编译产物里 `import.meta.url` 指向
exe 自身（`file:///B:/~BUN/root/dsh.exe`），于是 `../skills/x.md` 解析到
`B:/~BUN/skills/x.md` —— 那里没有文件，读取静默失败。

`preload/patches/package-relative-url.ts` 把这类 `new URL('./…', import.meta.url)`
统一换成三段查找：原路径 → 嵌入根下的 `node_modules/<pkg>/` → 安装目录的磁盘副本。
覆盖 `dsh-creation-recommendations`、`dsh-plugin-recommendations`、
`dsh-experimental-speech-to-text-sensevoice`、`dsh-sandbox-windows-acl`。

注意 `__DSH_INSTALL_ROOT__` 本身已经是 `.../node_modules`，拼路径时不要再加一层。

### Bun 与 Node 的 `createRequire().resolve()` 差异

上游 `dsh-client-modules` 这样定位前端静态资源：

```js
createRequire(record.meta.manifestPath).resolve(`${pkg}/assets/${assetPath}`)
```

包的 `package.json` 声明了通配符子路径 `"./assets/*": "./lib/assets/*"`。同一份清单下：

| 运行时 | 结果 |
| --- | --- |
| Node | 解析到 `lib/assets/*.webp` |
| Bun 1.4.5 | `Cannot find module` |

Bun 的 `createRequire().resolve()` **不做 exports 通配符映射**，于是
`/plugins/<pkg>/assets/*` 一律 404（引导页、品牌图全部加载不出来）。

`preload/utils/manifest.ts` 的 `shimExportsWildcard()` 给这个调用套一层兜底：
原解析失败时读包的 `exports` 表，按 `./x/*` 规则手工映射一次；命中不了就原样抛出。

**它必须和 `inlinePackageManifest()` 在同一个补丁里**——Bun 只用第一个命中的 `onLoad`，
单独开一个窄 filter 会抢走 `dsh-client-modules/lib/index.js`，让 `../package.json`
失去内联，启动直接失败（`Cannot find module '../package.json'`）。

### 前端资源包必须留在磁盘

`createReadStream()` 读不到 `B:/~BUN` 里的嵌入资产，`createRequire()` 也只认真实
`node_modules`。所以带 `assets/` 且通过 HTTP 路由提供的前端包（引导页、品牌图）
必须整包留在磁盘上，见 `scripts/assets.gen.ts` 的 `HTTP_ASSET_PACKAGES`。

图片扩展名（`.webp` `.avif` `.jpg` `.jpeg` `.gif`）也在 `KEPT_EXTENSIONS` 里，
否则 `keep()` 会把它们剪掉。

### 关于资产嵌入

Bun 的 `--asset` 能把文件嵌进可执行文件，运行期用 `readFileSync(new URL('./x', import.meta.url))`
读出来（实测 100 次读 0.1 ms）。但本项目没有用它，原因：

- 前端静态资源和 `lib/client*.js` 由 web 服务器用 `createReadStream` 流式发送，
  而 `createReadStream` **读不到** `B:\~BUN` 里的嵌入资产（`readFileSync` 和 `Bun.file` 可以）。
- 子进程脚本（PTC worker、沙箱 runner）需要真实文件路径给 Node 加载。
- LibreOffice 引擎是 177 MB 的独立 exe，本来就不能嵌进宿主进程。

所以这些资源留在磁盘上，只有宿主 JS 打进可执行文件。

```bash
dist\dsh.exe web --port 3080
```

## 目录

```
index.ts                    CLI 入口：引入 preload，然后交给 dsh
preload/                    运行期兼容层
  toString.ts               preload：原生函数 toString 归一
  undici.ts                 preload：补齐 Dispatcher.close/destroy
  worker.ts                 preload：把补丁注入派生的 Worker
  plugins.ts                preload：把 patches/ 注册成一个 Bun.plugin
  install.ts                编译产物专用：安装目录 + 裸包名解析
  generated/                构建生成物（builtin-plugins.ts）
  patches/                  补丁定义，一个文件一个补丁，纯导出无副作用
    addon-stub.ts           node-addon-require-builtin → 抛错虚拟模块
    embed.ts                原生 .node 改为静态 require，让 Bun 内嵌
    internal-modules.ts     dsh-app-boot 的 internalModules()
    module-loader.ts        cordis-plugin-loader 的 ModuleLoader.fromInternal()
    lazy-require.ts         裸包名 require 的可选依赖 → 内置模块表兜底
    strip-types.ts          node:module.stripTypeScriptTypes → Bun.Transpiler
    package-json.ts         getDshRuntimeVersion() 与 ../package.json 读取
    install-anchor.ts       INSTALL_ANCHOR 指向可执行文件同目录
    hmr.ts                  dsh-hmr 的 canonicalPath()
    typert.ts               typert 产物改走内置注册表
    rrule.ts                rrule 指回 CJS 入口
    ptc-launch.ts           PTC worker 用真 Node + 磁盘 bootstrap 路径
    ptc-worker-env.ts       PTC worker 环境白名单
    sandbox-runner.ts       沙箱子进程入口解析 + 真 Node
    index.ts                汇总表（顺序即优先级）
  utils/                    通用工具
    patch.ts                补丁类型、分组、应用
    source.ts               函数体定位与替换
    manifest.ts             清单读取与内联
scripts/
  build.ts                  打包入口（Bun.build --compile）
  assets.gen.ts             生成 dist/node_modules 资源目录
  builtins.gen.ts           生成内置插件注册表
  checks.ts                 补丁自检
  benchmark.ts              性能基线
tests/
  smoke.test.ts             关键逻辑冒烟测试
.github/workflows/
  ci.yml                    三平台矩阵：lint / typecheck / test / 构建 / 启动验证
  release.yml               tag 触发发布
```

## 为什么需要内置插件注册表

编译产物里 `import.meta.url` 指向虚拟根目录 `B:/~BUN`，从磁盘加载的模块也无法解析裸包名。
如果让 Cordis 从磁盘 import 插件，插件会拿到**另一份** `@deepseek-ai/cordis`、`dsh-session`，
服务注册全部失效。所以插件必须打进可执行文件，并在 `ModuleLoader.fromInternal()` 的 shim 里
先查注册表，保证与宿主共享同一模块实例。

## 开发

```bash
bun run test           # 冒烟测试
bun run lint           # ESLint（@antfu/eslint-config）
bun run typecheck      # bun check
bun run check:patches  # 补丁自检
bun run benchmark      # 性能基线（需要先 bun run build）
bun run release        # bumpp：升版本、打 tag、推送
```

### 性能基线

`bun run benchmark` 对 `dist/dsh` 量冷启动、服务启动、空闲内存、并发吞吐与分发体积。
它只测量、不判定：数值随机器差异很大，用途是同一台机器上改前改后对比，
以及确认打包没有引入数量级退化。

本机（Windows x64，Bun 1.4.5）实测，对照同机官方 `@deepseek-ai/dsh`（Node 25.5.0）：

| 指标 | dshb | 官方 |
| :--- | ---: | ---: |
| 冷启动 `--version` | 241 ms | **101 ms** |
| 启动到首个 HTTP 200 | **1040 ms** | 2050 ms |
| 空闲常驻内存 | **226 MB** | 295 MB |
| 并发吞吐（200 并发） | **1702 req/s** | 1434 req/s |
| 分发体积 | **374 MB**（单文件 + 资源） | 832 MB + Node 运行时 |

### 冷启动慢在哪

不是自解压。实测拆解：

| 场景 | 耗时 |
| --- | ---: |
| 只 `console.log(1)` 的编译产物 | 28 ms |
| `dsh.exe` 到第一行 JS 执行前 | 291 ms |
| 同样的 bundle 用 `bun bundle.js` 直接跑 | 248 ms |

关键证据是第三行：**同样的 18.8 MB JS，不编译成 exe、直接 `bun` 跑也是 248 ms**，
和编译产物几乎一样。所以开销在「解析 18.8 MB JavaScript」本身，不在打包形态。

进一步验证：把注册表里的 296 个 `import()` 全部指向一个极小模块，
启动时间从 286 ms 掉到 62 ms —— 说明成本来自被打进 exe 的插件代码体量，
不是 import 语句数量（296 个 import 指向小模块只要 30 ms）。

Bun 的 `--bytecode` 能缓解这类解析开销（30 MB JS 从 814 ms 降到 560 ms），
但它**不支持顶层 await**。我们把 preload 里的顶层 await 都改成了同步
`require` / 静态 import，仍然无法启用 —— 剩下的顶层 await 在
`@deepseek-ai/dsh/lib/bin.js` 上游包里（`if (entry === import.meta.url) await runCli();`），
不在我们能改的范围。

官方走普通 `node bin.js`，Node 直接 mmap 磁盘上的 `.js`，没有这一步。
服务侧的启动、内存、吞吐则都是 dshb 更好。

### 升级 dsh 之后

补丁靠「函数名 / 语句形状」匹配，不依赖整段源码文本。升级后先跑：

```bash
bun run check:patches
```

任何必需补丁命中数变成 0（`MISS`）或出现 `SHADOW`，就说明上游实现变了，需要更新对应补丁文件。

调试：`DSH_BUN_DEBUG=1` 打印裸包名解析轨迹。

## 已验证的功能

以下都在编译产物 `dist/dsh.exe` 上实测通过：

| 功能 | 验证方式 |
| --- | --- |
| CLI | `--version` / `--help` / `web` 启动 |
| Web UI | 76 个客户端模块、0 控制台错误 |
| 会话 + 模型调用 | 真实对话（DeepSeek 官方与第三方 provider 均可） |
| 命令工具 | `pwsh` 在 Windows ACL 沙箱内执行 |
| 终端 | node-pty + xterm，交互式执行命令 |
| PTC | `run_code` 真实执行 TypeScript 程序，返回 `v25.5.0` |
| Office | docx → PDF → PNG，中文渲染正常 |

CI 在 ubuntu / macOS / Windows 三平台上跑 lint、typecheck、单测、补丁自检、
构建，然后启动编译产物并断言：带 token 的 URL 回 303、带 cookie 取页面回 200、
页面里含 `__DSH_BOOT__`、启动日志里没有插件加载失败。

## 已知限制

- **冷启动比原生 Node 慢约 3 倍**（311 ms vs 101 ms）。这是 Bun 单文件自解压的固有成本，
  见上面「性能基线」。服务启动后两者差距消失，dshb 反而更快。
- ~~PTC 与沙箱 runner 需要系统里装 Node.js~~ —— **已不需要**。两者原本依赖 Node 独有的
  `module.registerHooks`，现在由 `preload/patches/ptc-bun-runtime.ts` 在构建期改写导入，
  直接在 Bun 上运行；子进程以 `BUN_BE_BUN=1` 复用 `dsh.exe` 自身，整个分发只依赖这一个可执行文件。
- HMR 在 Bun 下不可用：JSC 没有可替换的 ESM 模块缓存，插件降级为「只加载、不监听」。
- `@deepseek-ai/libreoffice-kit-wasm` 不随构建分发（走当前平台的原生引擎）。
- `@deepseek-ai/node-addon-system` 没有 win32 平台包，Windows 上该能力不可用。
- 命令类工具依赖 dsh 的 Windows ACL 沙箱；若当前用户无法修改工作区目录权限，
  会报 `SetNamedSecurityInfoW failed (Win32 5)`，需要修复目录 ACL 或改用 `danger-full-access`。
- **构建目录不能带 Low 完整性标签**。若工作区被标成 Low integrity（某些沙箱工具会这么做），
  构建出的 exe 会继承该标签，运行时任何文件写入都返回 `EPERM`。
  用 `icacls <dir> /setintegritylevel "(OI)(CI)Medium"` 修正后重新构建。
