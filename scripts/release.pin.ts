// 发布前把主包 optionalDependencies 的 workspace:* 换成实际版本号。
//
// npm 不认识 workspace:*（那是 pnpm 的协议），原样发出去用户装主包时
// optionalDependencies 解析不到平台包。CI 在 npm publish 之前跑一次本脚本。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { PLATFORM_TARGETS, platformPackageName } from './platforms.ts'

const ROOT = join(import.meta.dir, '..')
const MANIFEST = join(ROOT, 'package.json')

if (import.meta.main) {
  const pkg = JSON.parse(readFileSync(MANIFEST, 'utf8')) as {
    version?: string
    optionalDependencies?: Record<string, string>
  }
  const version = pkg.version
  if (typeof version !== 'string' || version.length === 0) {
    console.error('[release] package.json 缺少 version')
    process.exit(1)
  }

  const deps = pkg.optionalDependencies ?? {}
  const expected = PLATFORM_TARGETS.map(platformPackageName)
  const missing = expected.filter(name => deps[name] === undefined)
  if (missing.length > 0) {
    console.error(`[release] optionalDependencies 缺少平台包: ${missing.join(', ')}`)
    process.exit(1)
  }

  for (const name of expected) deps[name] = version
  pkg.optionalDependencies = deps
  writeFileSync(MANIFEST, `${JSON.stringify(pkg, null, 2)}\n`)

  console.log(`[release] optionalDependencies -> ${version}`)
  for (const name of expected) console.log(`  ${name}`)
}
