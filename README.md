# dshb

[![npm version][npm-version-src]][npm-version-href]
[![npm downloads][npm-downloads-src]][npm-downloads-href]
[![License][license-src]][license-href]
[![CI][ci-src]][ci-href]

⚓ 将 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 运行在 [Bun](https://bun.sh)（JavaScriptCore）上，并打包为单可执行文件的运行时。

## Why?

上游 `dsh` 需要 Node.js 与 800 MB+ 的 `node_modules`。`dshb` 把它压成一个可执行文件加一份资源目录：

- **零环境依赖**：目标机器无需安装 Node 或 Bun。唯一例外是 `dsh plugin`——它和官方 CLI 一样把参数转发给 `pnpm`，所以需要 `pnpm` 在 PATH 上，或在 profile 里配置 `pnpmCommand`。
- **稳态更快**：二次启动、内存与并发吞吐全面优于官方 Node 运行时，磁盘占用约为其一半。

## Features

- 🚀 **单文件分发**：宿主 CLI 与全部 328 个插件打入单一可执行文件，磁盘只留必须按真实路径读取的资源
- 🧭 **参数原样透传**：`dshb web --port 3085` 等价于 `dsh web --port 3085`
- 🙅 **子进程免 Node**：以 `BUN_BE_BUN=1` 复用 `dsh.exe` 自身执行子进程脚本（PTC worker、sandbox runner）
- 👜 **跨平台预编译**：按 `os`/`cpu` 分发 `@dshb/<slug>` 平台包，`npx @dshb/dsh` 开箱即用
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
npm i -g @dshb/dsh && dshb web            # 全局安装（dsh 命令同样可用）
bun index.ts web --port 3085              # 源码模式
```

`dshb` 与 `dsh` 都指向 `bin/dshb.mjs`：它按 `process.platform`/`process.arch` 找到 `@dshb/<slug>` 里的二进制并 exec。

### 构建

`bun run build` 分五步：

1. **平台清单** — 生成 `packages/<slug>/package.json` 与主包 `optionalDependencies`
2. **内置插件注册表** — 把全部插件写成 `preload/generated/builtin-plugins.ts`
3. **磁盘资源** — 复制到仓库根 `dist/node_modules`
4. **编译可执行文件** — 打包 JS、嵌入可嵌入资源，另用 metafile 裁掉已内联的重复文件
5. **移入平台包** — `dist/` 移到 `packages/<slug>/dist/`，仓库根不留产物

产出合计 **487 MB / 11501 文件**（下载 `179 MB`）：

| 路径 | 内容 | 体积 |
| --- | --- | ---: |
| `dist/dsh.exe`（POSIX 为 `dist/dsh`） | 宿主程序（Bun 运行时 + 打包 JS） | 129 MB |
| `dist/vendor/**` | 依赖包：LibreOffice 引擎 192 MB、文档 9.6 MB、源码 31 MB、原生模块等 | 341 MB |
| `dist/*.dll` | sharp 的 libvips 伴生库 | 18 MB |

> 资源目录名为 `vendor`：npm/bun 打包会无条件丢弃名为 `node_modules` 的目录，`files` 里写了也没用。可执行文件启动时会在自身目录建一个同名链接指向 `vendor`，见[实现要点](#实现要点)。

## Environment Variables

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_BUN_DEBUG` | 未设置 | 打印裸包名解析轨迹、子进程解析结果与 runner stderr |
| `DSH_BUN_INSTALL_ROOT` | 自动探测 | 覆盖安装根目录（默认 exe 同级 `vendor/`） |
| `BUN_BE_BUN` | 未设置 | 各 spawn 点显式注入，使 `dsh.exe` 以 Bun 身份执行脚本 |

产物的两个 Bun 专属自动加载被显式关闭：不读当前目录的 `bunfig.toml`（否则任何项目的 `preload` 都能注入我们的进程）、也不读当前目录的 `.env`。官方 `dsh` 跑在 Node 上，两件事都不做。

## Benchmark

同机、同一测量脚本（`bun run benchmark`），官方用 Node v24.21.0 跑 `@deepseek-ai/dsh`：

三次取样（同机，取中位数）：

| 指标 | dshb | 官方 Node | 差异 |
| --- | ---: | ---: | --- |
| 冷启动 `--version` | 262 ms | **102 ms** | 慢 160 ms |
| 冷启动 `--help` | 256 ms | **107 ms** | 慢 149 ms |
| 首次启动到 HTTP 200（含建 profile） | 4.9 s | **4.5 s** | 慢 0.4 s |
| 二次启动到 HTTP 200 | **1.4 s** | 1.8 s | 快 22% |
| 空闲常驻内存 | **228 MB** | 299 MB | 少 24% |
| 并发吞吐（200 并发） | **1522 req/s** | 1198 req/s | 高 27% |
| 分发体积 | **487 / 179 MB** | 832 MB + Node 运行时 | — |

> 首次启动的波动很大（本机实测 3.6–5.0 s，取决于磁盘与首建 profile），其余指标同机重复测量误差在 ±5% 内。

**冷启动为什么慢**：单文件编译把 328 个插件并进一个 15.7 MB 的 bundle，JSC 每次启动都要解析它；Node 则按需 `mmap` 真正 import 的那几个文件。实测把插件注册表换成空壳后，同一个 exe 的 `--version` 只要 **63 ms**。让插件改从磁盘加载能达到同样的数字，但需要补 57 个依赖包共 50.4 MB——用 50 MB 换 190 ms 不划算，因此保持现状。

> 这条差距会随「单文件」这个前提消失而消失：一旦允许把插件目录散落磁盘，冷启动立刻追平甚至反超。

### 试过但用不了的构建选项

数值不重要，结论重要——避免重复测量。

| 选项 | 结果 | 放弃原因 |
| --- | --- | --- |
| `--aot` | 冷启动 24 ms | 产物不再包含 Bun 命令行，`BUN_BE_BUN` 退出 70，全部子进程工具失效 |
| `--bytecode` | 文档称快 2–4 倍 | 不支持顶层 await；删掉死分支后仍生成失败，且产物涨到 174 MB、启动即报错 |
| `--splitting` | 文档称可代码分割 | 空操作：产物、chunk 数、文件数都不变 |
| `--trim` | 106 MB | 移除 Bun 命令行 → `BUN_BE_BUN` 失效；放开 `allow:["run"]` 后反弹到 151 MB |
| `minify.identifiers` | 体积更小 | `dsh-api-gateway` 用 `Function.prototype.toString` 提取形参名做 RPC 绑定，改名即失效 |
| `compile.jitPolicy` | 247 → 230 ms | 落在噪声里，且交互后必须调回默认值，收益随即消失 |

## 实现要点

<details>
<summary>实现要点</summary>

### 1. `vendor` 与 `node_modules`

资源目录只能叫 `vendor`，但 Node 的解析链只认 `node_modules`。名字不对时三条链路会一起落空，而且全是静默的：

| 调用点 | 失败表现 |
| --- | --- |
| `createRequire().resolve()` | `Cannot find module` |
| cordis loader 的 `resolveSync()` | 抛错被 catch，该行被跳过 |
| `dsh-client-modules` 的 `locatePkgJson()` | 返回 `undefined` |

合起来就是：服务器照常回 200、页面里也有 `__DSH_BOOT__`，但 `entries` 是空数组——浏览器一个模块都不加载，页面 3387 B 而不是 46862 B，stderr 一个错都没有。

所以**二进制每次启动都在自身目录建一个 `node_modules` 链接指向 `vendor`**（Windows 用 junction，POSIX 用符号链接；每次重建，只删同名链接）。发布物里依旧只有 `vendor`。

### 2. 什么进 exe，什么留在磁盘

- **进 exe**：全部 JS 逻辑（宿主 + 328 个插件）。`import.meta.url` 在编译产物里指向虚拟根 `B:/~BUN`，从磁盘加载会导致插件与宿主各持一份 `@deepseek-ai/cordis`，服务注册直接崩。
- **留磁盘**：`@deepseek-ai/*` 整包保留——文档、包根 `README.md`、`src/` 与 `.ts` 源码全在。`dsh-doc` 技能的查找顺序就是「先读 README，再读源码」，而 AI 用的 `pwsh`、`bash`、`grep` 都是真实进程，读不到 exe 里的虚拟文件。
- **已内联的 `lib/*.js` 会删掉**：编译期 metafile 明确列出哪些文件进了 bundle（432 个 / 13.6 MB），它们在磁盘上是逐字节的重复。判定依据是 metafile 而不是「lib 一律算数」，子进程闭包里的包一律不动——真实进程按绝对路径 import 它们。
- **嵌入暂存区当前为空**：`compile.assets` 机制保留（`preload/virtual-stream.ts` 为虚拟路径补 `createReadStream`），但按上述策略已没有需要嵌入的文件。

这条策略是从三次事故里换来的：按扩展名挑拣时，`docs/` 被剪掉导致 `dsh-doc` 找不到资料、包根 `README.md` 被剪掉导致技能第一步落空、`lib/devtools` 被剪掉导致 inspector 面板资源全 404——三次构建与测试都是绿的。

### 3. 补丁层

- **单表复用**：`preload/patches/index.ts` 的声明顺序即优先级（宽 filter 置底），同一张表用于源码（`Bun.plugin`）、构建（`Bun.build`）与磁盘文件预处理。
- **幂等**：补丁可能对同一文件应用多次，注入的辅助声明必须去重——否则文件被独立加载时报 `has already been declared`（打包时因模块作用域隔离看不出来）。
- **子进程**：`BUN_BE_BUN=1` **只注入子进程**，设到主进程会改变写文件语义，profile 写入直接 `EPERM`。
- **原生模块路径**：`node-pty` 由 node-gyp-build 在安装时把绝对路径写死进 `lib/utils.js`，发布后必然报 `error code: 126`；改为按 `__DSH_INSTALL_ROOT__` 定位 `prebuilds/<platform>/`。

### 4. 构建期强校验

| 校验 | 失败表现 |
| --- | --- |
| 补丁匹配（`scripts/checks.ts`） | 上游改语句形状 → `MISS`，构建中止 |
| 成品关键路径（8 条） | 文档、`src/bin.ts`、`README.md`、清单、`rg.exe`、`sherpa-onnx.node`、`node-pty` 原生模块、inspector devtools 缺一个即中止 |
| 引擎体积 | 引擎包不存在或小于 50 MB 即中止（Linux 的包名带 libc 后缀，靠拼字符串必错） |
| 发布清单 | `bun pm pack --dry-run` 与实际 `dist/` 逐文件比对，多一个少一个都中止 |

最后一项针对的是一类特殊问题：本地跑的是 `dist/`，用户装的是 tarball，两者不一致时**所有测试都还是绿的**。已经踩过一次——`dsh-app-boot` 自带的 `node_modules/ajv` 在 `dist/` 里，却被 `npm pack` 无条件丢弃。

</details>

## 已验证功能

以下能力均在编译产物上实测通过：

| 模块 | 验证内容 |
| --- | --- |
| **Profile** | 内置 `web`、`headless` 的 `--dump-config` 退出 0 且无 bundle 解析失败；`dsh headless --help` 退出 0、stderr 空；`tui`/`rescue` 不随包发布，报 `profile "tui" does not exist`，与源码模式逐字一致 |
| **CLI** | `--version` / `--help` / `plugin --help` / `--dump-config-schema` 与源码模式一致 |
| **Web UI** | token 交换 303、首页 200（46 KB）、`entries` 非空、客户端模块 200 |
| **终端** | `node-pty` 真实 PTY 会话可用 |
| **命令执行** | `pwsh` 在 Windows ACL 沙箱内正常执行 |
| **PTC 代码执行** | `run_code` 成功执行 TypeScript 程序 |
| **Office** | `docx` → `PDF` → `PNG` 转换及中文渲染正常 |
| **发布产物** | tarball 解压后直接运行：`--version`、Web 启动、页面与客户端模块均正常 |

## 已知限制

- **冷启动慢于 Node**：256 ms vs 102 ms，源于单文件要解析 15.7 MB JS；稳态反超（见 [Benchmark](#benchmark)）。
- **不能用 AOT / 字节码**：两者都会移除或破坏 `BUN_BE_BUN`，使全部子进程工具失效。
- **不支持 HMR**：JSC 没有可替换的 ESM 模块缓存，插件降级为仅加载不监听。
- **平台差异**：不分发 `libreoffice-kit-wasm`（用当前平台原生引擎）；Windows 无 `node-addon-system` 平台包；不支持 musl。
- **macOS 未签名公证**：首次运行触发 Gatekeeper（「右键 → 打开」或 `xattr -d com.apple.quarantine`）。自行签名需带 `com.apple.security.cs.allow-jit`，否则 JIT 被拒、`dsh` 起不来。

## Development

```bash
bun install            # 安装依赖
bun run build          # 构建到 packages/<slug>/dist/
bun test               # 单元 + 端到端（需先 build）
bun run lint           # ESLint
bun run typecheck      # bun check
bun run benchmark      # 性能基线（需先 build）
bun run check:patches  # 补丁匹配自检
```

升级上游 `dsh` 后先跑 `check:patches`：出现 `MISS`（命中 0 次）或 `SHADOW`（钩子被覆盖）时需要同步调整补丁。`bun run build` 内置同一自检，失败会直接中止。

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
