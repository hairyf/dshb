# dshb

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![License][license-src]][license-href]
[![CI][ci-src]][ci-href]

⚓ 将 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 运行在 [Bun](https://bun.sh)（JavaScriptCore）上，并打包为单可执行文件的运行时。

## Why?

上游 `dsh` 依赖 Node.js + pnpm 及 800 MB+ 的 `node_modules`。`dshb` 将其精简为一个可执行文件与一份磁盘资源目录：

- **零环境依赖**：目标机器无需安装 Node 或 Bun（唯一例外：`dsh plugin` 安装插件与官方 CLI 一样需要 `pnpm` 在 PATH 上，或在 profile 里配置 `pnpmCommand`）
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

最终产出位于 `packages/<slug>/dist/`（合计 500 MB）：

| 路径 | 内容 | 体积 |
| --- | --- | --- |
| `dist/dsh.exe`（POSIX 为 `dist/dsh`） | 宿主程序（Bun 运行时 + 打包 JS） | 129 MB |
| `dist/vendor/**` | 全部依赖包（含 LibreOffice 引擎、文档、源码、原生模块） | 354 MB |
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

编译产物的两个 Bun 专属自动加载被**显式关闭**（`compile.autoloadBunfig` / `autoloadDotenv`）：不读当前目录的 `bunfig.toml`（否则任何项目的 `preload` 都会注入进我们的 CLI），也不读当前目录的 `.env`。官方 `dsh` 跑在 Node 上，这两件事都不做；需要环境变量请直接导出，或写进 profile 配置。

## Benchmark

运行 `bun run benchmark` 可测量当前机器的冷启动、服务启动、空闲内存、并发吞吐与分发体积（用于同机改前改后对比）。

测试环境：Windows x64，对比 `dshb`（Bun 1.4.6）与官方 `@deepseek-ai/dsh`（Node 25.5.0）：

同一台机器、同一个测量脚本，官方用 Node v24.21.0 跑 `@deepseek-ai/dsh`：

| 指标 | dshb | 官方 Node | 差异 |
| --- | ---: | ---: | --- |
| 冷启动 `--version` | 256 ms | **102 ms** | 慢 154 ms |
| 冷启动 `--help` | 251 ms | **107 ms** | 慢 144 ms |
| 首次启动到 HTTP 200（含建 profile） | 4.9 s | **4.5 s** | 慢 0.4 s |
| 二次启动到 HTTP 200 | **1.4 s** | 1.8 s | 快 22% |
| 空闲常驻内存 | **227 MB** | 299 MB | 少 24% |
| 并发吞吐（200 并发） | **1540 req/s** | 1198 req/s | 高 29% |
| 分发体积（磁盘） | **500 MB** | 832 MB + Node 运行时 | — |
| 分发体积（下载） | **182 MB**（gzip tarball） | 官方平台包压缩后另计 | — |

冷启动的差距不是 Bun 慢，而是**单文件设计把 328 个插件打进了一个 15.7 MB 的 bundle**：实测去掉插件注册表后同一个 exe 只需 63 ms（`--version`）。让插件改从磁盘加载能回到 62 ms，但需要补 57 个依赖包共 50.4 MB，得不偿失，因此保持现状。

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
| `--splitting` | 文档称编译产物可代码分割、运行时按需加载 | 实测是**空操作**：产物仍是单个 131.14 MB exe、根目录 0 个 JS chunk、文件数不变。入口是静态 import 图，没有可分割的动态边界 |
| `--trim` | 106.2 MB | 移除 Bun 命令行 → `BUN_BE_BUN` 退出 70；显式 `allow: ["run"]` 仍不行，且体积反弹到 151 MB（比不裁剪更大） |
| `compile.jitPolicy` | 230 ms（默认 247） | 收益落在噪声里（同机多轮 247–259 ms 漂移），且长跑服务必须在交互后调回 `setJITPolicy(1)`，收益随即消失 |
| `mainFields: ["main","module"]` | 对齐 `bun run` 的入口字段优先级 | 142 个包同时声明 `main`+`module`，理论上值得对齐；实测功能全绿、体积不变，但加减前后耗时无法区分，没有证据支持，故不加变量 |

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
  build.ts                  构建编排（5 步：清单 → 注册表 → 资源 → 编译 → 移入平台包 → 关键路径校验）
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

### 3. 目录布局、裁剪与嵌入边界

* **磁盘布局**（`scripts/assets.gen.ts`）：构建前清空目标目录；`@deepseek-ai/*` **一律整包落盘**，只剔除 `.map` / `.d.ts` / `.tsbuildinfo` / `.pdb` 这类运行期绝不可能加载的产物；`prebuilds/<platform>` 只保留当前平台。`src/` 与 `.ts` 源码同样保留——AI 读文档与读源码走的是同一批文件，漏掉任何一个都是静默降级。
  
  这条规则是从三次事故里换来的：按扩展名挑拣时，`docs/` 被剪掉导致 `dsh-doc` 找不到资料、包根 `README.md` 被剪掉导致技能第一步落空、`lib/devtools` 被剪掉导致 inspector 面板资源全 404——三次构建与测试都是绿的。裁掉的代价远大于省下的体积，所以这个前缀整体保留。

* **`vendor` 与 `node_modules`**：发布包里资源目录只能叫 `vendor`——npm/bun 打包会无条件丢弃名为 `node_modules` 的目录，`files` 字段显式写了也没用。但 Node 的模块解析链只认 `node_modules`，名字不对时三条链路会一起落空，而且**全是静默的**：

  | 调用点 | 失败表现 |
  | --- | --- |
  | `createRequire().resolve()` | `Cannot find module` |
  | cordis loader 的 `resolveSync()` | 抛错被 catch，该行直接被跳过 |
  | `dsh-client-modules` 的 `locatePkgJson()` | 返回 `undefined` |

  合起来的结果是：服务器照常回 200、页面里也有 `__DSH_BOOT__`，但 `entries` 是空数组——浏览器端一个模块都不加载，页面只有 3387 B 而不是 46422 B，stderr 一个错都没有。

  所以**二进制每次启动都会在自身目录建一个 `node_modules` 链接指向 `vendor`**（`preload/install.ts`：Windows 用 junction，POSIX 用目录符号链接；每次重建，只删同名链接不碰真实目录）。只动链接不动 `vendor`，发布物依旧是 `vendor`。

* **文档必须落盘**：`docs/`（671 文件 / 9.7 MB）留在磁盘上，因为官方 npm 布局规定它在 `<DSH_INSTALL_DIR>/docs/user/index.md`，而 `dsh-doc` 技能按这条路径找资料；更要紧的是 AI 实际用的 `pwsh`、`bash`、`grep` 都是**真实进程**，读不到 exe 里的虚拟文件，只有进程内的 `read` 工具读得到。同一理由适用于全部依赖包。

* **仍然嵌入的部分**：少数必须从 bundle 内读取的资源（193 文件 / 1.4 MB）走 `compile.assets`；`preload/virtual-stream.ts` 为虚拟路径补上 `createReadStream` 回退（官方可读 API 只有 `readFileSync` / `existsSync` / `statSync` / `readdirSync` 与 `Bun.file()`），保证「部分嵌入」的配置也不会出现页面能开、脚本全 404。

* **裸包不重复**：`node-pty`、`koffi`、`yaml`、`undici` 这类非作用域包一律落盘（子进程按真实路径解析 import），因此不能再嵌一份。

* **相对 URL 垫片**（`preload/patches/package-relative-url.ts`）：`new URL('../skills/x.md', import.meta.url)` 这类读法在 exe 里会落到虚拟根上一级，因此统一改写成「原路径 → 嵌入根 `node_modules/<pkg>/` → 安装目录」三级查找。`scripts/checks.ts` 扫描全部 `@deepseek-ai/*/lib`，发现用了相对 URL 却既不在覆盖名单也不在「已知无需覆盖」表里时**中断构建**——这类缺失不会报错，只会让功能静默消失。

### 4. 子进程免 Node 化

* **API 替换**（`preload/patches/ptc-bun-runtime.ts`）：构建期将 `stripTypeScriptTypes` 替换为 `Bun.Transpiler`，未使用的 `registerHooks` 给惰性占位，解决 Bun ESM 命名空间不可扩展导致的链接失败。
* **启动与环境适配**（`preload/patches/subprocess-runner.ts`）：`spawnRunnerInvocation()` 增加磁盘解析回退并返回 `file:` URL；兼容 Bun 自动吞掉首个 `--` 参数的行为；显式向子进程注入 `BUN_BE_BUN=1`（**严禁设在主进程上**，否则会改变写文件语义导致写 profile 报 `EPERM`）。
* **PTC worker 启动**（`preload/patches/ptc-launch.ts`）：worker 的 env 由上游逐键重建，需补回 `BUN_BE_BUN`；且 `bootstrapArgs` 对 `node-script` 会插 Node 专属的 `--experimental-vm-modules`，Bun 不认（worker 启动即退出，表现为 `worker-exit: Node process exited (0)`），Bun 下改为不传该参数。
* **原生模块路径**（`preload/patches/node-pty.ts`）：`node-pty` 用 node-gyp-build 在**安装时**把原生模块绝对路径写死进 `lib/utils.js`，发布后必然 `error code: 126`。改用 `__DSH_INSTALL_ROOT__` 相对定位 `prebuilds/<platform>/`。

### 5. 跨平台原生分发

* 因依赖 LibreOffice、sharp、node-pty、koffi 等原生模块，必须在六大平台（`linux`/`win32`/`darwin` × `x64`/`arm64`）原生构建（不支持 musl）。
* **发布顺序**：必须先发布 6 个 `@dshb/<slug>` 平台包，再发布主包 `@dshb/dsh`，确保 `optionalDependencies` 正常解析。
* **主包不含二进制**：`@dshb/dsh` 只发布 `bin/dshb.mjs`，平台包只发布 `dist/`（不声明 `bin`）。仓库内用 `workspace:*` 引用，发布时由 npm 替换为实际版本号。
* **引擎包名必须查表**：`libreoffice-kit-<os>-<arch>` 这种拼法在 Linux 上不成立——实际包名是 `libreoffice-kit-linux-x64-glibc`。拼错时引擎进不了 `FULL_COPY`、被打成 0.5 MB 的壳，发布包缺失可用引擎，而构建与测试全绿。现从 `PLATFORM_TARGETS`（发布脚本用的同一张表）取，并由构建末尾的成品校验兜底：引擎包不存在或小于 50 MB 直接中断。
* **成品校验**：`bun run build` 收尾会检查文档、`@deepseek-ai/dsh/package.json`、`node-pty` 原生模块与引擎是否都在交付目录里。这些文件缺失时运行时只会静默降级，所以放在这里大声失败。

</details>

## 已验证功能

以下能力均已在 `packages/<slug>/dist/dsh.exe` 编译产物上实测通过：

| 模块 | 验证内容 |
| --- | --- |
| **Profile** | 内置 `web`（49.5 KB）、`headless`（13.6 KB）`--dump-config` 退出 0 且无 bundle 解析失败；`dsh headless --help` 退出 0、stderr 空；`tui` / `rescue` 并非随包发布，报 `profile "tui" does not exist`，与源码模式逐字一致 |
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
