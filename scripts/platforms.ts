// 平台包清单：npm 上按 os/cpu 分发，主包用 optionalDependencies 引用。
//
// 命名与 @deepseek-ai/libreoffice-kit 一致：win32 / darwin / linux。
// 不支持 musl（上游没有 musl 版 libreoffice 引擎，dsh 的 office 能力会缺失）。

/** 一个平台分发包的描述。 */
export interface PlatformTarget {
  /** 包名后缀，例如 win32-x64。 */
  readonly slug: string
  /** npm 的 os 字段。 */
  readonly os: 'win32' | 'darwin' | 'linux'
  /** npm 的 cpu 字段。 */
  readonly cpu: 'x64' | 'arm64'
  /** Bun 编译目标。 */
  readonly bunTarget: string
  /** 编译产物文件名（Windows 带 .exe）。 */
  readonly binary: string
  /** 上游 libreoffice 引擎包名。 */
  readonly engine: string
}

/** 全部支持的平台。顺序即发布顺序。 */
export const PLATFORM_TARGETS: readonly PlatformTarget[] = [
  {
    slug: 'linux-x64',
    os: 'linux',
    cpu: 'x64',
    bunTarget: 'bun-linux-x64',
    binary: 'dsh',
    engine: '@deepseek-ai/libreoffice-kit-linux-x64-glibc',
  },
  {
    slug: 'linux-arm64',
    os: 'linux',
    cpu: 'arm64',
    bunTarget: 'bun-linux-arm64',
    binary: 'dsh',
    engine: '@deepseek-ai/libreoffice-kit-linux-arm64-glibc',
  },
  {
    slug: 'win32-x64',
    os: 'win32',
    cpu: 'x64',
    bunTarget: 'bun-windows-x64',
    binary: 'dsh.exe',
    engine: '@deepseek-ai/libreoffice-kit-win32-x64',
  },
  {
    slug: 'win32-arm64',
    os: 'win32',
    cpu: 'arm64',
    bunTarget: 'bun-windows-arm64',
    binary: 'dsh.exe',
    engine: '@deepseek-ai/libreoffice-kit-win32-arm64',
  },
  {
    slug: 'darwin-x64',
    os: 'darwin',
    cpu: 'x64',
    bunTarget: 'bun-darwin-x64',
    binary: 'dsh',
    engine: '@deepseek-ai/libreoffice-kit-darwin-x64',
  },
  {
    slug: 'darwin-arm64',
    os: 'darwin',
    cpu: 'arm64',
    bunTarget: 'bun-darwin-arm64',
    binary: 'dsh',
    engine: '@deepseek-ai/libreoffice-kit-darwin-arm64',
  },
]

/**
 * 平台包里运行期资源目录名。
 *
 * npm/bun 打包时无条件排除任何名为 node_modules 的目录，即使 files 字段显式
 * 写了也打不进去。所以发布包里改名 runtime，运行期由 preload/install.ts 识别。
 */
export const RUNTIME_DIR = 'vendor'

/** 主包名。 */
export const ROOT_PACKAGE = '@dshb/dsh'

/** 平台包的作用域名。 */
export const PLATFORM_SCOPE = '@dshb'

/** 某个平台的目标包名。 */
export function platformPackageName(target: PlatformTarget): string {
  return `${PLATFORM_SCOPE}/${target.slug}`
}

/** 当前运行平台对应的目标；不支持的平台返回 undefined。 */
export function currentTarget(): PlatformTarget | undefined {
  return PLATFORM_TARGETS.find(t => t.os === process.platform && t.cpu === process.arch)
}
