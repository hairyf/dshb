// 端到端验证：用用户真实入口 bin/dshb.mjs 启动 Web 服务并检查 HTTP 行为。
//
// 为什么放在 tests/ 而不是 workflow 里：这段逻辑有 40 行，YAML 里的 shell
// 既难读也没法在本地复用。CI 跑 bun test 就等于跑这些断言。
//
// 需要先 bun run build 产出平台包。没有产物时**默认失败**——静默跳过等于
// 让 CI 空跑一遍还以为测过了。确实只想跑单元测试时设 DSHB_SKIP_E2E=1。
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterAll, describe, expect, test } from 'bun:test'

const ROOT = join(import.meta.dir, '..')
const LAUNCHER = join(ROOT, 'bin', 'dshb.mjs')
const SLUG = `${process.platform}-${process.arch}`
const BINARY = process.platform === 'win32'
  ? 'dsh.exe'
  : 'dsh'
const PACKAGED = existsSync(join(ROOT, 'packages', SLUG, 'dist', BINARY))
const SKIP = process.env.DSHB_SKIP_E2E === '1'

/**
 * 准备一份可执行的安装布局，返回 launcher 路径与 DSH_HOME。
 *
 * 正常情况下直接用仓库里的 bin/dshb.mjs。但在 Windows 的受限沙箱里跑测试时，
 * 工作区目录带 Low 完整性标签，构建出的 exe 会继承它——这样的进程连自己的
 * 临时目录都建不了（EPERM），Web 根本起不来。这不是产物缺陷：npm tarball
 * 解压出来的 exe 没有这个标签（已验证），纯粹是本地沙箱环境的产物。
 *
 * 所以这里检测到标签就复制一份到系统临时目录（那里没有标签）再测，
 * 复制的内容与发布包完全一致。CI 上检测不到标签，走直连路径。
 */
function prepareLayout(): { launcher: string, home?: string, cleanup?: () => void } {
  const override = process.env.DSHB_E2E_LAUNCHER
  if (override !== undefined)
    return { launcher: override, home: process.env.DSHB_E2E_HOME }

  if (process.platform !== 'win32')
    return { launcher: LAUNCHER, home: process.env.DSHB_E2E_HOME }

  // icacls 会打印 "Mandatory Label\Low Mandatory Level"；没有标签时该行不存在。
  const acl = Bun.spawnSync([
    'icacls',
    join(ROOT, 'packages', SLUG, 'dist', BINARY),
  ], {
    stdout: 'pipe',
    stderr: 'ignore',
  }).stdout.toString()
  if (!acl.includes('Mandatory Label'))
    return { launcher: LAUNCHER, home: process.env.DSHB_E2E_HOME }

  // 先清掉历史遗留的 staging 目录。
  //
  // 每次 e2e 都要把整套 dist（几百 MB、上万文件）复制一份，进程被 Ctrl-C 或超时
  // 杀掉时清理逻辑跑不到，就会一直堆在临时目录里：实测攒到过 102 份、45 GB，
  // 直接把磁盘拖慢到整套测试从 25 秒变成 6 分钟。所以每次开始先按前缀全量清扫。
  for (const entry of readdirSync(tmpdir())) {
    if (entry.startsWith('dshb-e2e-'))
      rmSync(join(tmpdir(), entry), { recursive: true, force: true })
  }
  const staging = join(tmpdir(), `dshb-e2e-${process.pid}`)
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(join(staging, 'node_modules', '@dshb'), { recursive: true })
  cpSync(join(ROOT, 'bin'), join(staging, 'bin'), { recursive: true })
  cpSync(join(ROOT, 'packages', SLUG), join(staging, 'node_modules', '@dshb', SLUG), { recursive: true })
  // 依赖来自安装时的 node_modules：链接仓库里那一份，模拟真实安装。
  symlinkSync(join(ROOT, 'node_modules', '@deepseek-ai'), join(staging, 'node_modules', '@deepseek-ai'), process.platform === 'win32'
    ? 'junction'
    : 'dir')
  return {
    launcher: join(staging, 'bin', 'dshb.mjs'),
    home: join(staging, 'home'),
    // 正常结束时也要把这几百 MB 删掉：只靠下次启动时清扫的话，
    // 跑完一次测试磁盘上就一直躺着一份完整副本。
    // 子进程可能还握着手柄（Windows 会报 EPERM），删不掉不算测试失败——
    // 下次运行开头的前缀清扫会兜底。
    cleanup: () => {
      try {
        rmSync(staging, { recursive: true, force: true })
      }
      catch {}
    },
  }
}

const LAYOUT = prepareLayout()
const LAUNCHER_UNDER_TEST = LAYOUT.launcher

afterAll(() => LAYOUT.cleanup?.())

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

/** 子进程的 DSH_HOME；未指定时让 dsh 用它自己的默认位置。 */
const E2E_HOME = LAYOUT.home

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

      // 页面里引用的客户端模块必须真的能下载。
      // 这些模块由 dsh-client-modules 用 createReadStream 流式返回，而虚拟路径
      // 不支持 createReadStream（ENOENT），靠 preload/virtual-stream.ts 走
      // Bun.file().stream() 兜住。少了这层兜底页面仍能打开、脚本却全 404，
      // 所以这里必须实际取一个模块下来。
      const clientSrc = /src="([^"]*plugins\/[^"]*client[^"]*\.js[^"]*)"/.exec(html)?.[1]
        ?.replaceAll('&amp;', '&')
      expect(clientSrc).toBeDefined()
      if (clientSrc !== undefined) {
        const moduleUrl = new URL(clientSrc, `${origin}/`).href
        const module = await fetch(moduleUrl, {
          headers: { cookie: cookie ?? '' },
        })
        expect(module.status).toBe(200)
        expect(await module.text()).not.toBe('')
      }

      // 启动期间不能有插件加载失败。
      expect(stderr).not.toMatch(/failed to (?:load|import)/)
    }
    finally {
      child.kill()
    }
  }, START_TIMEOUT_MS + 30_000)
})
