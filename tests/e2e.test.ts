// 端到端验证：用用户真实入口 bin/dshb.mjs 启动 Web 服务并检查 HTTP 行为。
//
// 为什么放在 tests/ 而不是 workflow 里：这段逻辑有 40 行，YAML 里的 shell
// 既难读也没法在本地复用。CI 跑 bun test 就等于跑这些断言。
//
// 需要先 bun run build 产出平台包；没有产物时整组跳过，不阻塞单元测试。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, test } from 'bun:test'

const ROOT = join(import.meta.dir, '..')
const LAUNCHER = join(ROOT, 'bin', 'dshb.mjs')
const SLUG = `${process.platform}-${process.arch}`
const BINARY = process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh'
const PACKAGED = existsSync(join(ROOT, 'packages', SLUG, 'dist', BINARY))

const PORT = process.env.DSHB_E2E_PORT ?? '3085'
const START_TIMEOUT_MS = 90_000

/** 跑 launcher 并收集输出。 */
function runLauncher(args: string[]): { code: number, stdout: string, stderr: string } {
  const result = Bun.spawnSync([process.execPath, LAUNCHER, ...args], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

describe.skipIf(!PACKAGED)('packaged binary', () => {
  test('--version 输出运行时版本', () => {
    const { code, stdout } = runLauncher(['--version'])
    expect(code).toBe(0)
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
  })

  test('--help 打印用法', () => {
    const { code, stdout } = runLauncher(['--help'])
    expect(code).toBe(0)
    expect(stdout).toContain('Usage: dsh')
  })

  test('web 启动后 token 交换返回 303，鉴权后首页返回 200', async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        LAUNCHER,
        'web',
        '--port',
        PORT,
        '--no-open',
      ],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    )
    let stdout = ''
    let stderr = ''
    // 后台读取，避免管道写满阻塞子进程。
    void (async () => {
      for await (const chunk of child.stdout)
        stdout += new TextDecoder().decode(chunk)
    })()
    void (async () => {
      for await (const chunk of child.stderr)
        stderr += new TextDecoder().decode(chunk)
    })()

    try {
      const started = Date.now()
      let url: string | undefined
      while (Date.now() - started < START_TIMEOUT_MS) {
        url = /http:\/\/\S+/.exec(stdout)?.[0]
        if (url !== undefined)
          break
        await Bun.sleep(500)
      }
      expect(url).toBeDefined()
      if (url === undefined)
        return

      // token 交换：带 token 访问应 303 并下发会话 cookie。
      const exchange = await fetch(url, { redirect: 'manual' })
      expect(exchange.status).toBe(303)
      const cookie = exchange.headers.get('set-cookie')?.split(';')[0]
      expect(cookie).toBeTruthy()

      // 带 cookie 取首页。
      const origin = /https?:\/\/[^/]+/.exec(url)?.[0]
      expect(origin).toBeDefined()
      const page = await fetch(`${origin}/`, {
        headers: { cookie: cookie ?? '' },
      })
      expect(page.status).toBe(200)
      const html = await page.text()
      expect(html).toContain('__DSH_BOOT__')

      // 启动期间不能有插件加载失败。
      expect(stderr).not.toMatch(/failed to (?:load|import)/)
    }
    finally {
      child.kill()
    }
  }, START_TIMEOUT_MS + 30_000)
})
