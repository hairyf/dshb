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

最终产出位于 `packages/<slug>/dist/`（合计 377 MB，1081 个文件）：

| 路径 | 内容 | 体积 |
| --- | --- | --- |
| `dist/dsh.exe`（POSIX 为 `dist/dsh`） | 宿主程序（Bun 运行时 + 17 MB 打包 JS + 33 MB 嵌入资源） | 162 MB |
| `dist/vendor/**` | 必须按真实路径读取的包（LibreOffice 引擎、子进程闭包、原生模块、2 个 HTTP 资源包） | 196 MB |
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

以下选项逐项实测过，结论是**当前都用不了**——结论比数值更重要，避免重复测量。

| 选项 | 最好的结果 | 为什么放弃 |
| --- | --- | --- |
| `--aot` / `bun compile` | 冷启动 24 ms | 产物不含 Bun 命令行，`BUN_BE_BUN` 退出 70，`pwsh`/`glob`/`grep`/`run_code` 全废。上游修复 [oven-sh/bun#48041](https://github.com/oven-sh/bun/pull/48041) 仍是 draft |
| `--bytecode` | 文档称快 2-4 倍 | 编译器不支持顶层 await，构建直接失败。全链路只有 2 处上游 TLA（都在 `import.meta.main` 死分支里），但删掉后字节码仍生成失败、exe 涨到 174 MB 且启动即报 `import.meta is only valid inside modules` |
| `--trim` | 106.2 MB | 移除 Bun 命令行 → `BUN_BE_BUN` 退出 70；显式 `allow: ["run"]` 仍不行，且体积反弹到 151 MB（比不裁剪的 129 MB 更大） |
| `compile.jitPolicy` | 230 ms（默认 247） | 收益落在噪声里（同机多轮 247–259 ms 漂移），且长跑服务必须在交互后调回 `setJITPolicy(1)`，收益随即消失 |
| `mainFields: ["main","module"]` | 对齐 `bun run` 的入口字段优先级 | 142 个包同时声明 `main`+`module`，理论上值得对齐；实测功能全绿、体积不变，但加减前后耗时无法区分（256 vs 259/269），没有证据支持，故不加变量 |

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

* **嵌入与否的判定规则**：编译产物把资源放在虚拟根（`B:/~BUN/root/node_modules`）。实测（exe 内执行，逐项验证）：

| 用法 | 嵌入后 | 结论 |
| --- | --- | --- |
| `existsSync` / `statSync` / `readdirSync` / `readFileSync` | 正常 | 可嵌入（官方文档列的就是这四个 + `Bun.file()`） |
| `Bun.file()` | 正常 | 可嵌入 |
| `createRequire(...).resolve.paths('pkg')` | **返回虚拟根**（`B:\~BUN\root\node_modules`） | 可嵌入：调用方 `join(searchPath, pkg)` 后 `existsSync` 能命中 |
| `createRequire(...).resolve('pkg')` | `Cannot find module` | 仍须落磁盘（仅 2 个 HTTP 资源包在用） |
| `import.meta.resolve('pkg/sub')` | 指向真实 `node_modules` | 目标须落磁盘，或改用相对 URL 垫片 |
| `createReadStream(path)` | `ENOENT` | **原先必须落磁盘**，现已由 `preload/virtual-stream.ts` 补上 |
| `new URL('../x', import.meta.url)` | 指向虚拟根上一级 | 需 `packageRelativeUrl` 垫片 |
| 子进程按磁盘路径启动脚本 | 虚拟根不可执行 | 必须落磁盘 |

  最关键的一条是 `resolve.paths`：它本来就把虚拟根列进了搜索路径，所以**锚点包（286 个）完全可以嵌入**——早先让它们落盘是基于「虚拟根下返回空数组」的错误假设。

* **虚拟路径的流式读取**（`preload/virtual-stream.ts`）：官方可读 API 里没有 `createReadStream`，而 `dsh-client-modules` 正是用它把 `/plugins/<pkg>/client.js` 流式返回给浏览器，于是嵌入的客户端模块一律 404（页面能开、脚本加载失败）。补丁把虚拟根下确实存在的路径改走 `Bun.file().stream()`；不存在的路径仍交给原生实现，404 语义不变。

* **分发形态**：锚点包整体嵌入后，`vendor/` 只剩三类真正不能嵌的东西：

| 类别 | 体积 | 为什么留在磁盘 |
| --- | --- | --- |
| LibreOffice 引擎 | 188.9 MB | 外部二进制，由子进程执行 |
| 子进程脚本 + 原生模块 | 约 5 MB | 子进程按真实路径 import；`.node` 要 dlopen |
| 2 个 HTTP 资源包 | 约 2 MB | 仍依赖 `createRequire().resolve()` |

  结果：`dist/` 从 4538 个文件降到 **1081 个**，总大小 377 MB 不变，冷启动 239 ms 不变（资源是追加在 exe 尾部，不参与解析）。

* **裸包不重复**：`node-pty`、`koffi`、`yaml`、`undici` 这类非作用域包一律落盘（子进程按真实路径解析 import），因此不能再嵌一份。早先 `diskOnlyPackages()` 无条件给名字补 `@deepseek-ai/` 前缀，裸包永远匹配不上，同一批文件在 exe 与 `vendor/` 各存一份，实测重复 3.7 MB。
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
| **Web UI** | 页面 200、嵌入的 `/plugins/<pkg>/client.js` 全部 200（实测 39190 B / 8009983 B 两档）、控制台 0 报错 |
| **路径兼容** | 安装在含**空格与中文**的目录（`…\dshb 路径 测试 空格\dsh.exe`）下，`--version`、web 303、页面 200、嵌入客户端模块 200 全部正常 |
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
* **产物里不能下断点**：编译产物不支持 `--inspect`，要调试改用 `bun run dev`（源码模式，preload 由 `bunfig.toml` 加载）。官方为此提供的 `--compile-inspector` 文档明确会「让产物更大更慢」，且断点、单步、`debugger` 依旧不生效，因此不引入。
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
