// 性能基线：对编译产物 dist/dsh 量冷启动、服务启动、内存、吞吐与体积。
//
// 只测量、不判定。数值随机器差异很大，用途是「同一台机器上改前改后对比」，
// 以及确认打包没有引入数量级的退化。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { currentTarget } from './platforms.ts'

const ROOT = join(import.meta.dir, '..')
const IS_WINDOWS = process.platform === 'win32'
const TARGET = currentTarget()
if (TARGET === undefined) {
  console.error(`[benchmark] 不支持的平台: ${process.platform}-${process.arch}`)
  process.exit(1)
}
const DIST = join(ROOT, 'packages', TARGET.slug, 'dist')
const BINARY = join(DIST, TARGET.binary)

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
    const child = spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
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
  if (!existsSync(BINARY)) {
    console.error(`[benchmark] 找不到 ${BINARY}，先跑 bun run build`)
    process.exit(1)
  }

  const binaryMb = toMb(statSync(BINARY).size)
  const modulesBytes = directorySize(join(DIST, 'node_modules'))

  console.log('=== dshb 性能基线 ===\n')
  console.log(`平台 ${process.platform}-${process.arch}，Bun ${Bun.version}\n`)

  console.log('[1/3] 冷启动（--version / --help，各 5 次取中位数）')
  const versionMs = measureColdStart(BINARY, ['--version'])
  const helpMs = measureColdStart(BINARY, ['--help'])
  console.log(`      --version  ${round(versionMs)} ms`)
  console.log(`      --help     ${round(helpMs)} ms\n`)

  console.log('[2/3] web 服务：启动到首个 200、空闲内存、并发吞吐')
  const server = await measureServer(BINARY, ['web', '--port', '0', '--no-open'])
  console.log(`      启动到 200  ${round(server.bootMs)} ms`)
  console.log(`      空闲内存    ${round(server.idleRssMb)} MB`)
  console.log(`      吞吐        ${round(server.throughputRps)} req/s（200 并发）\n`)

  console.log('[3/3] 分发体积')
  console.log(`      dsh.exe            ${binaryMb} MB`)
  console.log(`      dist/node_modules  ${toMb(modulesBytes)} MB`)
  console.log(`      合计               ${toMb(statSync(BINARY).size + modulesBytes)} MB\n`)

  console.log('| 指标 | 实测 |')
  console.log('| :--- | ---: |')
  console.log(`| 冷启动 \`--version\` | ${round(versionMs)} ms |`)
  console.log(`| 冷启动 \`--help\` | ${round(helpMs)} ms |`)
  console.log(`| 启动到首个 HTTP 200 | ${round(server.bootMs)} ms |`)
  console.log(`| 空闲常驻内存 | ${round(server.idleRssMb)} MB |`)
  console.log(`| 并发吞吐 | ${round(server.throughputRps)} req/s |`)
  console.log(`| 可执行文件 | ${binaryMb} MB |`)
  console.log(`| 磁盘资源 | ${toMb(modulesBytes)} MB |`)
}

if (import.meta.main)
  await main()
