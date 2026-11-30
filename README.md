# dshb

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![License][license-src]][license-href]
[![CI][ci-src]][ci-href]

⚓ 把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 跑在 [Bun](https://bun.sh)（JavaScriptCore）上，并打包成单个可执行文件的运行时

## Why?

上游 dsh 需要 Node.js + pnpm 和一份 800 MB 以上的 `node_modules`。dshb 把这些换成一个可执行文件加一份磁盘资源目录：

- 两者一起移动即可运行，`dist/` 整个目录放到哪里都行
- 目标机器不需要 Node、pnpm 或 Bun
- 服务侧的启动、内存、吞吐都比官方 Node 运行时更好，见 [Benchmark](#benchmark)

## Feature

🚀 **单文件分发** —— 宿主 CLI 与全部插件模块都打进一个可执行文件，磁盘只留必须按真实路径读取的资源

🧭 **参数原样透传** —— `dshb web --port 3085` 就是 `dsh web --port 3085`，profile 名在前、选项在后

🙅 **目标机器零依赖** —— 不需要 Node、pnpm 或 Bun，子进程以 `BUN_BE_BUN=1` 复用 `dsh.exe` 自身

👜 **跨平台预编译** —— `@dshb/<slug>` 平台包按 `os`/`cpu` 分发，`npx dshb` 直接可用

📦 **按运行期读取裁剪资源** —— 源码、测试、类型声明、sourcemap、纯文档都不进分发

🔌 **补丁式兼容层** —— 上游改动只影响命中的补丁文件，升级后一条命令自检

⚡ **服务侧更快** —— 启动到首个 HTTP 200、空闲内存、并发吞吐均优于官方 Node 运行时

🩺 **构建期自检** —— 补丁失配时构建直接失败，而不是产出一个「能启动但功能缺失」的 exe

## Usage

### `CLI`

不安装，直接跑：

```bash
bunx @dshb/dsh web --port 3085
npx @dshb/dsh --help
```

参数原样透传给 dsh：profile 名在前，选项在后。

```bash
bunx @dshb/dsh --help
bunx @dshb/dsh headless "run the tests"
bunx @dshb/dsh web --port 3085 --no-open
```

### `Install`

```bash
npm i -g @dshb/dsh     # 或 pnpm add -g @dshb/dsh / bun add -g @dshb/dsh
dshb web
```

### 分发包结构

二进制按平台拆成独立 npm 包，主包只提供启动器：

| 包 | 内容 | 说明 |
| --- | --- | --- |
| `@dshb/dsh` | `bin/dshb.mjs` | 主包。`optionalDependencies` 引用全部平台包 |
| `@dshb/linux-x64`<br>`@dshb/linux-arm64`<br>`@dshb/win32-x64`<br>`@dshb/win32-arm64`<br>`@dshb/darwin-x64`<br>`@dshb/darwin-arm64` | `dist/dsh[.exe]`<br>`dist/node_modules/**`<br>`dist/*.dll` | 平台包。用 `os`/`cpu` 限定，npm 只装匹配的那一个 |

平台包里 `dist/` 的布局与仓库内完全一致，所以二进制用 `process.execPath` 就能定位同目录的
`node_modules`。平台包不声明 `bin`——唯一的可执行入口是主包的启动器。

**不支持 musl**：上游没有 musl 版 libreoffice 引擎，office 能力会缺失。

**必须各平台原生构建，不能交叉编译**：libreoffice 引擎、sharp、node-pty、koffi 都是
平台原生模块，交叉编译拿不到对应产物。release CI 用 6 个 runner 各自构建再发布。

`dshb` 与 `dsh` 两个命令都指向同一个启动器 `bin/dshb.mjs`：它按 `process.platform` 与
`process.arch` 拼出 `@dshb/<slug>`，从已安装的平台包中找到二进制再 exec，
并转发 `SIGINT`/`SIGTERM`/`SIGHUP`，让 Ctrl-C 等交互与直接运行二进制一致。

本地仓库里跑源码：

```bash
bun install
bun index.ts web --port 3085
```

### `Build`

```bash
bun run build
```

产物是 `dist/` 下的三类文件：

| 路径 | 内容 | 体积 |
| --- | --- | ---: |
| `dist/dsh.exe`（POSIX 上是 `dist/dsh`） | 宿主程序：CLI 与全部插件模块都打进可执行文件 | 164 MB |
| `dist/node_modules/**` | 只能按真实路径读取的包：LibreOffice 引擎、HTTP 前端资源包、子进程闭包 | 196 MB |
| `dist/*.dll` | 原生扩展的伴生动态库（sharp 的 libvips、node-pty 的 conpty） | 19 MB |

合计 379 MB。可执行文件里 110 MB 是 Bun 运行时本身（一个只 `console.log(1)` 的编译产物也是 110 MB），
剩下 54 MB 才是打进 exe 的宿主 JS。

> [!WARNING]
> **默认构建产物目前起不来。** `scripts/assets.gen.ts` 只把「必须按真实路径读取」的包写进
> `dist/node_modules`，其余资源（包清单、`cordis.patch.yml`、`lib/client*.js`、locale、preset、
> 图标、`SKILL.md`、`templates`）只落到 `.temp/embed-stage/node_modules`；
> 而 `scripts/build.ts` 的 `DSH_BUN_EMBED_ASSETS` 仍默认关闭，两者组合产出的 `dist/dsh.exe`
> 启动即报 `cannot resolve profile bundle "@deepseek-ai/dsh-base"`。
> 需要可用产物时加 `DSH_BUN_EMBED_ASSETS=1` 重新构建，见[关于资产嵌入](#关于资产嵌入)。

可执行文件用 `process.execPath` 定位同目录的 `node_modules`，所以整个 `dist` 可以整体移动：

```bash
dist\dsh.exe web --port 3080
```

## Options

dshb 自己不解析参数，全部透传给 dsh。构建与调试相关的开关走环境变量：

| 变量 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `DSH_BUN_DEBUG` | `'1'` | 未设置 | 打印裸包名解析轨迹、子进程解析结果与 runner stderr |
| `DSH_BUN_INSTALL_ROOT` | `string` | 自动探测 | 覆盖安装根目录；默认取 exe 同目录的 `node_modules`，那里没有真包才退回嵌入根 |
| `DSH_BUN_EMBED_ASSETS` | `'1'` | 未设置 | 构建时把「不需要真实路径」的资源嵌进 exe。默认关闭，而资源已不再写进 `dist/node_modules`，所以默认构建产物不可用，见[关于资产嵌入](#关于资产嵌入) |
| `BUN_BE_BUN` | `'1'` | 未设置 | 由各 spawn 点显式传给子进程，让 `dsh.exe` 以 bun 运行时身份执行脚本 |

## Benchmark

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

## 实现要点

### 内置插件注册表按平台生成

编译产物里 `import.meta.url` 指向虚拟根目录 `B:/~BUN`，从磁盘加载的模块也无法解析裸包名。
如果让 Cordis 从磁盘 import 插件，插件会拿到**另一份** `@deepseek-ai/cordis`、`dsh-session`，
服务注册全部失效。所以插件必须打进可执行文件，并在 `ModuleLoader.fromInternal()` 的 shim 里
先查注册表，保证与宿主共享同一模块实例。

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

### 资源目录按「运行期是否真的读」裁剪

`dist/node_modules` 里 189 MB 是 LibreOffice 引擎（`bin/dsoffice.exe` 一个文件就 177 MB），
其余 6 MB 是 HTTP 前端资源包与子进程闭包。构建时按规则裁剪：源码、测试、TypeScript 声明、
sourcemap、C++ 源文件都不进分发；只剩 `package.json` 的包整包剔除。
每次生成前会先清空目标目录，避免上一轮的残留文件继续分发。

**磁盘只放子进程真正 import 到的包**。三个子进程脚本（PTC worker、沙箱 runner、
subprocess runner）会以 `[dsh.exe, lib/xxx.js]` 的形式在磁盘上真实运行，它们 import 的
每个包都必须存在。构建时从这三个入口按**源码里真实出现的 import**（含 `import()` 与
`createLazyRequire()`）做闭包，而不是按 `package.json` 的 `dependencies`——后者会把大量
只给宿主用、子进程根本 import 不到的包也算进来（实测声明闭包 45 个包，真实闭包只有 15 个）。
结果是磁盘 21 个包 / 1076 个文件，而不是之前的 48 个包 / 1436 个文件。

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
读出来（实测 100 次读 0.1 ms）。构建用 `DSH_BUN_EMBED_ASSETS=1` 开启：`stageEmbeddable()`
把「不需要真实路径」的资源复制到 `.temp/embed-stage/node_modules`（实测 3877 个文件 / 35 MB），
再由 `compile.assets` 整体嵌入。之所以先暂存再嵌入，是因为 `compile.assets` 只有包含列表、
没有排除项，只能靠暂存目录筛出要嵌的部分；暂存的相对路径与 `dist/node_modules` 一致，
嵌入后落在 `<虚拟根>/node_modules`。

有三类资源嵌入后必然失效，所以它们永远留在磁盘（`DISK_ONLY`）：

- 前端静态资源和 `lib/client*.js` 由 web 服务器用 `createReadStream` 流式发送，
  而 `createReadStream` **读不到** `B:\~BUN` 里的嵌入资产（`readFileSync` 和 `Bun.file` 可以）。
- 子进程脚本（PTC worker、沙箱 runner、subprocess runner）需要真实文件路径给运行时加载。
- LibreOffice 引擎是 177 MB 的独立 exe，本来就不能嵌进宿主进程。

嵌入后包目录位于 Bun 的虚拟文件系统里，`readFileSync` / `statSync` / `createRequire().resolve()`
都正常，唯独 `realpath` 会去 lstat 盘符根（`B:\`）然后 ENOENT ——
`preload/realpath.ts` 把虚拟路径原样返回（它本来就是规范形式，没有符号链接可解），
真实磁盘路径仍交给原生实现；`realpathSync` 与 `realpathSync.native` 两个入口都要补。

**当前状态：`DSH_BUN_EMBED_ASSETS` 默认关闭，而可嵌入资源已经不再写进 `dist/node_modules`。**
两者组合产出的 exe 启动即失败：

```
dsh: skipping profile bundle "@deepseek-ai/dsh-base": Error: dsh: cannot resolve profile bundle
"@deepseek-ai/dsh-base" from the dsh installation or <DSH_HOME>/profiles/web
```

在默认值定下来之前，构建可用产物需要显式开启嵌入：

```bash
DSH_BUN_EMBED_ASSETS=1 bun run build
```

这条路径的完整验证尚未完成（尤其 `lib/client*.js` 的流式读取与嵌入资产的关系），
默认值一旦修正，本节应同步更新。

### 子进程不再需要系统 Node

PTC worker 与沙箱 runner 原本依赖 Node 独有的 `module.registerHooks`。
`preload/patches/ptc-bun-runtime.ts` 在构建期改写导入：

- `registerHooks` / `syncBuiltinESMExports` 只在宿主传 `importHandler` 时才会被调用，
  而真实路径上宿主并不传，所以给惰性占位即可；
- `stripTypeScriptTypes` 换成 Bun 的原生等价物 `Bun.Transpiler`。

Bun 的 ESM 命名空间对象不可扩展，静态导入在链接阶段就会因缺符号失败，所以只能改写导入语句。
`preload/patches/subprocess-runner.ts` 另外处理三处差异：

- `spawnRunnerInvocation()` 用 `import.meta.resolve` 定位 runner，编译产物里只认打进 exe 的模块，
  磁盘包一律抛 `Cannot find package`（表现为 `cannot start pwsh: The URL must be of scheme file`）。
  改成「先 `import.meta.resolve`，失败再走磁盘解析器」，并保证返回 `file:` URL。
- Bun 会吞掉命令行里的 `--`，Node 不会。`runner.js` 原本强制第一个参数是 `--`，
  在 Bun 下启动即 exit 127；现在有 `--` 就按原样切，没有就整段当目标命令。
- `childEnv()` 会剥掉 `DSH_*` 与敏感键，需要显式补回 `BUN_BE_BUN=1`，
  否则子进程会走 dsh CLI 的 profile 解析而失败。

**`BUN_BE_BUN` 不能设在当前进程上**：Bun 在该变量下会改变自身的文件写入语义，
导致 dsh 写 profile 目录时 EPERM。所以 `preload/install.ts` 只记下 `process.execPath`，
由各 spawn 点显式传 env。

### 平台包分发

二进制必须在**目标平台原生构建**：libreoffice 引擎、sharp、node-pty、koffi 都是平台原生模块，
交叉编译拿不到对应产物。`scripts/platforms.ts` 声明六个目标（linux/win32/darwin × x64/arm64），
`scripts/platforms.gen.ts` 按根 `package.json` 的版本生成 `packages/<slug>/package.json`，
`scripts/package.platform.ts` 把 `dist/` 原样复制成平台包内容——布局与仓库内 `dist/` 完全一致，
所以二进制用 `process.execPath` 就能找到资源。

发布顺序不能反：先发六个平台包，主包的 `optionalDependencies` 才解析得到，最后才发主包。
不支持 musl——上游没有 musl 版 libreoffice 引擎，office 能力会缺失。

### 补丁表与顺序

补丁定义在 `preload/patches/`，一个文件一个补丁、纯导出无副作用，由 `patches/index.ts` 汇总。
**顺序即优先级**：Bun 只用第一个命中的 `onLoad` 钩子，所以 filter 越宽的补丁必须越靠后
（`inlineManifest` 覆盖所有包的 `lib`，固定放最后）；`ptc-bun-runtime` 必须排在 `ptc-launch`
之前，两者 filter 都匹配 `dsh-ptc-runtime-node/lib/index.js`。

同一张表被三处复用，保证源码模式、编译产物与磁盘副本行为一致：
运行期 `preload/plugins.ts` 注册成 `Bun.plugin`，构建期 `preload/build.ts` 传给 `Bun.build`，
`scripts/assets.gen.ts` 对写进磁盘的 JS 再跑一遍（磁盘文件不经过 Bun 的构建插件）。

### 目录

```
index.ts                    CLI 入口：交给 dsh（源码模式由 bunfig.toml 提供 preload）
entry.ts                    编译产物入口：先引入 preload，再跑 index.ts
bunfig.toml                 源码模式的 preload 声明（bun build 不读它）
bin/dshb.mjs                npm 启动器：按平台找到 @dshb/<slug> 里的二进制并 exec
preload/                    运行期兼容层
  index.ts                  运行期补丁唯一入口（引入顺序有意义）
  toString.ts               preload：原生函数 toString 归一
  undici.ts                 preload：补齐 Dispatcher.close/destroy
  worker.ts                 preload：把补丁注入派生的 Worker
  plugins.ts                preload：把 patches/ 注册成一个 Bun.plugin
  realpath.ts               preload：让 realpath 认识 B:/~BUN 虚拟路径
  install.ts                编译产物专用：安装目录 + 裸包名解析 + 惰性模块表
  build.ts                  构建期插件：同一张补丁表写进产物
  generated/                构建生成物（builtin-plugins.ts）
  patches/                  补丁定义，一个文件一个补丁，纯导出无副作用
    addon-stub.ts           node-addon-require-builtin → 抛错虚拟模块
    embed.ts                原生 .node 改为静态 require，让 Bun 内嵌
    internal-modules.ts     dsh-app-boot 的 internalModules()
    module-loader.ts        cordis-plugin-loader 的 ModuleLoader.fromInternal()
    lazy-require.ts         裸包名 require 的可选依赖 → 内置模块表兜底
    strip-types.ts          node:module.stripTypeScriptTypes → Bun.Transpiler
    package-json.ts         getDshRuntimeVersion() 与 ../package.json 读取
    package-relative-url.ts 包内相对资源路径的三段查找
    install-anchor.ts       INSTALL_ANCHOR 指向可执行文件同目录
    hmr.ts                  dsh-hmr 的 canonicalPath()
    typert.ts               typert 产物改走内置注册表
    rrule.ts                rrule 指回 CJS 入口
    ptc-bun-runtime.ts      PTC worker 的 node:module 符号换成 Bun 实现
    ptc-launch.ts           PTC worker 用磁盘 bootstrap 路径启动
    sandbox-runner.ts       沙箱子进程入口解析
    subprocess-runner.ts    dsh-subprocess-local 的入口解析与 Bun 吞 "--"
    index.ts                汇总表（顺序即优先级）
  utils/                    通用工具
    patch.ts                补丁类型、分组、应用
    source.ts               函数体定位与替换
    manifest.ts             清单读取、内联与 exports 通配符兜底
scripts/
  build.ts                  打包入口（Bun.build --compile）
  assets.gen.ts             生成 dist/node_modules 资源目录与嵌入暂存
  builtins.gen.ts           生成内置插件注册表
  platforms.ts              平台清单（os / cpu / 引擎包）
  platforms.gen.ts          生成 packages/* 平台包清单
  package.platform.ts       产出当前平台的分发目录
  checks.ts                 补丁自检
  benchmark.ts              性能基线
tests/
  smoke.test.ts             关键逻辑冒烟测试
.github/workflows/
  ci.yml                    三平台矩阵：lint / typecheck / test / 构建 / 启动验证
  release.yml               六平台原生构建 → 发布平台包 → 发布主包
```

## 已验证的功能

以下都在编译产物 `dist/dsh.exe` 上实测通过（资源写在磁盘上的那种构建形态）：

| 功能 | 验证方式 |
| --- | --- |
| CLI | `--version` / `--help` / `web` 启动 |
| Web UI | 76 个客户端模块、0 控制台错误 |
| 会话 + 模型调用 | 真实对话（DeepSeek 官方与第三方 provider 均可） |
| 命令工具 | `pwsh` 在 Windows ACL 沙箱内执行 |
| 终端 | node-pty + xterm，交互式执行命令 |
| PTC | `run_code` 真实执行 TypeScript 程序，返回 `v25.5.0` |
| Office | docx → PDF → PNG，中文渲染正常 |

CI 在 ubuntu / macOS / Windows 三平台上先按本机实际情况重新生成内置插件注册表，
再跑 lint、typecheck、单测、补丁自检、构建，然后启动编译产物并断言：带 token 的 URL 回 303、
带 cookie 取页面回 200、页面里含 `__DSH_BOOT__`、启动日志里没有插件加载失败。
CI 另外装 Node 22 并断言 `module.registerHooks` 存在。

## 已知限制

- **默认构建产物不可用**：资源已不再写进 `dist/node_modules`，但 `DSH_BUN_EMBED_ASSETS` 仍默认关闭，
  于是 `bun run build` 产出的 exe 启动即报 `cannot resolve profile bundle "@deepseek-ai/dsh-base"`。
  临时绕法是用 `DSH_BUN_EMBED_ASSETS=1` 构建，见[关于资产嵌入](#关于资产嵌入)。
- **冷启动比原生 Node 慢**（同一台机器上 241 ms vs 101 ms）。这是 Bun 单文件自解压的固有成本，
  见 [冷启动慢在哪](#冷启动慢在哪)。服务启动后两者差距消失，dshb 反而更快。
- HMR 在 Bun 下不可用：JSC 没有可替换的 ESM 模块缓存，插件降级为「只加载、不监听」。
- `@deepseek-ai/libreoffice-kit-wasm` 不随构建分发（走当前平台的原生引擎）。
- `@deepseek-ai/node-addon-system` 没有 win32 平台包，Windows 上该能力不可用。
- 不支持 musl：上游没有 musl 版 libreoffice 引擎。
- 命令类工具依赖 dsh 的 Windows ACL 沙箱；若当前用户无法修改工作区目录权限，
  会报 `SetNamedSecurityInfoW failed (Win32 5)`，需要修复目录 ACL 或改用 `danger-full-access`。
- **构建目录不能带 Low 完整性标签**。若工作区被标成 Low integrity（某些沙箱工具会这么做），
  构建出的 exe 会继承该标签，运行时任何文件写入都返回 `EPERM`。
  用 `icacls <dir> /setintegritylevel "(OI)(CI)Medium"` 修正后重新构建。

## Development

- Clone this repository
- Install dependencies using `bun install`
- Run `bun run build`
- Run `bun run test`

```bash
bun run test           # 冒烟测试
bun run lint           # ESLint（@antfu/eslint-config）
bun run typecheck      # bun check
bun run check:patches  # 补丁自检
bun run benchmark      # 性能基线（需要先 bun run build）
bun run package:platform  # 产出当前平台的分发目录（packages/<slug>/dist）
bun run release        # bumpp：升版本、打 tag、推送
```

### 升级 dsh 之后

补丁靠「函数名 / 语句形状」匹配，不依赖整段源码文本。升级后先跑：

```bash
bun run check:patches
```

任何必需补丁命中数变成 0（`MISS`）或出现 `SHADOW`，就说明上游实现变了，需要更新对应补丁文件。
`bun run build` 会先跑一遍自检，自检不过就中止构建，避免产出「能启动但功能缺失」的可执行文件。

调试：`DSH_BUN_DEBUG=1` 打印裸包名解析轨迹。

## Credits

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) —— 被移植的上游运行时，dshb 的每个补丁都对应它的一处实现
- [Bun](https://bun.sh) —— JavaScriptCore 运行时与 `bun build --compile`
- README 的结构参考了 [esno](https://github.com/antfu/esno)、[oxrun](https://github.com/tmg0/oxrun) 与 [swrun](https://github.com/hairyf/swrun)

## License

MIT License © 2026-PRESENT [Hairyf](https://github.com/hairyf)

[npm-version-src]: https://img.shields.io/npm/v/dshb?style=flat&colorA=080f12&colorB=1fa669
[npm-version-href]: https://npmjs.com/package/dshb
[npm-downloads-src]: https://img.shields.io/npm/dm/dshb?style=flat&colorA=080f12&colorB=1fa669
[npm-downloads-href]: https://npmjs.com/package/dshb
[license-src]: https://img.shields.io/npm/l/dshb?style=flat&colorA=080f12&colorB=1fa669
[license-href]: https://npmjs.com/package/dshb
[ci-src]: https://github.com/hairyf/dsh-bun/actions/workflows/ci.yml/badge.svg
[ci-href]: https://github.com/hairyf/dsh-bun/actions/workflows/ci.yml
