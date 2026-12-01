# dshb

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![License][license-src]][license-href]
[![CI][ci-src]][ci-href]

⚓ 将 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 运行在 [Bun](https://bun.sh)（JavaScriptCore）上，并打包为单可执行文件的运行时。

## Why?

上游 `dsh` 依赖 Node.js + pnpm 及 800 MB+ 的 `node_modules`。`dshb` 将其精简为一个可执行文件与一份磁盘资源目录：

- **零环境依赖**：目标机器无需安装 Node、pnpm 或 Bun
- **服务性能更优**：启动速度、内存占用与并发吞吐均优于官方 Node 运行时（详见 [Benchmark](#benchmark)）

## Features

- 🚀 **单文件分发**：宿主 CLI 与全部插件打入单一可执行文件，磁盘仅保留必须按真实路径读取的资源
- 🧭 **参数原样透传**：`dshb web --port 3085` 等价于 `dsh web --port 3085`（profile 在前，选项在后）
- 🙅 **零依赖子进程**：通过 `BUN_BE_BUN=1` 复用 `dsh.exe` 自身执行子进程脚本（PTC or runner），无需系统 Node
- 👜 **跨平台预编译**：按 `os`/`cpu` 分发 `@dshb/<slug>` 平台包，支持 `npx @dshb/dsh` 开箱即用
- 📦 **按需资源裁剪**：剔除源码、测试、类型声明、sourcemap 及纯文档
- 🔌 **补丁式兼容层**：上游升级仅影响命中的补丁，支持一键自检
- ⚡ **高性能服务**：首字响应（HTTP 200）、空闲内存与并发吞吐全面领先官方运行时
- 🩺 **构建期强校验**：补丁失配直接中断构建，杜绝残缺产物，保证程序健壮性

## Packages

| 包名 | 说明 |
| --- | --- |
| `@dshb/dsh` | 主包（仅需安装此包），包含启动器 `bin/dshb.mjs` |
| `@dshb/win32-x64` / `@dshb/win32-arm64` | Windows 64 位（x64 / ARM64）可执行文件 |
| `@dshb/linux-x64` / `@dshb/linux-arm64` | Linux 64 位（x64 / ARM64）可执行文件 |
| `@dshb/darwin-x64` / `@dshb/darwin-arm64` | macOS 64 位（x64 / ARM64）可执行文件 |

## Usage

### 1. 直接运行（免安装）

```bash
npx @dshb/dsh --help
npx @dshb/dsh headless "run the tests"
npx @dshb/dsh web --port 3085 --no-open
```

### 2. 全局安装

```bash
npm i -g @dshb/dsh     # 或 pnpm add -g @dshb/dsh / bun add -g @dshb/dsh
dshb web
# or
dsh web
```

> `dshb` 与 `dsh` 命令均指向启动器 `bin/dshb.mjs`：它根据 `process.platform` 与 `process.arch` 匹配 `@dshb/<slug>` 平台包中的二进制执行。

### 3. 本地开发运行

```bash
bun install
bun index.ts web --port 3085
```

### 4. 构建产物

`bun run build` 依次执行五个步骤：

1. **平台清单** — 生成 `packages/<slug>/package.json` 与主包 `optionalDependencies`
2. **内置插件注册表** — 扫描全部插件写入 `preload/generated/builtin-plugins.ts`
3. **磁盘资源** — 裁剪并复制到仓库根 `dist/node_modules`
4. **编译可执行文件** — 打包 JS 并嵌入可嵌入资源，写入 `dist/dsh[.exe]`
5. **移入平台包** — 整个 `dist/` 移动到 `packages/<slug>/dist/`，仓库根不留产物

```bash
bun run build
```

最终产出位于 `packages/<slug>/dist/`（合计 377 MB）：

| 路径 | 内容 | 体积 |
| --- | --- | --- |
| `dist/dsh.exe`（POSIX 为 `dist/dsh`） | 宿主程序（Bun 运行时 + 打包 JS + 嵌入资源） | 130 MB |
| `dist/vendor/**` | 必须按真实路径读取的包（LibreOffice 引擎、bundle 及其插件、子进程闭包、原生模块） | 228 MB |
| `dist/*.dll` | 原生扩展伴生动态库（sharp 的 libvips、node-pty 的 conpty） | 19 MB |

> 资源目录叫 `vendor` 而不是 `node_modules`：npm/bun 打包时无条件排除任何名为
> `node_modules` 的目录，即使 `files` 字段显式写了也打不进去。

可执行文件基于 `process.execPath` 定位同级 `vendor/`，支持整个 `dist/` 目录任意迁移：

```bash
dist\dsh.exe web --port 3080
```

## Environment Variables

`dshb` 不解析 CLI 参数，所有构建与调试配置均通过环境变量控制：

| 变量 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `DSH_BUN_DEBUG` | `'1'` | 未设置 | 打印裸包名解析轨迹、子进程解析结果与 runner stderr |
| `DSH_BUN_INSTALL_ROOT` | `string` | 自动探测 | 覆盖安装根目录（默认取 exe 同级 `vendor/`，缺失时回退至嵌入根） |
| `BUN_BE_BUN` | `'1'` | 未设置 | 由各 spawn 点显式注入子进程环境，使 `dsh.exe` 以 Bun 运行时身份执行脚本 |

## Benchmark

运行 `bun run benchmark` 可测量当前机器的冷启动、服务启动、空闲内存、并发吞吐与分发体积（用于同机改前改后对比）。

测试环境：Windows x64，对比 `dshb`（Bun 1.4.6）与官方 `@deepseek-ai/dsh`（Node 25.5.0）：

| 指标 | dshb | 官方 Node |
| --- | --- | --- |
| 冷启动 `--version` | 256 ms | **101 ms** |
| 启动到首个 HTTP 200 | **1040 ms** | 2050 ms |
| 空闲常驻内存 | **226 MB** | 295 MB |
| 并发吞吐（200 并发） | **1702 req/s** | 1434 req/s |
| 分发体积 | **377 MB**（单文件 + 资源） | 832 MB + Node 运行时 |

### 冷启动耗时拆解

冷启动慢并非源于单文件自解压，而是 **JSC 解析约 17 MB 打包 JS 的固有开销**（实测 bundle 17.04 MB，另含 1.4 MB 内嵌原生模块）（官方 Node 可直接 `mmap` 磁盘文件）：

| 测试场景 | 耗时 |
| --- | --- |
| 仅 `console.log(1)` 的单文件编译产物 | 28 ms |
| `dsh.exe` 到首行 JS 执行前 | 291 ms |
| 未打包的同体量 `bun bundle.js` 直接运行 | 248 ms |
| 将注册表内 296 个 `import()` 指向空模块 | 62 ms（原 286 ms） |

> 注：Bun 的 `--bytecode` 虽能缓解解析开销，但不支持顶层 `await`；由于上游 `@deepseek-ai/dsh/lib/bin.js` 存在顶层 `await`，故未采用。

### 构建选项评估：为什么这些都用不了

Bun 提供了几个能显著改变启动速度或体积的编译选项。以下每一项都实测过，结论是**当前都用不了**，原因记录在此避免重复测量。

#### AOT（`--aot` / `bun compile`）

冷启动能压到 **24 ms**（快 10 倍），但**与本项目不兼容**：

dsh 的子进程（PTC worker、沙箱 runner、子进程 runner）靠 `BUN_BE_BUN=1` 让 exe 以 Bun 运行时身份执行磁盘上的脚本。AOT 产物不含 Bun 命令行，设置该变量直接报
`BUN_BE_BUN is set, but this executable doesn't include the Bun command line` 并退出 70——
`pwsh` / `glob` / `grep` / `run_code` 全部不可用。

上游修复（[oven-sh/bun#48041](https://github.com/oven-sh/bun/pull/48041)）仍是 draft，且需要 `trim: { allow: ["run"] }`。

#### 字节码缓存（`--bytecode`）

官方文档称大应用启动快 2-4 倍。实测 Bun 1.4.5 与 1.4.6 canary 都直接构建失败：

```text
error: "await" can only be used inside an "async" function
  at index.ts:5:7
```

字节码编译器不支持**顶层 await**，而入口链路上到处是 TLA——`index.ts` 的 `await runCli()`、上游 `dsh/lib/bin.js` 的 `if (entry === import.meta.url) await runCli()`。改不动上游，只能放弃。

#### 裁剪（`--trim`）

| 配置 | 体积 | `BUN_BE_BUN` |
| --- | --- | --- |
| 不裁剪 | 128.5 MB | ✅ |
| `trim: true` | 106.2 MB | ❌ exit 70 |
| `trim: { allow: ["run"] }` | 151.4 MB | ❌ exit 70 |
| `trim: { allow: ["run", "bundler"] }` | 152.0 MB | ❌ exit 70 |

裁剪会把 Bun 命令行整个移除，`BUN_BE_BUN` 因此失效。显式保留 `run` 还不够（仍要求运行时加载 `package.json`/`tsconfig.json`），而保留所需功能后体积反而**比不裁剪更大**。

#### JIT 策略（`compile.jitPolicy`）

放大 tier-up 阈值让启动代码留在解释器里：

| 配置 | 中位 | p90 |
| --- | --- | --- |
| 默认 | 247 ms | 307 ms |
| `jitPolicy: 8` | 233 ms | 244 ms |
| `jitPolicy: 16` | 230 ms | 263 ms |
| `jitPolicy: 32` | 249 ms | 299 ms |

单看 `--version` 确实快了几毫秒，但收益落在噪声里且 p90 不稳定。更关键的是：长跑服务必须在交互开始后调 `Bun.unsafe.setJITPolicy(1)` 恢复正常策略，一旦这么做收益就完全消失（回到 247 ms）。为一个测不准的收益引入「何时恢复 JIT」的时序耦合不值得。

## 实现要点

<details>
<summary>实现要点</summary>

### 0. Directory Structure

```text
index.ts                    CLI 入口（源码模式由 bunfig.toml 加载 preload）
entry.ts                    编译产物入口（先加载 preload 再执行 index.ts）
bunfig.toml                 源码模式 preload 配置
bin/dshb.mjs                npm 全局启动器（匹配平台包二进制并 exec）
preload/                    运行期兼容层
  index.ts                  运行期补丁统一入口
  toString.ts               原生函数 toString 归一
  undici.ts                 补齐 Dispatcher.close/destroy
  worker.ts                 向派生 Worker 注入补丁
  plugins.ts                注册 patches/ 为 Bun.plugin
  realpath.ts               适配 B:/~BUN 虚拟路径的 realpath
  install.ts                编译产物专用：安装根目录、裸包解析与惰性模块表
  build.ts                  构建期插件集成
  generated/                自动生成物（builtin-plugins.ts）
  patches/                  单文件纯导出补丁模块（index.ts 定义优先级顺序）
  utils/                    补丁工具集（源码替换、清单内联、通配符兜底）
scripts/
  build.ts                  构建编排（5 步：清单 → 注册表 → 资源 → 编译 → 移入平台包）
  assets.gen.ts             生成 dist/node_modules 与嵌入暂存目录
  builtins.gen.ts           生成内置插件注册表
  platforms.ts              平台目标定义（6 个 os/cpu 组合）
  platforms.gen.ts          生成 packages/* 清单与主包 optionalDependencies
  package.platform.ts       把 dist/ 移入 packages/<slug>/dist（node_modules → vendor）
  checks.ts                 补丁完整性 + 锚点包自检（失配即中断构建）
  benchmark.ts              性能基线测试
packages/
  <slug>/package.json       平台包清单（os/cpu 限定，只含 dist/）
  <slug>/dist/              构建产物（.gitignore 忽略，由 CI 生成）
tests/
  smoke.test.ts             单元测试（补丁匹配、资源裁剪、注册表）
  e2e.test.ts               端到端（真实入口启动 Web，断言 token 交换与页面渲染）
bumpp.config.ts             版本发布配置
.github/
  workflows/ci.yml          CI（三平台：静态检查 → 构建 → bun test）
  workflows/release.yml     Release（六平台原生构建 + 发布）
  scripts/verify.oidc.ts    发布前校验 npm 版本与 OIDC 端点
  scripts/publish.platforms.ts  整理 artifact、打包并发布六个平台包
  scripts/publish.root.ts   发布主包
```

### 1. 模块解析与内置插件（避免双份实例）

* **内置注册表**（`scripts/builtins.gen.ts`）：编译产物中 `import.meta.url` 指向虚拟根目录 `B:/~BUN`，磁盘加载会导致加载双份 `@deepseek-ai/cordis` 与 `dsh-session` 从而破坏服务注册。所有插件均打入 exe，由 `ModuleLoader.fromInternal()` 优先查表。因含平台专属包（如 `dsh-cua-windows`），CI 会在各平台先执行 `bun run build:registry` 再 `typecheck`。
* **补丁表与优先级**（`preload/patches/index.ts`）：单文件纯导出补丁模块，**声明顺序即优先级**（宽 filter 置底，如 `inlineManifest` 固定最后；`ptc-bun-runtime` 必须在 `ptc-launch` 前）。同一张表复用于源码（`Bun.plugin`）、构建（`Bun.build`）与磁盘文件预处理（`assets.gen.ts`）。

### 2. 编译配置与路径兼容

* **保留形参名的压缩**：构建配置 `minify: { whitespace: true, syntax: true }`，**禁用 `identifiers`**（`dsh-api-gateway` 依赖 `Function.prototype.toString` 提取 RPC 形参名）。
* **包内相对路径**（`preload/patches/package-relative-url.ts`）：将基于 `import.meta.url` 的资源寻址重写为三段回退：`原路径` → `嵌入根/node_modules/<pkg>/` → `磁盘安装目录`（`__DSH_INSTALL_ROOT__` 已含 `node_modules` 层级）。
* **`exports` 通配符兜底**（`preload/utils/manifest.ts`）：Bun 1.4.5 的 `createRequire().resolve()` 不支持 `"./assets/*"` 通配符映射，通过 `shimExportsWildcard()` 手工解析兜底。**必须与 `inlinePackageManifest()` 同处一个补丁**（Bun 仅执行首个命中的 `onLoad`）。

### 3. 资源裁剪与资产嵌入

* **运行期按需裁剪**（`scripts/assets.gen.ts`）：构建前清空目标目录；按 3 个子进程入口源码的实际 `import` / `createLazyRequire()` 计算闭包；仅保留运行期读取的 Markdown（`SKILL.md`、`descriptions/*.md`、`references/*.md`）；`skills/`、`assets/`、`resources/`、`templates/` 因存在动态路径拼装，**整目录保留**。`prebuilds/<platform>` 只保留当前平台（早先正则要求前导 `prebuilds/` 却拿单个路径段去匹配，六个平台全被打进包，已修）。

* **嵌入与否的判定规则**：编译产物把资源放在虚拟根（`B:/~BUN/root/node_modules`），`node:fs` 能读，但**解析类 API 会落到真实 `node_modules`**。实测（exe 内执行）：

| 用法 | 嵌入后 | 结论 |
| --- | --- | --- |
| `createRequire(import.meta.url)('pkg')` | 正常 | 可嵌入（bundler 已打包） |
| `createRequire(...).resolve('pkg')` | `Cannot find module` | 必须落磁盘 |
| `createRequire(...).resolve.paths('pkg')` | 空数组 | 必须落磁盘 |
| `import.meta.resolve('pkg/sub')` | 指向真实 `node_modules` | 目标必须落磁盘 |
| `readFileSync(join(import.meta.dir, ...))` | 正常（虚拟根可读） | 可嵌入 |
| `new URL('../x', import.meta.url)` | 指向虚拟根上一级 | 需 `packageRelativeUrl` 垫片 |
| 子进程按磁盘路径启动脚本 | 虚拟根不可执行 | 必须落磁盘 |

* **嵌入与磁盘分离**：`stageEmbeddable()` 把可嵌入资源（193 文件 / 1.4 MB）暂存至 `.temp/embed-stage/node_modules`，再由 `compile.assets` 打进 exe（`preload/realpath.ts` 拦截 `realpathSync`，避免访问虚拟盘符 `B:\` 报 `ENOENT`）。嵌入**默认开启**：早先它由 `DSH_BUN_EMBED_ASSETS=1` 控制，而全仓库无人设置该变量，于是暂存区每次白建、可嵌入文件一个都没进 exe。需要对比时设 `DSH_BUN_NO_EMBED=1`。

* **裸包不重复**：`node-pty`、`koffi`、`yaml`、`undici` 这类非作用域包一律落盘（子进程按真实路径解析 import），因此不能再嵌一份。早先 `diskOnlyPackages()` 无条件给名字补 `@deepseek-ai/` 前缀，裸包永远匹配不上，同一批文件在 exe 与 `vendor/` 各存一份，实测重复 3.7 MB（暂存区 5.1 MB → 1.4 MB）。

`vendor/` 实测分布（Windows x64）：

| 类别 | 体积 | 为什么留在磁盘 |
| --- | --- | --- |
| LibreOffice 引擎 | 188.9 MB | 外部二进制，由子进程执行 |
| 锚点包「壳」（286 个） | 约 35 MB | profile 按包名用 `resolve.paths()` 定位，虚拟根下返回空；但只需真实**目录**存在 |
| 闭包 / 原生 / 整包复制 | 约 4 MB | 子进程按真实路径 import；原生模块要 dlopen |

锚点包只保留壳：`package.json`、`cordis.patch.yml`、`locale/`、`assets/`，以及**浏览器要下载的 `lib/client*.js`**（HTTP 路由用 `createReadStream` 读真实文件）。它们的 `lib/index.js` 已经 bundle 进 exe，不再在磁盘留一份 —— 这一项让分发从 416 MB 降到 377 MB、文件数从 5522 降到 4538。

以下四类永久留在磁盘（`DISK_ONLY`）：
1. **HTTP 静态资源与 `lib/client*.js`**：`createReadStream` 读不到 `B:\~BUN` 虚拟路径；
2. **子进程脚本**：需真实文件路径供运行时加载；
3. **LibreOffice 引擎**：177 MB 独立二进制，无法嵌入；
4. **原生模块包**（`node-pty`）：`conpty.node` / `pty.node` 是真实 DLL，无法嵌入。

* **相对 URL 垫片**（`preload/patches/package-relative-url.ts`）：`new URL('../skills/x.md', import.meta.url)` 这类读法在 exe 里会落到虚拟根上一级，因此统一改写成「原路径 → 嵌入根 `node_modules/<pkg>/` → 安装目录磁盘副本」三级查找。`scripts/checks.ts` 扫描全部 `@deepseek-ai/*/lib`，发现用了相对 URL 却既不在覆盖名单也不在「已知无需覆盖」表里时**中断构建**——这类缺失不会报错，只会让功能静默消失。
* **安装锚点包**（`ANCHOR_PACKAGES`，287 个）：profile 组装时，`dsh-app-boot` 会**按包名**解析每个 bundle 以及 bundle patch 里 insert 的每个插件。所以这一整套必须**同桌吃饭**——都在 `vendor/` 里且 `lib` 完整：
  * `dsh` 自身（安装锚点的起点）
  * 所有带 `cordis.patch.yml` 的 bundle（27 个）
  * 这些 patch 里 `name:` 引用的插件（260 个）

  少一个就会落到环境里别处的旧副本，触发 `Plugin @deepseek-ai/dsh-session@0.2.2-rc.1 is incompatible with dsh 0.2.3-alpha.3`，插件被禁用、依赖它的服务全拿不到，最终 `agent-loop (required)` 缺 `agents`/`sessions` 而启动失败。

  两份名单都从文件**推导**（`bundlePackages()` / `bundlePluginPackages()`），上游新增 bundle 不会被漏掉。



### 4. 子进程免 Node 化

* **API 替换**（`preload/patches/ptc-bun-runtime.ts`）：构建期将 `stripTypeScriptTypes` 替换为 `Bun.Transpiler`，未使用的 `registerHooks` 给惰性占位，解决 Bun ESM 命名空间不可扩展导致的链接失败。
* **启动与环境适配**（`preload/patches/subprocess-runner.ts`）：`spawnRunnerInvocation()` 增加磁盘解析回退并返回 `file:` URL；兼容 Bun 自动吞掉首个 `--` 参数的行为；显式向子进程注入 `BUN_BE_BUN=1`（**严禁设在主进程上**，否则会改变写文件语义导致写 profile 报 `EPERM`）。
* **PTC worker 启动**（`preload/patches/ptc-launch.ts`）：worker 的 env 由上游逐键重建，需补回 `BUN_BE_BUN`；且 `bootstrapArgs` 对 `node-script` 会插 Node 专属的 `--experimental-vm-modules`，Bun 不认（worker 启动即退出，表现为 `worker-exit: Node process exited (0)`），Bun 下改为不传该参数。
* **原生模块路径**（`preload/patches/node-pty.ts`）：`node-pty` 用 node-gyp-build 在**安装时**把原生模块绝对路径写死进 `lib/utils.js`，发布后必然 `error code: 126`。改用 `__DSH_INSTALL_ROOT__` 相对定位 `prebuilds/<platform>/`。

### 5. 跨平台原生分发

* 因依赖 LibreOffice、sharp、node-pty、koffi 等原生模块，必须在六大平台（`linux`/`win32`/`darwin` × `x64`/`arm64`）原生构建（不支持 musl）。
* **发布顺序**：必须先发布 6 个 `@dshb/<slug>` 平台包，再发布主包 `@dshb/dsh`，确保 `optionalDependencies` 正常解析。
* **主包不含二进制**：`@dshb/dsh` 只发布 `bin/dshb.mjs`，平台包只发布 `dist/`（不声明 `bin`）。仓库内用 `workspace:*` 引用，发布时由 npm 替换为实际版本号。

</details>

## 已验证功能

以下能力均已在 `packages/<slug>/dist/dsh.exe` 编译产物上实测通过：

| 模块 | 验证内容 |
| --- | --- |
| **CLI** | `--version` / `--help` / `web` 正常启动；`--dump-config`、`--dump-default-config` 输出 49 KB 并退出 0；`--dump-config-schema` 与源码模式逐字一致（同样退出 1 并在 stderr 报上游的 schema 投影告警） |
| **Web UI** | 76 个客户端模块加载正常，控制台 0 报错 |
| **对话与模型** | 接入 DeepSeek 官方及第三方 Provider 真实会话 |
| **命令执行** | `pwsh` 在 Windows ACL 沙箱内正常执行 |
| **交互终端** | `node-pty` + `xterm` 交互式终端可用 |
| **PTC 代码执行** | `run_code` 成功执行 TypeScript 程序 |
| **Office 转换** | `docx` → `PDF` → `PNG` 转换及中文渲染正常 |

## 已知限制

* **冷启动慢于 Node**：同机实测 256 ms vs 101 ms（源于单文件加载解析约 17 MB JS 的开销，服务启动后性能反超）。
* **不能用 AOT**：`--aot` 会移除 Bun 命令行，导致 `BUN_BE_BUN` 失效、全部子进程工具不可用，详见[构建选项评估](#构建选项评估为什么这些都用不了)。
* **不支持 HMR**：JSC 无可替换的 ESM 模块缓存，插件降级为仅加载不监听。
* **平台与组件差异**：
  * 不分发 `@deepseek-ai/libreoffice-kit-wasm`（使用当前平台原生引擎）；
  * Windows 暂不支持 `@deepseek-ai/node-addon-system`（无对应平台包）；
  * 不支持 `musl` 系统（上游无对应 LibreOffice 引擎）。
* **macOS 产物未签名公证**：不持有 Developer ID，因此首次运行会触发 Gatekeeper 提示（「右键 → 打开」或 `xattr -d com.apple.quarantine` 放行）。自行签名时必须带 `com.apple.security.cs.allow-jit` 等 entitlements，否则 JIT 被拒、`dsh` 起不来。

## Development

```bash
bun install                  # 安装依赖
bun run test                 # 运行冒烟测试
bun run lint                 # 代码检查（ESLint）
bun run typecheck            # 类型检查（bun check）
bun run check:patches        # 补丁匹配自检
bun run build                # 构建产物到 packages/<slug>/dist/
bun run benchmark            # 运行性能基线（需先完成 build）
bun run release              # 升级版本、打 tag 并推送（bumpp）
```

### 上游 `dsh` 升级指南

补丁基于函数名与语句形状匹配，升级上游依赖后请执行：

```bash
bun run check:patches

```

若出现 `MISS`（命中数为 0）或 `SHADOW`（钩子被覆盖），需同步调整对应补丁。`bun run build` 内置了前置自检，校验失败将自动中止构建。

## Credits

* [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) —— 上游运行时项目
* [Bun](https://bun.sh) —— JavaScriptCore 运行时与单文件编译工具链
* 文档结构参考自 [esno](https://github.com/antfu/esno)、[oxrun](https://github.com/tmg0/oxrun) 与 [swrun](https://github.com/hairyf/swrun)

## License

MIT License © 2026-PRESENT [Hairyf](https://github.com/hairyf)

[npm-version-src]: https://img.shields.io/npm/v/@dshb/dsh?style=flat&colorA=080f12&colorB=1fa669
[npm-version-href]: https://npmjs.com/package/@dshb/dsh
[npm-downloads-src]: https://img.shields.io/npm/dm/@dshb/dsh?style=flat&colorA=080f12&colorB=1fa669
[npm-downloads-href]: https://npmjs.com/package/@dshb/dsh
[license-src]: https://img.shields.io/npm/l/@dshb/dsh?style=flat&colorA=080f12&colorB=1fa669
[license-href]: https://npmjs.com/package/@dshb/dsh
[ci-src]: https://github.com/hairyf/dshb/actions/workflows/ci.yml/badge.svg
[ci-href]: https://github.com/hairyf/dshb/actions/workflows/ci.yml
