// 校验发布工具链满足 Trusted Publisher 的要求。
//
// 三个硬性条件，缺一个都会让 npm 静默退回匿名发布：
//   1. npm >= 11.5.1（更早的版本不支持 trusted publishing）
//   2. ACTIONS_ID_TOKEN_REQUEST_URL / _TOKEN 必须存在（OIDC 请求端点）
//   3. .npmrc 里不能有 _authToken（会让 npm 优先用本地凭据，绕过 OIDC）
//
// 第 3 条对应 setup-node 的 registry-url 陷阱：它写入的
// `_authToken=${NODE_AUTH_TOKEN}` 在 OIDC 流程里是空占位符，npm 却会当成本地
// 凭据优先使用，于是 PUT 直接 404（provenance 却已签名成功，很有迷惑性）。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

/** 解析 semver 三元组。 */
function parseVersion(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  return [major, minor, patch]
}

const npmVersion = Bun.spawnSync(['npm', '--version'], { stdout: 'pipe' }).stdout.toString().trim()
const [major, minor, patch] = parseVersion(npmVersion)
const supported = major > 11 || (major === 11 && (minor > 5 || (minor === 5 && patch >= 1)))
if (!supported) {
  console.error(`[oidc] npm ${npmVersion} 太旧，Trusted Publisher 需要 >= 11.5.1`)
  process.exit(1)
}

for (const key of ['ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN']) {
  if (!process.env[key]) {
    console.error(`[oidc] 缺少 ${key}，npm 不会尝试 OIDC`)
    process.exit(1)
  }
}

const npmrc = process.env.NPM_CONFIG_USERCONFIG ?? join(process.env.HOME ?? process.env.USERPROFILE ?? '', '.npmrc')
if (existsSync(npmrc)) {
  const content = readFileSync(npmrc, 'utf8')
  if (/_authToken\s*=/.test(content)) {
    console.error(`[oidc] ${npmrc} 里有 _authToken，会绕过 OIDC（去掉 setup-node 的 registry-url）`)
    process.exit(1)
  }
}

console.log(`[oidc] npm ${npmVersion}，OIDC 端点就绪`)
