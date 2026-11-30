import type { LoadPatch, LoadPatchGroup, ResolvePatch } from '../utils/patch.ts'
import { groupLoadPatches } from '../utils/patch.ts'
// 补丁汇总表。每个补丁的实现都在自己的文件里，这里只负责收集与排序。
// 运行期（preload/plugins.ts）与构建期（preload/build.ts）共用这张表。
import { ADDON_MODULE, addonStub, VIRTUAL_SOURCE } from './addon-stub.ts'
import { bundleResolve } from './bundle-resolve.ts'
import { embedPatches } from './embed.ts'
import { hmrCanonicalPath } from './hmr.ts'
import { installAnchor } from './install-anchor.ts'
import { internalModules } from './internal-modules.ts'
import { lazyRequire } from './lazy-require.ts'
import { moduleLoader } from './module-loader.ts'
import { nodePtyNative } from './node-pty.ts'
import { inlineManifest, runtimeVersion } from './package-json.ts'
import { packageRelativeUrl } from './package-relative-url.ts'
import { ptcBunRuntime } from './ptc-bun-runtime.ts'
import { ptcLaunch } from './ptc-launch.ts'
import { rruleCjsEntry } from './rrule.ts'
import { sandboxRunner } from './sandbox-runner.ts'
import { stripTypes } from './strip-types.ts'
import { subprocessRunner } from './subprocess-runner.ts'
import { typertRegistry } from './typert.ts'

/**
 * 源码改写补丁，顺序即优先级：Bun 只用第一个命中的 onLoad 钩子，
 * 所以 filter 越宽的补丁必须越靠后。inlineManifest 覆盖所有包的 lib，固定放最后。
 */
export const LOAD_PATCHES: readonly LoadPatch[] = [
  ...embedPatches,
  bundleResolve,
  packageRelativeUrl,
  internalModules,
  lazyRequire,
  runtimeVersion,
  moduleLoader,
  stripTypes,
  installAnchor,
  typertRegistry,
  hmrCanonicalPath,
  // ptc-bun-runtime 必须排在 ptc-launch 之前：两者的 filter 都匹配
  // dsh-ptc-runtime-node/lib/index.js，而 Bun 只用第一个命中的 onLoad。
  ptcBunRuntime,
  ptcLaunch,
  sandboxRunner,
  subprocessRunner,
  nodePtyNative,
  inlineManifest,
]

/** 裸模块名重定向补丁。 */
export const RESOLVE_PATCHES: readonly ResolvePatch[] = [addonStub, rruleCjsEntry]

/** 虚拟模块源码表；key 是模块标识。 */
export const VIRTUAL_MODULES: Readonly<Record<string, string>> = { [ADDON_MODULE]: VIRTUAL_SOURCE }

/** 分组后的补丁表，供 onLoad 注册。 */
export const LOAD_PATCH_GROUPS: readonly LoadPatchGroup[] = groupLoadPatches(LOAD_PATCHES)
