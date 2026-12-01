import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
// 关键逻辑的冒烟测试：补丁匹配、清单内联、资源裁剪规则、命令行归一化、内置注册表。
// 全部与平台无关（涉及路径的地方按 path.sep 断言），可在 Windows / macOS / Linux 上跑。
import { afterAll, describe, expect, test } from 'bun:test'
import { LOAD_PATCH_GROUPS, RESOLVE_PATCHES, VIRTUAL_MODULES } from '../preload/patches/index.ts'
import { inlinePackageManifest } from '../preload/utils/manifest.ts'
import { applyPatchGroup } from '../preload/utils/patch.ts'
import { escapeRegExp, findFunctionRange, replaceFunction } from '../preload/utils/source.ts'
import { ARTIFACT_SUFFIXES, EMBED_STAGE_DIR, ENGINE_PACKAGE, FULL_COPY, isNeverEmbed, keep, keepPackage, NEVER_EMBED_PREFIXES, SCOPED_DIR, SCOPED_PREFIX, skipPackage } from '../scripts/assets.gen.ts'
import { directorySize, median } from '../scripts/benchmark.ts'
import { PLATFORM_TARGETS } from '../scripts/platforms.ts'

const scratch = mkdtempSync(join(tmpdir(), 'dshb-test-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

describe('source patching', () => {
  test('替换函数体时跳过字符串、模板串与注释里的花括号', () => {
    // 模板串插值里的花括号必须被扫描器跳过；用变量拼出来，避免源码里出现字面量插值。
    const interpolation = '$' + '{ { y: 1 }.y }'
    const code = [
      'function target() {',
      '  const a = "}";',
      `  const b = \`x${interpolation}}\`;`,
      '  // } 注释里的花括号',
      '  /* } 块注释 */',
      '  return 1;',
      '}',
      'function after() { return 2; }',
    ].join('\n')
    const range = findFunctionRange(code, 'target')
    expect(range).toBeDefined()
    const replaced = replaceFunction(code, 'target', 'function target() { return 42; }')
    expect(replaced).toContain('return 42;')
    expect(replaced).toContain('function after() { return 2; }')
    expect(replaced).not.toContain('const a')
  })

  test('找不到函数时返回 undefined 而不是抛错', () => {
    expect(findFunctionRange('const x = 1;', 'missing')).toBeUndefined()
    expect(replaceFunction('const x = 1;', 'missing', 'nope')).toBeUndefined()
  })

  test('转义正则元字符', () => {
    expect(new RegExp(`^${escapeRegExp('a.b(c)[d]')}$`).test('a.b(c)[d]')).toBe(true)
    expect(new RegExp(`^${escapeRegExp('a.b')}$`).test('axb')).toBe(false)
  })
})

describe('manifest inlining', () => {
  test('把 ../package.json 的 require 内联成对象字面量', () => {
    const packageDir = join(scratch, 'pkg-a')
    mkdirSync(join(packageDir, 'lib'), { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'pkg-a', version: '1.2.3' }))
    const source = 'const { version } = createRequire(import.meta.url)("../package.json");'
    const file = join(packageDir, 'lib', 'index.js')
    const patched = inlinePackageManifest(source, file)
    expect(patched).toBeDefined()
    expect(patched).toContain('"version":"1.2.3"')
    expect(patched).not.toContain('createRequire')
  })

  test('没有同级清单时不动源码', () => {
    const file = join(scratch, 'nowhere', 'lib', 'index.js')
    const source = 'const m = createRequire(import.meta.url)("../package.json");'
    expect(inlinePackageManifest(source, file)).toBeUndefined()
  })
})

describe('patch table', () => {
  test('必需补丁都在表里', () => {
    const names = new Set(LOAD_PATCH_GROUPS.flatMap(group => group.patches.map(patch => patch.name)))
    for (const required of [
      'internal-modules',
      'module-loader',
      'strip-types',
      'install-anchor',
      'typert-registry',
      'hmr-canonical-path',
      'package-json/runtime-version',
      'package-json/inline-manifest',
    ]) {
      expect(names.has(required)).toBe(true)
    }
    expect(RESOLVE_PATCHES.map(patch => patch.name)).toContain('addon-stub')
    expect(RESOLVE_PATCHES.map(patch => patch.name)).toContain('rrule-cjs')
  })

  test('宽 filter 不会遮蔽后面的窄 filter', () => {
    for (let later = 1; later < LOAD_PATCH_GROUPS.length; later += 1) {
      const group = LOAD_PATCH_GROUPS[later]
      if (group === undefined)
        continue
      for (let earlier = 0; earlier < later; earlier += 1) {
        const shadow = LOAD_PATCH_GROUPS[earlier]
        if (shadow === undefined)
          continue
        expect(group.filter.source.includes(shadow.filter.source)).toBe(false)
      }
    }
  })

  test('补丁能命中真实包路径（按当前平台分隔符）', () => {
    const byName = new Map(LOAD_PATCH_GROUPS.flatMap(group => group.patches.map(patch => [patch.name, patch] as const)))
    const path = (...parts: string[]) => ['', 'node_modules', ...parts].join(sep)
    expect(byName.get('internal-modules')?.filter.test(path('@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js'))).toBe(true)
    expect(byName.get('module-loader')?.filter.test(path('@deepseek-ai', 'cordis-plugin-loader', 'lib', 'index.js'))).toBe(true)
    expect(byName.get('strip-types')?.filter.test(path('@deepseek-ai', 'dsh-ptc-runtime-node', 'lib', 'index.js'))).toBe(true)
    expect(byName.get('hmr-canonical-path')?.filter.test(path('@deepseek-ai', 'dsh-hmr', 'lib', 'index.js'))).toBe(true)
    expect(byName.get('package-json/inline-manifest')?.filter.test(path('@deepseek-ai', 'dsh-llm', 'lib', 'index.js'))).toBe(true)
  })

  test('虚拟模块表覆盖 addon stub', () => {
    expect(Object.keys(VIRTUAL_MODULES)).toContain('node-addon-require-builtin')
    expect(VIRTUAL_MODULES['node-addon-require-builtin']).toContain('requireBuiltin')
  })

  test('分组应用会记录命中的补丁名', () => {
    const group = LOAD_PATCH_GROUPS.find(candidate =>
      candidate.patches.some(patch => patch.name === 'hmr-canonical-path'),
    )
    expect(group).toBeDefined()
    const code = 'function canonicalPath(filename) {\n\t\tconst parent = dirname(filename);\n\t\tif (parent === filename) throw error;\n}'
    const result = applyPatchGroup(group!, code, 'dsh-hmr')
    expect(result.applied).toContain('hmr-canonical-path')
    expect(result.code).toContain('return filename;')
  })
})

describe('asset pruning', () => {
  test('作用域前缀命中永不嵌入名单，裸包不受影响', () => {
    // 打包策略集中在 assets.gen.ts 顶部，这里锁住它们的语义。
    expect(SCOPED_DIR).toBe('@deepseek-ai')
    expect(SCOPED_PREFIX).toBe('@deepseek-ai/')
    expect(NEVER_EMBED_PREFIXES).toContain(SCOPED_PREFIX)
    expect(isNeverEmbed('@deepseek-ai/dsh-base')).toBe(true)
    expect(isNeverEmbed('@deepseek-ai/dsh-experimental-inspector')).toBe(true)
    // 裸包与其它作用域不在此列。
    expect(isNeverEmbed('yaml')).toBe(false)
    expect(isNeverEmbed('@other/pkg')).toBe(false)
    // 同名前缀但缺斜杠不算命中。
    expect(isNeverEmbed('@deepseek-ai')).toBe(false)
  })

  test('整包复制只剔运行期加载不到的产物', () => {
    for (const suffix of ARTIFACT_SUFFIXES) {
      expect(keep(['lib', `index.js${suffix}`], true)).toBe(false)
    }
    expect(keep(['lib', 'index.js'], true)).toBe(true)
    expect(keep(['README.md'], true)).toBe(true)
    expect(keep(['docs', 'guide', 'x.md'], true)).toBe(true)
    // 嵌套 node_modules 两边都不留：npm/bun 打包会丢掉它，留着只会让
    // dist 与 tarball 不一致（本地跑通、发布缺件）。
    expect(keep([
      'node_modules',
      'ajv',
      'lib',
      'index.js',
    ], true)).toBe(false)
    expect(keep(['lib', 'index.js'], true)).toBe(true)
  })

  test('保留运行期资源，丢弃源码', () => {
    expect(keep(['package.json'], false)).toBe(true)
    expect(keep(['cordis.patch.yml'], false)).toBe(true)
    expect(keep(['lib', 'client.js'], false)).toBe(true)
    expect(keep(['lib', 'client.pdf.js'], false)).toBe(true)
    expect(keep(['locale', 'en.json'], false)).toBe(true)
    expect(keep(['dist', 'assets', 'index.js'], false)).toBe(true)
    expect(keep(['src', 'index.ts'], false)).toBe(false)
    expect(keep(['lib', 'index.js'], false)).toBe(false)
    expect(keep(['lib', 'index.js.map'], false)).toBe(false)
    expect(keep(['README.i18n.yaml'], false)).toBe(false)
    expect(keep(['LICENSE'], false)).toBe(false)
  })

  test('只保留运行期会读的 Markdown', () => {
    // 技能正文与 inspector 的 issue 说明会被真实读取
    expect(keep(['assets', 'office', 'SKILL.md'], false)).toBe(true)
    expect(keep(['skills', 'dsh-doc', 'SKILL.md'], false)).toBe(true)
    expect(keep([
      'lib',
      'devtools',
      'models',
      'issues_manager',
      'descriptions',
      'arInsecureContext.md',
    ], false)).toBe(true)
    // 包根的 README 保留：dsh-doc 技能的第一步就是读它。
    expect(keep(['README.md'], false)).toBe(true)
    expect(keep(['README.zh.md'], false)).toBe(true)
    // 目录里的文档仍然剔除。
    expect(keep(['doc', 'usage.md'], false)).toBe(false)
    expect(keep(['docs', 'user', 'index.md'], false)).toBe(true)
    // 整包复制走同一套规则
    expect(keep(['assets', 'office', 'SKILL.md'], true)).toBe(true)
    expect(keep(['README.md'], true)).toBe(true)
  })

  test('整包复制的包不受扩展名限制', () => {
    expect(keep(['bin', 'dsoffice.exe'], true)).toBe(true)
    expect(keep(['program', 'libfoo.dll'], true)).toBe(true)
  })

  test('只保留当前平台的引擎包', () => {
    // 名字来自 platform 表：Linux 的引擎包带 libc 后缀，拼不出来。
    const target = PLATFORM_TARGETS.find(
      (entry: { os: string, cpu: string }) => entry.os === process.platform && entry.cpu === process.arch,
    )
    expect(target).toBeDefined()
    const expected = target?.engine.replace(/^@deepseek-ai\//, '') ?? ''
    expect(expected).not.toBe('')
    expect(ENGINE_PACKAGE).toBe(expected)
    expect(FULL_COPY.has(ENGINE_PACKAGE)).toBe(true)
    expect(skipPackage(ENGINE_PACKAGE)).toBe(false)
    expect(skipPackage('libreoffice-kit-wasm')).toBe(true)
    expect(skipPackage('dsh-session')).toBe(false)
  })

  test('只剩清单的包整包剔除，锚点包例外', () => {
    // 非锚点包：只剩清单没有意义（宿主 JS 已在 exe 内）。
    expect(keepPackage('some-unrelated-plugin', ['package.json'])).toBe(false)
    // 锚点包（dsh + bundle + bundle 引用的插件）必须保留：
    // profile 按包名解析它们，缺了 lib 就报 "cannot resolve profile bundle"。
    expect(keepPackage('dsh', ['package.json'])).toBe(true)
    expect(keepPackage('dsh-base', ['package.json'])).toBe(true)
    expect(keepPackage('dsh-session', ['package.json'])).toBe(true)
    // 空文件列表一律剔除，锚点也不例外。
    expect(keepPackage('dsh-session', [])).toBe(false)
    expect(keepPackage('dsh-session', ['package.json', 'cordis.patch.yml'])).toBe(true)
  })

  test('嵌入暂存目录的最后一段是 node_modules', () => {
    // compile.assets 只取路径最后一段，嵌入后落在 <exe 目录>/<最后一段>；
    // package-relative-url 垫片的第 2 级正是按 <exe 目录>/node_modules/<pkg>/ 拼。
    // 两边一旦不一致，嵌入的文件就再也找不到（读取静默失败）。
    expect(EMBED_STAGE_DIR.split(/[\\/]/).pop()).toBe('node_modules')
  })

  test('resources/ 整目录保留，扩展名不进白名单也要留', () => {
    // dsh-session-persistence-sqlite 用
    //   new URL(`../resources/sql/${name}.sql`, import.meta.url)
    // 读建表语句；.sql 不在 KEPT_EXTENSIONS 里，漏掉就会在插件启动时
    // 抛「SQL file ... cannot be read」。assets/ 与 skills/ 同理。
    expect(keep([
      'resources',
      'sql',
      'derived',
      'create-registry.sql',
    ], false)).toBe(true)
    expect(keep(['resources', 'anything.bin'], false)).toBe(true)
    expect(keep(['assets', 'diagnose.ps1'], false)).toBe(true)
    // 对照：普通包里的 .sql 仍然剔除，避免把构建脚本带进分发。
    expect(keep(['scripts', 'seed.sql'], false)).toBe(false)
  })
})

describe('benchmark helpers', () => {
  test('中位数：奇数取中间，偶数取两侧均值', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(median([7])).toBe(7)
  })

  test('中位数不接受空数组', () => {
    expect(() => median([])).toThrow()
  })

  test('目录体积递归求和，缺失目录返回 0', () => {
    const root = join(scratch, 'sized')
    mkdirSync(join(root, 'nested'), { recursive: true })
    writeFileSync(join(root, 'a.txt'), 'x'.repeat(100))
    writeFileSync(join(root, 'nested', 'b.txt'), 'y'.repeat(50))
    expect(directorySize(root)).toBe(150)
    expect(directorySize(join(scratch, 'missing'))).toBe(0)
  })
})

describe('generated registry', () => {
  test('内置插件注册表存在且可加载', async () => {
    const file = join(import.meta.dir, '..', 'preload', 'generated', 'builtin-plugins.ts')
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('BUILTIN_PLUGINS')
    const module = await import(file)
    const plugins = module.BUILTIN_PLUGINS as Record<string, () => Promise<unknown>>
    const specs = Object.keys(plugins)
    expect(specs.length).toBeGreaterThan(50)
    expect(specs).toContain('@deepseek-ai/dsh-web-app')
    // 除官方包外，项目自己装的第三方插件（如 dsh-neartoken）也会进注册表。
    for (const spec of specs) expect(spec.length).toBeGreaterThan(0)
    for (const factory of Object.values(plugins)) expect(typeof factory).toBe('function')
  })

  test('延迟依赖表覆盖上游用裸包名 require 的可选依赖', async () => {
    const file = join(import.meta.dir, '..', 'preload', 'generated', 'builtin-plugins.ts')
    const module = await import(file)
    const lazy = module.LAZY_MODULES as Record<string, () => unknown>
    expect(Object.keys(lazy)).toContain('node-pty')
    expect(Object.keys(lazy)).toContain('koffi')
    // 调用方是同步的 createRequire，加载函数必须同步返回模块本身而不是 Promise。
    for (const factory of Object.values(lazy)) expect(typeof factory).toBe('function')
  })
})
