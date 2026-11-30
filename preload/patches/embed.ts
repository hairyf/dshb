import type { LoadPatch } from '../utils/patch.ts'
// 补丁：原生扩展包（.node）
//
// Bun 支持把「静态字面量 require 的 .node」内嵌进单文件 exe：运行时释放到临时目录再 dlopen。
// 但这些包用动态拼接路径加载 .node，打包器看不到，产物里就会缺文件、运行时报 MODULE_NOT_FOUND。
// 这里把加载 .node 的那一层换成静态 require 字面量，让 Bun 把二进制收进产物。
//
// 两类目标：
//   entry     整个文件只负责加载绑定 —— 直接替换成 module.exports = require(<.node>)
//   targeted  文件还有别的导出 —— 只改写里面加载绑定的那段
//
// 伴生动态库（sharp 的 libvips-*.dll、node-pty 的 conpty.dll）：dlopen 时按 PATH 查找，
// 所以它们会被复制到 exe 同目录，并由 install-root.ts 把该目录加进 PATH。
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const requireFromRoot = createRequire(join(import.meta.dir, '..', '..', 'package.json'))
const PLATFORM = `${process.platform}-${process.arch}`

/** 解析一个包内文件到绝对路径；解析不到返回 undefined。 */
function resolveFile(specifier: string): string | undefined {
  try {
    return requireFromRoot.resolve(specifier)
  }
  catch {
    return undefined
  }
}

/** 包目录（不带结尾分隔符）；包不存在返回 undefined。 */
function packageDir(specifier: string): string | undefined {
  const manifest = resolveFile(`${specifier}/package.json`)
  return manifest === undefined
    ? undefined
    : dirname(manifest)
}

/** 在目录里找第一个匹配的文件。 */
function findIn(directory: string | undefined, pattern: RegExp): string | undefined {
  if (directory === undefined)
    return undefined
  try {
    const name = readdirSync(directory).find(entry => pattern.test(entry))
    return name === undefined
      ? undefined
      : join(directory, name)
  }
  catch {
    return undefined
  }
}

/** 一个原生包的内嵌方案。 */
interface EmbedTarget {
  readonly name: string
  /** 被改写的文件。 */
  readonly filter: RegExp
  /** 定位 .node；该平台没装二进制时返回 undefined。 */
  binary: () => string | undefined
  /** 需要随 exe 一起放在 PATH 上的伴生动态库。 */
  companions?: () => readonly string[]
  /** 生成替换源码；默认整文件替换成静态 require。 */
  render?: (code: string, binary: string) => string | undefined
}

/** node-pty 按名字加载多个绑定，改写它自己的加载函数而不是整个文件。 */
function renderNodePty(code: string): string | undefined {
  const dir = packageDir('node-pty')
  if (dir === undefined)
    return undefined
  const prebuilds = join(dir, 'prebuilds', PLATFORM)
  const binaries = ['conpty', 'conpty_console_list', 'pty']
    .map(name => [
      name,
      join(prebuilds, `${name}.node`),
    ] as const)
    .filter(([, path]) => existsSync(path))
  if (binaries.length === 0)
    return undefined
  const map = binaries.map(([name, path]) => `\t\t${JSON.stringify(name)}: ${JSON.stringify(path)},`).join('\n')
  const patched = code.replace(
    /function loadNativeModule\(name\) \{[\s\S]*?\n\}/,
    `function loadNativeModule(name) {
	const binaries = {
${map}
	};
	const target = binaries[name];
	if (target === void 0) throw new Error("Failed to load native module: " + name + ".node");
	return { dir: __dirname, module: require(target) };
}`,
  )
  return patched === code
    ? undefined
    : patched
}

const TARGETS: readonly EmbedTarget[] = [
  {
    // koffi 用 import.meta.dirname 拼出平台包路径再 require，打包器看不到这条路径。
    // 直接把「加载原生绑定」那一步换成静态 require，顺带修掉 Bun 下
    // native.version 读不到导致的 "Mismatched native Koffi modules"。
    name: 'koffi',
    filter: /koffi[\\/]src[\\/]koffi[\\/]index\\.(?:js|cjs)$/,
    binary: () =>
      resolveFile(`@koromix/koffi-${PLATFORM}/win32_x64/koffi.node`)
      ?? findIn(packageDir(`@koromix/koffi-${PLATFORM}`), /koffi\.node$/),
    render: (code, binary) => {
      // ESM 构建里 require 被 createRequire 包成 require2。
      const call = code.includes('var require2 = createRequire')
        ? 'require2'
        : 'require'
      const patched = code.replace(
        /var native = loadStatic\(pkg\) \?\? loadDynamic2?\([^;]*\);/,
        `var native = ${call}(${JSON.stringify(binary)});`,
      )
      return patched === code
        ? undefined
        : patched
    },
  },
  {
    // sharp 的平台包入口只做绑定加载；libvips 是伴生 DLL。
    name: 'sharp',
    filter: new RegExp(`@img[\\\\/]sharp-${PLATFORM}[\\\\/]index\\.cjs$`),
    binary: () => findIn(join(packageDir(`@img/sharp-${PLATFORM}`) ?? '', 'lib'), /^sharp-.*\.node$/),
    companions: () => {
      const lib = join(packageDir(`@img/sharp-${PLATFORM}`) ?? '', 'lib')
      try {
        return readdirSync(lib)
          .filter(entry => entry.endsWith('.dll') || entry.endsWith('.so') || entry.endsWith('.dylib'))
          .map(entry => join(lib, entry))
      }
      catch {
        return []
      }
    },
  },
  {
    // node-pty 的 utils.js 还有别的导出，只改写加载函数。
    name: 'node-pty',
    filter: /node-pty[\\/]lib[\\/]utils\.js$/,
    binary: () => resolveFile(`node-pty/prebuilds/${PLATFORM}/conpty.node`) ?? resolveFile(`node-pty/prebuilds/${PLATFORM}/pty.node`),
    companions: () => {
      // conpty.dll 在 prebuilds/<platform>/conpty/ 子目录里，需要递归找。
      const root = join(packageDir('node-pty') ?? '', 'prebuilds', PLATFORM)
      const found: string[] = []
      const stack = [root]
      while (stack.length > 0) {
        const current = stack.pop() as string
        try {
          for (const entry of readdirSync(current, { withFileTypes: true })) {
            const path = join(current, entry.name)
            if (entry.isDirectory())
              stack.push(path)
            else if (entry.name.endsWith('.dll'))
              found.push(path)
          }
        }
        catch {
          // 目录不存在就算了。
        }
      }
      return found
    },
    render: code => renderNodePty(code),
  },
  {
    // sherpa 的平台包未安装时没有二进制可内嵌。
    name: 'sherpa-onnx-node',
    filter: /sherpa-onnx-node[\\/]addon\.js$/,
    binary: () =>
      resolveFile(`sherpa-onnx-${process.platform === 'win32'
        ? 'win'
        : process.platform}-${process.arch}/sherpa-onnx.node`)
      ?? findIn(packageDir('sherpa-onnx-node'), /sherpa-onnx\.node$/),
  },
  {
    // node-addon-system 目前没有 win32 平台包。
    name: 'node-addon-system',
    filter: new RegExp(`@deepseek-ai[\\\\/]node-addon-system-${PLATFORM}[\\\\/].*\\.js$`),
    binary: () => resolveFile(`@deepseek-ai/node-addon-system-${PLATFORM}/index.node`),
  },
]

/** 把二进制存在的那几个目标转成补丁。 */
export const embedPatches: readonly LoadPatch[] = TARGETS.flatMap((target) => {
  const binary = target.binary()
  if (binary === undefined || !existsSync(binary))
    return []
  return [
    {
      name: `embed/${target.name}`,
      filter: target.filter,
      // 替换源码是 CJS（module.exports / require），只在打包时用；运行期按 ESM 解析会丢导出。
      buildOnly: true,
      apply: code => target.render?.(code, binary) ?? `module.exports = require(${JSON.stringify(binary)});`,
    },
  ]
})

/** 需要复制到 exe 同目录、并加进 PATH 的伴生动态库。 */
export const embedCompanions: readonly string[] = TARGETS.flatMap((target) => {
  if (target.binary() === undefined)
    return []
  return target.companions?.() ?? []
})
