// 发布平台包：整理 artifact → 打包 → 交给 npm publish。
//
// 为什么用 bun pm pack 而不是 bun publish：bun pm pack 会把 workspace:* 解析成
// 实际版本号，而 Trusted Publisher 需要 npm publish --provenance（bun publish
// 目前不支持 --provenance）。
//
// 为什么要跳过已发布的版本：重跑 workflow 时平台包可能已经在 registry 上，
// npm 没有 --tolerate-republish 这个 CLI 选项，只能自己判断。
//
// 关于 staged publishing：若 npmjs.com 上启用了它，npm publish 会把版本送进
// 暂存区（需人工 npm stage approve 才正式上线）；未启用时就是直接发布。
// 两种配置都用同一条命令，行为由账号设置决定。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import process from 'node:process'

const ROOT = process.cwd()
const PACKAGES = join(ROOT, 'packages')
const RELEASE = join(ROOT, '.release')
/** 压缩后至少这么大；过小说明 dist/ 没打进去。 */
const MIN_TARBALL_BYTES = 10_000_000

/** 跑一条命令，失败即退出。 */
function run(args: string[], cwd = ROOT): void {
  const result = Bun.spawnSync(args, { cwd, stdout: 'inherit', stderr: 'inherit' })
  if ((result.exitCode ?? 1) !== 0) {
    console.error(`[publish] 失败: ${args.join(' ')}`)
    process.exit(1)
  }
}

/** 读包清单。 */
function manifestOf(dir: string): { name: string, version: string } {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    name: string
    version: string
  }
}

/** 该版本是否已在 registry 上。 */
function alreadyPublished(name: string, version: string): boolean {
  const result = Bun.spawnSync([
    'npm',
    'view',
    `${name}@${version}`,
    'version',
  ], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  return (result.exitCode ?? 1) === 0
}

if (!existsSync(PACKAGES)) {
  console.error('[publish] 缺少 packages/，先运行 bun run build')
  process.exit(1)
}

// download-artifact 把每个 artifact 解到 packages/pkg-<slug>/。
// 目标目录可能已存在（仓库里提交了 packages/<slug>/package.json），
// 直接 rename 会变成 packages/<slug>/pkg-<slug>/，所以先删后移。
for (const entry of readdirSync(PACKAGES, { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith('pkg-'))
    continue
  const slug = entry.name.slice('pkg-'.length)
  const target = join(PACKAGES, slug)
  rmSync(target, { recursive: true, force: true })
  renameSync(join(PACKAGES, entry.name), target)
}

const slugs = readdirSync(PACKAGES, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort()

if (slugs.length === 0) {
  console.error('[publish] packages/ 下没有平台包')
  process.exit(1)
}

// 先校验：任何一个平台包缺 dist/ 或二进制都要在打包前失败，
// 而不是发一个只有 package.json 的空包出去。
for (const slug of slugs) {
  const dir = join(PACKAGES, slug)
  const dist = join(dir, 'dist')
  if (!existsSync(dist)) {
    console.error(`[publish] 缺少 ${dist}`)
    process.exit(1)
  }
  const binary = readdirSync(dist).find(name => name === 'dsh' || name === 'dsh.exe')
  if (binary === undefined) {
    console.error(`[publish] ${dist} 里没有二进制`)
    process.exit(1)
  }
}

rmSync(RELEASE, { recursive: true, force: true })
mkdirSync(RELEASE, { recursive: true })

for (const slug of slugs) {
  const dir = join(PACKAGES, slug)
  console.log(`[publish] pack @dshb/${slug}`)
  run([
    'bun',
    'pm',
    'pack',
    '--destination',
    RELEASE,
    '--quiet',
  ], dir)
}

for (const file of readdirSync(RELEASE)) {
  if (!file.endsWith('.tgz'))
    continue
  const size = statSync(join(RELEASE, file)).size
  if (size < MIN_TARBALL_BYTES) {
    console.error(`[publish] tarball 过小（${size} 字节）: ${file}`)
    process.exit(1)
  }
}

for (const slug of slugs) {
  const dir = join(PACKAGES, slug)
  const { name, version } = manifestOf(dir)
  if (alreadyPublished(name, version)) {
    console.log(`[publish] ${name}@${version} 已发布，跳过`)
    continue
  }
  const tarball = readdirSync(RELEASE).find(file => file.includes(slug) && file.endsWith('.tgz'))
  if (tarball === undefined) {
    console.error(`[publish] 找不到 ${slug} 的 tarball`)
    process.exit(1)
  }
  console.log(`[publish] ${name}@${version}`)
  run([
    'npm',
    'publish',
    join(RELEASE, tarball),
    '--access',
    'public',
    '--provenance',
  ])
}

void basename
