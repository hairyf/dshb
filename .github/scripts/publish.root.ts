// 发布主包 @dshb/dsh。
//
// 必须最后发：主包的 optionalDependencies 要能解析到已发布的平台包。
//
// 用独立目录 .release-root：上一步的 .release 里还留着 6 个平台包 tarball，
// 复用同一个目录会让通配符把它们再发一遍（第一个就撞 409）。
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const ROOT = process.cwd()
const RELEASE = join(ROOT, '.release-root')

/** 跑一条命令，失败即退出。 */
function run(args: string[], cwd = ROOT): void {
  const result = Bun.spawnSync(args, { cwd, stdout: 'inherit', stderr: 'inherit' })
  if ((result.exitCode ?? 1) !== 0) {
    console.error(`[publish] 失败: ${args.join(' ')}`)
    process.exit(1)
  }
}

rmSync(RELEASE, { recursive: true, force: true })
mkdirSync(RELEASE, { recursive: true })

run([
  'bun',
  'pm',
  'pack',
  '--destination',
  RELEASE,
  '--quiet',
])

const tarballs = readdirSync(RELEASE).filter(file => file.endsWith('.tgz'))
if (tarballs.length === 0) {
  console.error('[publish] 主包没有产出 tarball')
  process.exit(1)
}

for (const tarball of tarballs) {
  const path = join(RELEASE, tarball)
  if (!existsSync(path)) {
    console.error(`[publish] 找不到 ${path}`)
    process.exit(1)
  }
  console.log(`[publish] ${tarball}`)
  run([
    'npm',
    'publish',
    path,
    '--access',
    'public',
    '--provenance',
  ])
}
