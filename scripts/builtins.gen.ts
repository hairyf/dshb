import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
// 构建期生成 preload/builtin-plugins.generated.ts：
// 扫描官方 profile 模板与 agent preset 里出现的全部插件名，生成 "名称 -> 动态 import" 注册表，
// 使编译后的单文件 exe 能从自身模块图加载插件，而不是从磁盘 node_modules 解析。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { loadProfile, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { count, ok, step, warn } from './report.ts'

const root = join(import.meta.dir, '..')
export const INSTALL_ANCHOR = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
const GENERATED = join(import.meta.dir, '..', 'preload', 'generated', 'builtin-plugins.ts')
/** 扫描用的隔离 DSH_HOME，避免污染用户真实 profile。 */
const SCAN_HOME = join(root, '.temp', 'dsh-home')

/** 递归收集补丁树里出现的插件名（insert 行、group 的 config 子行、include 的 initial 行）。 */
function collectNames(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNames(item, into)
    return
  }
  if (value === null || typeof value !== 'object')
    return
  const row = value as Record<string, unknown>
  if (typeof row.name === 'string' && !row.name.startsWith('cordis:'))
    into.add(row.name)
  for (const key of [
    'insert',
    'config',
    'initial',
    'patches',
  ]) {
    if (key in row)
      collectNames(row[key], into)
  }
}

const specs = new Set<string>()

for (const profileName of Object.keys(PROFILE_TEMPLATES)) {
  try {
    const profile = loadProfile('dsh', profileName, INSTALL_ANCHOR, SCAN_HOME)
    const patches = readProfilePatches('dsh', {
      name: profileName,
      dir: profile.dir,
      patchPath: profile.patchPath,
      installAnchor: INSTALL_ANCHOR,
      cwd: root,
      home: SCAN_HOME,
      startedBundles: profile.layers.map(layer => layer.packageName),
      overlayPaths: [],
      telemetryDisabledEnv: undefined,
    }, profile)
    collectNames(patches as PatchOptions[], specs)
  }
  catch (error) {
    console.warn(`[gen-builtins] profile ${profileName} 扫描失败: ${String(error)}`)
  }
}

// 所有随包分发的 bundle：用户可以在 profile 里启用任意一个（如终端、PTC），
// 这些插件名不在官方 profile 模板里，但必须能打进 exe，否则运行时解析不到。
const bundlesDir = join(root, 'node_modules', '@deepseek-ai')
for (const entry of readdirSync(bundlesDir, { withFileTypes: true })) {
  if (!entry.isDirectory())
    continue
  const patchFile = join(bundlesDir, entry.name, 'cordis.patch.yml')
  if (!existsSync(patchFile))
    continue
  // 补丁文件里含 `!!js` 自定义标签，整份解析会失败；直接抓 name: 行即可。
  const text = readFileSync(patchFile, 'utf8')
  for (const match of text.matchAll(/name:\s*['"]?(@deepseek-ai\/[^\s'"#]+)['"]?/g)) {
    const spec = match[1]
    if (spec !== undefined)
      specs.add(spec)
  }
}

// agent preset 补丁文件里的插件名（preset 在运行时才组合，不在 profile 补丁里）。
const presetDirs = readdirSync(join(root, 'node_modules', '@deepseek-ai'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => join(root, 'node_modules', '@deepseek-ai', entry.name, 'presets'))
  .filter(dir => existsSync(dir))
for (const dir of presetDirs) {
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.yml') && !file.endsWith('.yaml'))
      continue
    const text = readFileSync(join(dir, file), 'utf8')
    for (const match of text.matchAll(/name:\s*['"]?(@deepseek-ai\/[^\s'"]+)['"]?/g)) {
      const spec = match[1]
      if (spec !== undefined)
        specs.add(spec)
    }
  }
}

// 项目自己安装的插件（dependencies / devDependencies 里的非 @deepseek-ai 包）。
// 编译产物里从磁盘加载的模块无法解析裸包名，第三方插件必须打进 exe 才能加载，
// 否则 profile 里装了也会报 "Cannot find package ..."。
const projectManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}
for (const name of [
  ...Object.keys(projectManifest.dependencies ?? {}),
  ...Object.keys(projectManifest.devDependencies ?? {}),
]) {
  // 只收真正能当插件加载的包：跳过作用域内的类型包与构建工具。
  if (name.startsWith('@deepseek-ai/') || name.startsWith('@types/') || name === 'typescript' || name === 'eslint' || name.startsWith('@antfu/') || name === 'bumpp')
    continue
  specs.add(name)
}

// 打包器与运行期直接依赖的入口，不在补丁里出现。
for (const extra of [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-web-app/startup',
  '@deepseek-ai/dsh-web',
  '@deepseek-ai/cordis-plugin-timer',
]) specs.add(extra)

// 目录选择器按运行环境在 native / browse 之间二选一，两个后端都由 loader 按名字创建，
// 名字不在任何补丁文件里。从上游的常量表里抓，避免漏掉某一个分支。
const pickerAuto = join(bundlesDir, 'dsh-host-directory-picker-auto', 'lib', 'index.js')
if (existsSync(pickerAuto)) {
  const source = readFileSync(pickerAuto, 'utf8')
  for (const match of source.matchAll(/:\s*"(@deepseek-ai\/dsh-[^"]*directory-picker[^"]*)"/g)) {
    const spec = match[1]
    if (spec !== undefined)
      specs.add(spec)
  }
}

// 各包导出的 ./typert 宿主面产物：typert-loader 会逐个动态 import，必须一并打进 exe。
// 并非每个包都导出 ./typert，解析失败属正常情况，不计入缺失告警。
const typertSpecs = new Set<string>()
for (const spec of [...specs]) {
  typertSpecs.add(`${spec.split('/').slice(0, 2).join('/')}/typert`)
}

/**
 * 平台专属包：清单里声明了 os/cpu 限制的包只在对应平台安装。
 * 生成的注册表要跨平台一致（CI 在三个平台都跑 typecheck），
 * 所以这里按**声明**过滤，而不是按「本机能否解析」——
 * 后者会让 Windows 上生成的表带上 dsh-cua-windows，macOS 上 typecheck 就找不到模块。
 */
function platformExcluded(spec: string): boolean {
  const packageName = spec.startsWith('@')
    ? spec.split('/').slice(0, 2).join('/')
    : (spec.split('/')[0] ?? spec)
  const manifestPath = join(root, 'node_modules', ...packageName.split('/'), 'package.json')
  if (!existsSync(manifestPath))
    return false
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { os?: string[], cpu?: string[] }
    if (Array.isArray(manifest.os) && manifest.os.length > 0 && !manifest.os.includes(process.platform))
      return true
    if (Array.isArray(manifest.cpu) && manifest.cpu.length > 0 && !manifest.cpu.includes(process.arch))
      return true
  }
  catch {}
  return false
}

const resolveFrom = createRequire(INSTALL_ANCHOR)
const resolvable: string[] = []
const missing: string[] = []
for (const spec of [...specs].sort()) {
  if (platformExcluded(spec)) {
    missing.push(`${spec}（平台专属，已跳过）`)
    continue
  }
  try {
    resolveFrom.resolve(spec)
    resolvable.push(spec)
  }
  catch {
    missing.push(spec)
  }
}
for (const spec of [...typertSpecs].sort()) {
  try {
    resolveFrom.resolve(spec)
    resolvable.push(spec)
  }
  catch {
    // 该包没有 ./typert 导出。
  }
}
resolvable.sort()
if (missing.length > 0) {
  warn(`Skipped ${count(missing.length)} unresolved plugin${missing.length === 1
    ? ''
    : 's'}: ${missing.join(', ')}`)
}

// 延迟加载的可选依赖：上游用 createRequire(import.meta.url)(裸包名) 加载它们，
// 编译产物里解析不到，必须一并打进 exe 并在启动时预求值（见 preload/patches/lazy-require.ts）。
const LAZY_SPECS = [
  'node-pty',
  'sharp',
  'koffi',
  '@xterm/headless',
  '@xterm/addon-serialize',
]
const lazyResolvable: string[] = []
for (const spec of LAZY_SPECS) {
  try {
    resolveFrom.resolve(spec)
    lazyResolvable.push(spec)
  }
  catch {
    // 该平台没装就跳过。
  }
}

mkdirSync(join(root, '.temp'), { recursive: true })
const lines = [
  '// 由 scripts/builtins.gen.ts 生成，请勿手工编辑。',
  '// 由 scripts/builtins.gen.ts 生成，请勿手工编辑。',
  '// 编译产物用这张表把插件名解析到打包进 exe 的模块，保证与宿主共享同一模块实例。',
  'export const BUILTIN_PLUGINS: Record<string, () => Promise<unknown>> = {',
  ...resolvable.map(spec => `  ${JSON.stringify(spec)}: () => import(${JSON.stringify(spec)}),`),
  '};',
  '',
  '// 上游用 createRequire 裸包名加载的可选依赖；由 lazy-require 补丁按需求值兜底。',
  '// 用同步 require 而不是动态 import：调用方是同步的 createRequire，拿不到 Promise。',
  'export const LAZY_MODULES: Record<string, () => unknown> = {',
  ...lazyResolvable.map(spec => `  ${JSON.stringify(spec)}: () => require(${JSON.stringify(spec)}),`),
  '};',
  '',
]
writeFileSync(GENERATED, lines.join('\n'), 'utf8')
step('Builtin Registry', 'registry')
ok(`Wrote ${count(resolvable.length)} builtin plugins & ${count(lazyResolvable.length)} lazy deps -> ${relative(root, GENERATED)}`)
