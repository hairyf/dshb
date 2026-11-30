// 构建输出：统一的步骤标题、成功/警告行与结尾横幅。
//
// 各构建脚本（platforms / builtins / assets / build）都通过这里打印，
// 保证 `bun run build` 的输出是同一套格式，而不是四种风格混在一起。
//
// 步骤编号由环境变量 DSHB_BUILD_STEP / DSHB_BUILD_STEPS 传递：
// 四个生成脚本是独立进程（各自有 import.meta.main 守卫），
// 父进程通过环境变量告诉子进程它是第几步。
import process from 'node:process'

const WIDTH = 58
const LINE = '─'.repeat(WIDTH)

/** 是否处于 `bun run build` 编排中。 */
function orchestrated(): boolean {
  return process.env.DSHB_BUILD_STEPS !== undefined
}

/** 打印构建横幅；由编排脚本在开始时调用一次。 */
export function beginBuild(steps: number, version: string): void {
  process.env.DSHB_BUILD_STEPS = String(steps)
  process.env.DSHB_BUILD_STEP = '0'
  console.log(`\n🔨 DSH Binary Build (v${version})`)
  console.log(LINE)
}

/** 打印一个步骤标题，例如 [2/4] Builtin Registry (registry)。 */
export function step(title: string, tag: string): void {
  if (!orchestrated()) {
    console.log(`\n${title}`)
    return
  }
  const total = Number(process.env.DSHB_BUILD_STEPS ?? '0')
  const index = Number(process.env.DSHB_BUILD_STEP ?? '0') + 1
  process.env.DSHB_BUILD_STEP = String(index)
  console.log(`\n[${index}/${total}] ${title} (${tag})`)
}

/** 成功行。 */
export function ok(message: string): void {
  console.log(`  ✔ ${message}`)
}

/** 警告行（不影响构建成功）。 */
export function warn(message: string): void {
  console.log(`  ⚠ ${message}`)
}

/** 失败行。 */
export function fail(message: string): void {
  console.log(`  ✖ ${message}`)
}

/** 结束构建并打印横幅。 */
export function endBuild(startedAt: number): void {
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`\n${LINE}`)
  console.log(`✨ Build completed in ${seconds}s\n`)
}

/** 千分位，用于文件数与包数。 */
export function count(value: number): string {
  return value.toLocaleString('en-US')
}

/** MB，保留一位小数。 */
export function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
