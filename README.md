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
- ⚡ **AOT 预编译**：构建期把 TS/JS 编成机器码，产物不含 JIT，冷启动 **~24 ms**（比 JIT 快 10 倍）
- 🧭 **参数原样透传**：`dshb web --port 3085` 等价于 `dsh web --port 3085`（profile 在前，选项在后）
- 🙅 **零依赖子进程**：通过 `BUN_BE_BUN=1` 复用 `dsh.exe` 自身执行子进程脚本
- 👜 **跨平台预编译**：按 `os`/`cpu` 分发 `@dshb/<slug>` 平台包，支持 `npx @dshb/dsh` 开箱即用
- 📦 **按需资源裁剪**：剔除源码、测试、类型声明、sourcemap 及纯文档
- 🔌 **补丁式兼容层**：上游升级仅影响命中的补丁，支持一键自检
- ⚡ **高性能服务**：首字响应（HTTP 200）、空闲内存与并发吞吐全面领先官方运行时
- 🩺 **构建期强校验**：补丁失配直接中断构建，杜绝残缺产物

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
4. **AOT 编译** — 把 TS/JS 编成机器码，连同嵌入资源写入 `dist/dsh[.exe]`
5. **移入平台包** — 整个 `dist/` 移动到 `packages/<slug>/dist/`，仓库根不留产物

```bash
bun run build
```

最终产出位于 `packages/<slug>/dist/`（合计 404 MB）：

| 路径 | 内容 | 体积 |
| --- | --- | --- |
| `dist/dsh.exe`（POSIX 为 `dist/dsh`） | 宿主程序（Bun 运行时 + AOT 机器码 + 嵌入资源） | 190 MB |
| `dist/vendor/**` | 必须按真实路径读取的包（LibreOffice 引擎、HTTP 前端资源、子进程闭包） | 196 MB |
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

测试环境：Windows x64，对比 `dshb`（Bun 1.4.6 canary，AOT）与官方 `@deepseek-ai/dsh`（Node 25.5.0）：

| 指标 | dshb | 官方 Node |
| --- | --- | --- |
| 冷启动 `--version` | **24 ms** | 101 ms |
| 启动到首个 HTTP 200 | **1040 ms** | 2050 ms |
| 空闲常驻内存 | **226 MB** | 295 MB |
| 并发吞吐（200 并发） | **1702 req/s** | 1434 req/s |
| 分发体积 | **404 MB**（单文件 + 资源） | 832 MB + Node 运行时 |

### AOT 与 JIT 对比

同一份源码，只切换 `--aot`：

| 模式 | 冷启动 median | 产物体积 |
| --- | ---: | ---: |
| JIT（`bun build --compile`） | 236 ms | 171 MB |
| **AOT（`bun build --compile --aot`）** | **24 ms** | **190 MB** |

AOT 在构建期把 TS/JS 编成机器码，产物**不含 JIT**，启动不再解析源码——这正是此前比 Node 慢的那 200 ms 的来源。代价是构建慢约 20 秒，且要求所有 `require()` / `import()` 的目标在构建期可静态确定（上游有若干动态解析点，构建时会打印 `TS100096` 警告但不影响运行）。

> 注：Bun 的 `--bytecode` 虽能缓解解析开销，但不支持顶层 `await`；由于上游 `@deepseek-ai/dsh/lib/bin.js` 存在顶层 `await`，故未采用。AOT 无此限制。

## 实现要点

<details>
<summary>实现要点</summary>

### 1. 模块解析与内置插件（避免双份实例）

* **内置注册表**（`scripts/builtins.gen.ts`）：编译产物中 `import.meta.url` 指向虚拟根目录 `B:/~BUN`，磁盘加载会导致加载双份 `@deepseek-ai/cordis` 与 `dsh-session` 从而破坏服务注册。所有插件均打入 exe，由 `ModuleLoader.fromInternal()` 优先查表。因含平台专属包（如 `dsh-cua-windows`），CI 会在各平台先执行 `bun run build:registry` 再 `typecheck`。
* **补丁表与优先级**（`preload/patches/index.ts`）：单文件纯导出补丁模块，**声明顺序即优先级**（宽 filter 置底，如 `inlineManifest` 固定最后；`ptc-bun-runtime` 必须在 `ptc-launch` 前）。同一张表复用于源码（`Bun.plugin`）、构建（`Bun.build`）与磁盘文件预处理（`assets.gen.ts`）。

### 2. 编译配置与路径兼容

* **保留形参名的压缩**：构建配置 `minify: { whitespace: true, syntax: true }`，**禁用 `identifiers`**（`dsh-api-gateway` 依赖 `Function.prototype.toString` 提取 RPC 形参名）。
* **包内相对路径**（`preload/patches/package-relative-url.ts`）：将基于 `import.meta.url` 的资源寻址重写为三段回退：`原路径` → `嵌入根/node_modules/<pkg>/` → `磁盘安装目录`（`__DSH_INSTALL_ROOT__` 已含 `node_modules` 层级）。
* **`exports` 通配符兜底**（`preload/utils/manifest.ts`）：Bun 1.4.5 的 `createRequire().resolve()` 不支持 `"./assets/*"` 通配符映射，通过 `shimExportsWildcard()` 手工解析兜底。**必须与 `inlinePackageManifest()` 同处一个补丁**（Bun 仅执行首个命中的 `onLoad`）。

### 3. 资源裁剪与资产嵌入

* **运行期按需裁剪**（`scripts/assets.gen.ts`）：构建前清空目标目录；按 3 个子进程入口源码的实际 `import` / `createLazyRequire()` 计算闭包（包数 48 → 21，文件数 1436 → 1076）；仅保留运行期读取的 `SKILL.md` 与 `descriptions/*.md`；`skills/`、`assets/`、`templates/` 因存在动态路径拼装，整目录保留。
* **嵌入与磁盘分离**：`stageEmbeddable()` 将可嵌入资源（约 3877 文件 / 35 MB）暂存至 `.temp/embed-stage/node_modules` 后打入 exe（`preload/realpath.ts` 拦截 `realpathSync` 避免访问虚拟盘符 `B:\` 报 `ENOENT`）。以下三类永久保留在磁盘（`DISK_ONLY`）：
1. **HTTP 静态资源与 `lib/client*.js`**：`createReadStream` 无法读取 `B:\~BUN` 虚拟路径；
2. **子进程脚本**：需真实文件路径供运行时加载；
3. **LibreOffice 引擎**：177 MB 独立二进制文件，无法嵌入。



### 4. 子进程免 Node 化

* **API 替换**（`preload/patches/ptc-bun-runtime.ts`）：构建期将 `stripTypeScriptTypes` 替换为 `Bun.Transpiler`，未使用的 `registerHooks` 给惰性占位，解决 Bun ESM 命名空间不可扩展导致的链接失败。
* **启动与环境适配**（`preload/patches/subprocess-runner.ts`）：`spawnRunnerInvocation()` 增加磁盘解析回退并返回 `file:` URL；兼容 Bun 自动吞掉首个 `--` 参数的行为；显式向子进程注入 `BUN_BE_BUN=1`（**严禁设在主进程上**，否则会改变写文件语义导致写 profile 报 `EPERM`）。

### 5. 跨平台原生分发

* 因依赖 LibreOffice、sharp、node-pty、koffi 等原生模块，必须在六大平台（`linux`/`win32`/`darwin` × `x64`/`arm64`）原生构建（不支持 musl）。
* **发布顺序**：必须先发布 6 个 `@dshb/<slug>` 平台包，再发布主包 `@dshb/dsh`，确保 `optionalDependencies` 正常解析。
* **主包不含二进制**：`@dshb/dsh` 只发布 `bin/dshb.mjs`，平台包只发布 `dist/`（不声明 `bin`）。仓库内用 `workspace:*` 引用，发布时由 npm 替换为实际版本号。

</details>

## Directory Structure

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
  build.ts                  构建编排（5 步：清单 → 注册表 → 资源 → AOT → 移入平台包）
  assets.gen.ts             生成 dist/node_modules 与嵌入暂存目录
  builtins.gen.ts           生成内置插件注册表
  platforms.ts              平台目标定义（6 个 os/cpu 组合）
  platforms.gen.ts          生成 packages/* 清单与主包 optionalDependencies
  package.platform.ts       把 dist/ 移入 packages/<slug>/dist（node_modules → vendor）
  checks.ts                 补丁完整性自检
  benchmark.ts              性能基线测试
packages/
  <slug>/package.json       平台包清单（os/cpu 限定，只含 dist/）
  <slug>/dist/              构建产物（.gitignore 忽略，由 CI 生成）
tests/smoke.test.ts         冒烟测试
bumpp.config.ts             版本发布配置
.github/workflows/          CI（三平台验证）与 Release（六平台构建发布）
```

## 已验证功能

以下能力均已在 `packages/<slug>/dist/dsh.exe` 编译产物上实测通过：

| 模块 | 验证内容 |
| --- | --- |
| **CLI** | `--version` / `--help` / `web` 正常启动 |
| **Web UI** | 76 个客户端模块加载正常，控制台 0 报错 |
| **对话与模型** | 接入 DeepSeek 官方及第三方 Provider 真实会话 |
| **命令执行** | `pwsh` 在 Windows ACL 沙箱内正常执行 |
| **交互终端** | `node-pty` + `xterm` 交互式终端可用 |
| **PTC 代码执行** | `run_code` 成功执行 TypeScript 程序（返回 `v25.5.0`） |
| **Office 转换** | `docx` → `PDF` → `PNG` 转换及中文渲染正常 |

## 已知限制

* **构建需要 Bun canary**：AOT（`--aot`）目前只在 Bun 1.4.6+ canary 提供，稳定版 1.4.5 会报 `aot does not exist`。
* **不支持 HMR**：JSC 无可替换的 ESM 模块缓存，插件降级为仅加载不监听。
* **平台与组件差异**：
  * 不分发 `@deepseek-ai/libreoffice-kit-wasm`（使用当前平台原生引擎）；
  * Windows 暂不支持 `@deepseek-ai/node-addon-system`（无对应平台包）；
  * 不支持 `musl` 系统（上游无对应 LibreOffice 引擎）。
* **Windows 权限要求**：
  * 命令工具依赖 Windows ACL 沙箱，若无目录权限会报 `SetNamedSecurityInfoW failed (Win32 5)`，需修复目录 ACL 或改用 `danger-full-access`；
  * 构建目录不可带有 **Low 完整性标签**：产物会继承该标签，启动时写 `~/.dsh/profiles/<name>/cordis.yml` 报 `EPERM`。表现为 `--version` / `--help` 正常、`web` 立即退出。修复：
    ```powershell
    icacls <构建目录> /setintegritylevel "(OI)(CI)Medium"
    ```
    改完必须**重新构建**，否则 exe 仍带着旧标签。若标签来自父目录的继承项，需一并修复父目录。

## Development

```bash
bun install                  # 安装依赖
bun run test                 # 运行冒烟测试
bun run lint                 # 代码检查（ESLint）
bun run typecheck            # 类型检查（bun check）
bun run check:patches        # 补丁匹配自检
bun run build                # 构建产物到 packages/<slug>/dist/
bun run benchmark            # 运行性能基线（需先完成 build）
bun run package:platform     # 生成当前平台分发包目录（packages/<slug>/dist）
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
