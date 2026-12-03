// 性能基线：对编译产物 dist/dsh 量冷启动、服务启动、内存、吞吐与体积。
//
// 只测量、不判定。数值随机器差异很大，用途是「同一台机器上改前改后对比」，
// 以及确认打包没有引入数量级的退化。
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const IS_WINDOWS = process.platform === 'win32'
const FILE_NAME = `dsh${IS_WINDOWS ? '.exe' : ''}`
// 构建产物最终被 package.platform.ts 移进 packages/<slug>/dist/，
// 所以这里两个位置都要认：仓库根的临时 dist/，以及平台包里的成品。
const SLUG = `${process.platform}-${process.arch}`
const PACKAGED = [
  join(ROOT, 'dist', FILE_NAME),
  join(ROOT, 'packages', SLUG, 'dist', FILE_NAME),
]
  .find(candidate => existsSync(candidate))
  ?? join(ROOT, 'packages', SLUG, 'dist', FILE_NAME)
const BENCH_STAGE = join(tmpdir(), 'dshb-bench-stage')
const STAGED = stageBinary()

/**
 * 把产物复制到临时目录再测。
 *
 * 产物若落在带完整性标签的目录里（例如本仓库在 Windows 上被标成 Low），
 * 从那里启动的进程连自己的 profile 目录都建不了，量出来的是 EPERM 而不是性能。
 * 复制一份到用户临时目录，既避开这个标签，也让每次基准都在干净副本上跑。
 */
function stageBinary(): string {
  try {
    rmSync(BENCH_STAGE, { recursive: true, force: true })
    mkdirSync(BENCH_STAGE, { recursive: true })
    cpSync(dirname(PACKAGED), join(BENCH_STAGE, 'dist'), { recursive: true })
    // 依赖在根 node_modules：链接到 exe 旁边，模拟真实安装。
    symlinkSync(join(ROOT, 'node_modules'), join(BENCH_STAGE, 'dist', 'node_modules'), process.platform === 'win32'
      ? 'junction'
      : 'dir')
  }
  catch {
    return PACKAGED
  }
  const staged = join(BENCH_STAGE, 'dist', FILE_NAME)
  return existsSync(staged)
    ? staged
    : PACKAGED
}

/** 一次服务测量的结果。 */
export interface ServerSample {
  /** 从 spawn 到第一个 HTTP 200 的毫秒数。 */
  readonly bootMs: number
  /** 稳定后的常驻内存（MB）。 */
  readonly idleRssMb: number
  /** 并发请求的每秒完成数。 */
  readonly throughputRps: number
}

/**
 * 取中位数。冷启动偶发抖动会拉偏平均值，中位数更能代表典型值。
 * @param values 采样值，必须非空。
 * @returns 中位数。
 */
export function median(values: readonly number[]): number {
  if (values.length === 0)
    throw new Error('median requires at least one value')
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1)
    return sorted[middle] as number
  return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

/**
 * 递归统计目录总字节数。
 * @param directory 目录路径。
 * @returns 总字节数；目录不存在时返回 0。
 */
export function directorySize(directory: string): number {
  if (!existsSync(directory))
    return 0
  let total = 0
  const stack = [directory]
  while (stack.length > 0) {
    const current = stack.pop() as string
    // 跳过符号链接/目录联接：二进制启动后会在自身目录建 node_modules 链接
    // 指向 vendor，跟着走会把同一批文件算两遍。
    if (lstatSync(current).isSymbolicLink())
      continue
    const stat = statSync(current)
    if (stat.isDirectory()) {
      for (const child of readdirSync(current))
        stack.push(join(current, child))
      continue
    }
    total += stat.size
  }
  return total
}

/**
 * 读取进程常驻内存。
 * @param pid 进程号。
 * @returns MB；读取失败返回 0。
 */
function readRssMb(pid: number): number {
  const result = IS_WINDOWS
    ? spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64`], { encoding: 'utf8' })
    : spawnSync('ps', [
        '-o',
        'rss=',
        '-p',
        String(pid),
      ], { encoding: 'utf8' })
  const raw = Number.parseInt(result.stdout.trim(), 10)
  if (!Number.isFinite(raw) || raw <= 0)
    return 0
  // Windows 给字节，POSIX 给 KB。
  return IS_WINDOWS
    ? raw / (1024 * 1024)
    : raw / 1024
}

/**
 * 量一次冷启动：spawn 到进程退出。
 * @param command 可执行文件。
 * @param args 参数。
 * @param runs 采样次数。
 * @returns 中位耗时（毫秒）。
 */
export function measureColdStart(command: string, args: readonly string[], runs = 5): number {
  const samples: number[] = []
  for (let index = 0; index < runs; index += 1) {
    const start = performance.now()
    const result = spawnSync(command, [...args], { stdio: 'ignore' })
    if (result.status !== 0)
      throw new Error(`${command} ${args.join(' ')} exited with ${String(result.status)}`)
    samples.push(performance.now() - start)
  }
  return median(samples)
}

/**
 * 启动一次 web 服务，量启动耗时、空闲内存与并发吞吐。
 * @param command 可执行文件。
 * @param args 启动参数（必须包含 --no-open 与 --port 0）。
 * @param requestCount 吞吐测试的并发请求数。
 * @returns 一次采样。
 */
export function measureServer(command: string, args: readonly string[], requestCount = 200): Promise<ServerSample> {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    // 用基准自己的 home：继承来的 DSH_HOME 可能指向写不了的位置。
    const home = join(BENCH_STAGE, 'home')
    mkdirSync(home, { recursive: true })
    const child = spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DSH_HOME: home },
    })
    let settled = false

    const finish = (error?: Error, sample?: ServerSample): void => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      child.kill()
      if (error !== undefined)
        reject(error)
      else
        resolve(sample as ServerSample)
    }

    const timer = setTimeout(() => finish(new Error('server did not answer within 60s')), 60_000)

    child.on('error', error => finish(error))
    child.on('close', code => finish(new Error(`server exited early with ${String(code)}`)))

    // 必须一直读 stderr：管道写满后子进程会阻塞在写日志上，永远答不了请求。
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', () => {})

    let buffered = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffered += chunk
      const url = buffered.match(/dsh web:\s+(https?:\/\/\S+)/)?.[1]
      if (url === undefined || settled)
        return
      void (async () => {
        try {
          // 带 token 的 URL 先回 303 并下发会话 cookie，之后用 cookie 才能取到页面。
          const exchange = await fetch(url, { redirect: 'manual' })
          const cookie = (exchange.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
          const page = `${new URL(url).origin}/`
          const authorized: RequestInit = cookie.length > 0
            ? {
                headers: { Cookie: cookie },
              }
            : {}

          let response = await fetch(page, authorized)
          while (response.status !== 200) {
            if (settled)
              return
            await new Promise(done => setTimeout(done, 100))
            response = await fetch(page, authorized)
          }
          const bootMs = performance.now() - start

          // 让空闲态稳定下来再读内存。
          await new Promise(done => setTimeout(done, 2000))
          const idleRssMb = readRssMb(child.pid as number)

          const stressStart = performance.now()
          await Promise.all(Array.from({ length: requestCount }, () => fetch(page, authorized)))
          const stressSeconds = (performance.now() - stressStart) / 1000

          finish(undefined, {
            bootMs,
            idleRssMb,
            throughputRps: requestCount / stressSeconds,
          })
        }
        catch (error) {
          finish(error as Error)
        }
      })()
    })
  })
}

/** 保留一位小数。 */
function round(value: number): number {
  return Math.round(value * 10) / 10
}

/** 字节转 MB。 */
function toMb(bytes: number): number {
  return round(bytes / (1024 * 1024))
}

async function main(): Promise<void> {
  if (!existsSync(STAGED)) {
    console.error(`[benchmark] 找不到 ${STAGED}，先跑 bun run build`)
    process.exit(1)
  }

  const binaryMb = toMb(statSync(STAGED).size)
  const modulesBytes = directorySize(join(STAGED, '..', IS_WINDOWS ? 'vendor' : 'vendor'))

  console.log('=== dshb 性能基线 ===\n')
  console.log(`平台 ${process.platform}-${process.arch}，Bun ${Bun.version}\n`)

  console.log('[1/3] 冷启动（--version / --help，各 5 次取中位数）')
  const versionMs = measureColdStart(STAGED, ['--version'])
  const helpMs = measureColdStart(STAGED, ['--help'])
  console.log(`      --version  ${round(versionMs)} ms`)
  console.log(`      --help     ${round(helpMs)} ms\n`)

  console.log('[2/3] web 服务：启动到首个 200、空闲内存、并发吞吐')
  // 第一次是「刚装好、还没有 profile」的体验，后续是日常启动。
  // 两者差一个建 profile 的过程，混在一起会让人以为每次启动都那么慢。
  const server = await measureServer(STAGED, ['web', '--port', '0', '--no-open'])
  const warm = await measureServer(STAGED, ['web', '--port', '0', '--no-open'])
  console.log(`      首次启动    ${round(server.bootMs)} ms（含建 profile）`)
  console.log(`      二次启动    ${round(warm.bootMs)} ms`)
  console.log(`      空闲内存    ${round(warm.idleRssMb)} MB`)
  console.log(`      吞吐        ${round(warm.throughputRps)} req/s（200 并发）\n`)

  console.log('[3/3] 分发体积')
  // 只数「exe + vendor + 根目录伴生库」：暂存副本里可能有 exe 启动时建的
  // node_modules 链接，整目录遍历会把 vendor 数第二遍，所以按已知组成求和。
  const sidecarBytes = readdirSync(dirname(STAGED))
    .filter(name => /\.(?:dll|so|dylib)$/i.test(name))
    .reduce((sum, name) => sum + statSync(join(dirname(STAGED), name)).size, 0)
  const distBytes = statSync(STAGED).size + modulesBytes + sidecarBytes
  console.log(`      dsh.exe            ${binaryMb} MB`)
  console.log(`      dist/vendor        ${toMb(modulesBytes)} MB`)
  console.log(`      合计（含伴生库）    ${toMb(distBytes)} MB\n`)

  console.log('| 指标 | 实测 |')
  console.log('| :--- | ---: |')
  console.log(`| 冷启动 \`--version\` | ${round(versionMs)} ms |`)
  console.log(`| 冷启动 \`--help\` | ${round(helpMs)} ms |`)
  console.log(`| 首次启动到 HTTP 200 | ${round(server.bootMs)} ms |`)
  console.log(`| 二次启动到 HTTP 200 | ${round(warm.bootMs)} ms |`)
  console.log(`| 空闲常驻内存 | ${round(warm.idleRssMb)} MB |`)
  console.log(`| 并发吞吐 | ${round(warm.throughputRps)} req/s |`)
  console.log(`| 可执行文件 | ${binaryMb} MB |`)
  console.log(`| 磁盘资源 | ${toMb(modulesBytes)} MB |`)
}

if (import.meta.main)
  await main()
