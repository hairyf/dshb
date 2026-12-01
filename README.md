# dshb

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![License][license-src]][license-href]
[![CI][ci-src]][ci-href]

> ⚠️ **这是一个测试向项目。** 目的只有两个：验证 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 能否跑在 [Bun](https://bun.sh)（JavaScriptCore）上，以及把这种移植做成可分发形态需要付出什么代价。
>
> 它不是官方发行版，不承诺稳定性、不承诺跟进上游版本、不承诺跨平台一致性。要用于生产，请用官方 `@deepseek-ai/dsh`。

## 它做了什么

把上游 `dsh` 的 CLI 与 328 个插件打包进一个自带运行时的可执行文件，让**运行期**不再需要 Node：

- 可执行文件里是 Bun 运行时 + 打包后的全部 JS（128.5 MB）
- 依赖树（LibreOffice 引擎、文档、源码、原生模块）仍需安装到你项目的 `node_modules`
- 启动器把这份依赖的位置告诉可执行文件，原生模块按真实路径加载

## Features

- 🚀 **单文件运行**：宿主与全部插件打进一个 exe，运行时不需要 Node
- 🧭 **参数原样透传**：`dshb web --port 3085` 等价于 `dsh web --port 3085`
- 🙅 **子进程免 Node**：以 `BUN_BE_BUN=1` 复用 exe 自身执行子进程脚本（PTC worker、sandbox runner）
- 👜 **跨平台预编译**：按 `os`/`cpu` 分发 `@dshb/<slug>`，`npx @dshb/dsh` 开箱即用
- 🔌 **补丁式兼容层**：上游升级只影响命中的补丁，失配即中断构建
- 🩺 **成品强校验**：关键路径、发布清单、补丁匹配三项校验，任一不过直接失败

## Packages

| 包名 | 说明 |
| --- | --- |
| `@dshb/dsh` | 主包（只需安装它），含启动器 `bin/dshb.mjs` |
| `@dshb/win32-x64` / `@dshb/win32-arm64` | Windows 可执行文件 |
| `@dshb/linux-x64` / `@dshb/linux-arm64` | Linux 可执行文件 |
| `@dshb/darwin-x64` / `@dshb/darwin-arm64` | macOS 可执行文件 |

## Usage

```bash
npx @dshb/dsh --help                      # 免安装
npm i -g @dshb/dsh && dshb web            # 全局安装
bun index.ts web --port 3085              # 源码模式，走 bunfig.toml 的 preload
```

`dshb` 与 `dsh` 都指向 `bin/dshb.mjs`：它解析 `@dshb/<slug>` 的二进制与 `@deepseek-ai/dsh` 的安装位置，然后启动。

## 构建

```bash
bun run build        # 约 1.2 秒
bun test             # 21 项，860 断言
bun run benchmark    # 与官方 Node 同机对比
```

四步：平台清单 → 内置插件注册表 → 补丁自检 → 编译并入包。产物只有一个文件：

| 路径 | 内容 | 体积 |
| --- | --- | ---: |
| `dist/dsh.exe`（POSIX 为 `dist/dsh`） | Bun 运行时 + 打包后的全部 JS | 128.5 MB |

安装后实测（`npm i @dshb/dsh`，干净缓存）：`node_modules` 共 **762.4 MB**，其中 exe 128.5 MB、`@deepseek-ai` 依赖树 390.4 MB（含 LibreOffice 引擎 189.8 MB）、其余原生模块约 243.5 MB。**总占用比旧版的 487 MB 更大**——npm 装的是完整上游包（文档、源码、sourcemap 都在），而旧版只复制裁剪过的子集。换来的是构建 129 s → 1.2 s、首启 4.8 s → 1.25 s。

发布包里没有 `node_modules`、没有 `vendor`：依赖由 npm 装到使用者项目里。

## 基准

同机、同一测量脚本（`bun run benchmark`），官方用 Node v24.21.0 跑 `@deepseek-ai/dsh`，各 5 次取中位数：

| 指标 | dshb | 官方 Node | 差异 |
| --- | ---: | ---: | --- |
| 冷启动 `--version` | 272 ms | **102 ms** | 慢 170 ms |
| 冷启动 `--help` | 274 ms | **107 ms** | 慢 167 ms |
| 首次启动到 HTTP 200（含建 profile） | **1.25 s** | 4.5 s | 快 3.25 s |
| 二次启动到 HTTP 200 | **1.29 s** | 1.8 s | 快 28% |
| 空闲常驻内存 | **234 MB** | 299 MB | 少 22% |
| 并发吞吐（200 并发） | **1490 req/s** | 1198 req/s | 高 24% |
| 安装后总占用 | **762.4 MB**（exe 128.5 + npm 依赖 633.9） | 832 MB + Node 运行时 | — |

冷启动慢在「把 15.7 MB 插件 bundle 解析一遍」：实测把插件注册表换成空壳后同一个 exe 只要 63 ms。首次启动反而快 3.25 s，因为不再随包复制几百 MB 的依赖树。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_BUN_DEBUG` | 未设置 | 打印裸包名解析轨迹、子进程解析结果与 runner stderr |
| `DSH_BUN_INSTALL_ROOT` | 自动探测 | 覆盖依赖树位置（默认 exe 同级 `node_modules`；启动器会传入项目根依赖树的位置） |
| `BUN_BE_BUN` | 未设置 | 各 spawn 点显式注入，使 exe 以 Bun 身份执行脚本 |

产物的两个 Bun 专属自动加载被显式关闭：不读当前目录的 `bunfig.toml`、不读 `.env`。官方 `dsh` 跑在 Node 上，两件事都不做。

## 实现要点

<details>
<summary>实现要点</summary>

### 1. 什么进 exe，什么留在 npm

- **进 exe**：全部 JS——宿主、328 个插件、预加载补丁层。`import.meta.url` 在编译产物里指向虚拟根 `B:/~BUN`，插件与宿主因此共享同一份模块实例。
- **留在 npm**：LibreOffice 引擎、文档、源码、原生模块（node-pty、sherpa、ripgrep、koffi、sharp），它们按真实路径加载。
- **不复制进发布包**：启动器解析 `@deepseek-ai/dsh` 的位置，把项目根 `node_modules` 经 `DSH_BUN_INSTALL_ROOT` 传给可执行文件。这一步把分发体积从 487 MB 压到 128.5 MB、构建从 129 s 降到 1.2 s。

**为什么 JS 必须内联**：`bun build --compile` 的产物只解析「打进 exe 的模块图」。一旦某个模块从磁盘加载，它自己的裸包名导入就不再走 node_modules 查找——实测报 `Cannot find module "@deepseek-ai/dsh-app-boot"`，且在 exe 同级放 `node_modules`、建 junction、用 `createRequire`、用 `Bun.plugin` 的 `onResolve` 接管都无效。

### 2. 补丁层

- **单表复用**：`preload/patches/index.ts` 的声明顺序即优先级（宽 filter 置底），同一张表用于源码（`Bun.plugin`）、构建（`Bun.build`）与磁盘文件预处理。
- **幂等**：补丁可能对同一文件应用多次，注入的辅助声明必须去重，否则文件被独立加载时报 `has already been declared`。
- **子进程**：`BUN_BE_BUN=1` 只注入子进程，设到主进程会改变写文件语义，profile 写入直接 `EPERM`。
- **校验**：每条补丁声明 `requires` 标记，上游改掉对应代码会在补丁自检里 MISS 并中断构建，而不是静默产出坏包。

### 3. 构建选项实测（Bun 1.4.6 canary）

| 选项 | 结果 | 结论 |
| --- | --- | --- |
| `minify: { whitespace, syntax }` | 128.5 MB | 采用 |
| `minify: true`（含 identifiers） | 124.6 MB | 放弃：`dsh-api-gateway` 用 `Function.prototype.toString` 取形参名做 RPC 绑定 |
| `bytecode: true` | 构建失败 | 放弃：上游有顶层 await，字节码编译器拒绝生成 |
| `trim`（`compile.trim`） | 最小包 153→87.8 MB，本项目 128.5 MB 不变 | 放弃：产物没有可裁部分 |
| `--aot` | 产物不含 Bun 命令行 | 放弃：`BUN_BE_BUN` 退出 70，子进程工具全失效 |

### 4. 已知限制

- 依赖 Bun 1.4.x 的实验特性，上游或 Bun 升级都可能让补丁失配。
- 冷启动比官方 Node 慢约 170 ms（见基准）。
- 平台覆盖按 `os`/`cpu` 分发，但只在 win32-x64 上做过人工验收。
- 这是测试向项目，不提供支持承诺。

</details>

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
