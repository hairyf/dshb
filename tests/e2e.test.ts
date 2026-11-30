// 端到端验证：用用户真实入口 bin/dshb.mjs 启动 Web 服务并检查 HTTP 行为。
//
// 为什么放在 tests/ 而不是 workflow 里：这段逻辑有 40 行，YAML 里的 shell
// 既难读也没法在本地复用。CI 跑 bun test 就等于跑这些断言。
//
// 需要先 bun run build 产出平台包。没有产物时**默认失败**——静默跳过等于
// 让 CI 空跑一遍还以为测过了。确实只想跑单元测试时设 DSHB_SKIP_E2E=1。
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
const SKIP = process.env.DSHB_SKIP_E2E === '1'

/**
 * 跑测试用的 launcher。
 *
 * 默认用仓库里的 bin/dshb.mjs。本地在受限完整性下跑时，packages/ 里的 exe
 * 继承了 Low 标签、写不了 DSH_HOME，可以用 DSHB_E2E_LAUNCHER 指向一份
 * 复制到普通目录的布局（<dir>/bin/dshb.mjs + <dir>/node_modules/@dshb/<slug>）。
 */
const LAUNCHER_UNDER_TEST = process.env.DSHB_E2E_LAUNCHER ?? LAUNCHER

if (!PACKAGED && !SKIP) {
  throw new Error(
    `缺少 packages/${SLUG}/dist/${BINARY}：先运行 bun run build；`
    + '只想跑单元测试时设 DSHB_SKIP_E2E=1',
  )
}

// 避开 3080：那是 DSH Web GUI 的默认端口，本地跑测试时它通常正开着，
// 撞上会表现为 webserver/web-runtime 缺 webServer 服务而不是端口占用错误。
const PORT = process.env.DSHB_E2E_PORT ?? '3079'
const START_TIMEOUT_MS = 90_000

/**
 * 子进程的 DSH_HOME。
 *
 * 默认让 dsh 用它自己的默认位置；只有设了 DSHB_E2E_HOME 才覆盖。
 * 本地在受限完整性下跑测试时，需要指向一个子进程真能写的目录。
 */
const E2E_HOME = process.env.DSHB_E2E_HOME

/** 跑 launcher 并收集输出。 */
function runLauncher(args: string[]): { code: number, stdout: string, stderr: string } {
  const result = Bun.spawnSync([process.execPath, LAUNCHER_UNDER_TEST, ...args], {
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

describe.skipIf(SKIP)('packaged binary', () => {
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
        LAUNCHER_UNDER_TEST,
        'web',
        '--port',
        PORT,
        '--no-open',
      ],
      {
        cwd: ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
        env: E2E_HOME === undefined
          ? process.env
          : { ...process.env, DSH_HOME: E2E_HOME },
      },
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
      let exited: number | null = null
      void child.exited.then((code) => {
        exited = code
      })
      while (Date.now() - started < START_TIMEOUT_MS) {
        url = /http:\/\/\S+/.exec(stdout)?.[0]
        if (url !== undefined)
          break
        // 进程提前退出就别再等满超时：把它的输出原样抛出来，
        // 否则只能看到一个没有上下文的 undefined。
        if (exited !== null) {
          throw new Error(
            `web 启动失败（退出码 ${exited}）\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
          )
        }
        await Bun.sleep(500)
      }
      if (url === undefined) {
        throw new Error(
          `web 在 ${START_TIMEOUT_MS / 1000}s 内没有打印访问地址\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
        )
      }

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
