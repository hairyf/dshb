import { Context } from '@deepseek-ai/cordis'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodeRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'

const ctx = new Context()
await ctx.plugin(SessionStore)
await ctx.plugin(FileSystem)
await ctx.plugin(Subprocess)
await ctx.plugin(Sandbox, {})
await ctx.plugin(SessionProjections)
await ctx.plugin(SandboxPolicy, {
  mode: 'workspace-write',
  workspaceRoot: process.cwd(),
})
await ctx.plugin(NodeRuntime, { executionMode: 'persistent-in-memory' })

const runtime = (ctx as any).ptcRuntime
// 持久化模式按 stateOwner 复用 worker；不传就每次新建，状态不保留。
const stateOwner = {}
try {
  const first = runtime.resolve({ program: 'const x = 20 + 22; inspect(x)', bindings: [], stateOwner })
  const r1 = await runtime.run(first)
  console.log('[persistent] RUN1', JSON.stringify(r1))
  // 第二次复用同一 worker，验证状态保留（x 仍在）
  const second = runtime.resolve({ program: 'inspect(x)', bindings: [], stateOwner })
  const r2 = await runtime.run(second)
  console.log('[persistent] RUN2', JSON.stringify(r2))
}
catch (error) {
  console.log('[persistent] THREW', error)
}
finally {
  await ctx.fiber.dispose()
}
