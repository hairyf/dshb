// 为什么需要这个补丁：Bun 把裸模块名 "undici" 解析到自己的内置兼容层，而不是 node_modules/undici
// （实测 Bun.resolveSync("undici", ...) 在项目根和 node_modules/@deepseek-ai/dsh-http-proxy/lib 下
// 都返回裸名 "undici"）。这层兼容层里 Dispatcher 一族**完全没有** close()/destroy()：
//   Agent / Pool / ProxyAgent / Dispatcher / Client / BalancedPool / EnvHttpProxyAgent / MockAgent
// 全部是 undefined。而 dsh-http-proxy 在关闭阶段会 await agent.close()，方法不存在就抛 TypeError，
// 把一次正常退出变成崩溃。这里补上 no-op 版本，让关闭流程能走完。
//
// 只补 dsh-http-proxy 实际构造的三个类（Agent/Pool/ProxyAgent）+ 它们的基类 Dispatcher；
// 其他类不碰，避免给上游没在用的对象伪造语义。
// 只在方法确实缺失时才补，Bun 以后实现了真正的 close()，这段会自动退化成空操作。
//
// 关于顶层 await：import("undici") 在 Bun 下命中内置模块，实测首次 import 约 0.01ms（远小于一次
// 文件 stat），所以保留顶层 await 换取「补丁一定早于任何消费者生效」的确定性，不必改成惰性加载。

/** dsh-http-proxy 会实例化/调用的 Dispatcher 类名；名字不存在时静默跳过。 */
const DISPATCHER_EXPORTS = [
  'Agent',
  'Pool',
  'ProxyAgent',
  'Dispatcher',
] as const

function patchDispatcherPrototype(Ctor: unknown): void {
  if (typeof Ctor !== 'function')
    return
  const prototype = (Ctor as { prototype?: unknown }).prototype
  if (prototype === null || typeof prototype !== 'object')
    return
  // 冻结/不可扩展的原型改不了；直接放弃，不要用赋值去撞 TypeError。
  if (!Object.isExtensible(prototype))
    return
  for (const method of ['close', 'destroy'] as const) {
    if (typeof (prototype as any)[method] === 'function')
      continue
    try {
      Object.defineProperty(prototype, method, {
        // 与 undici 的契约一致：返回 Promise，调用方 await 不会拿到 undefined。
        async value() {},
        writable: true,
        configurable: true,
        enumerable: false,
      })
    }
    catch {
      // 个别实现的原型不可写；补不上就算了，不能连累启动。
    }
  }
}

try {
  const undici: any = await import('undici')
  // CJS 互操作时类可能挂在 default 上，两个命名空间都试一遍。
  for (const namespace of [undici, undici?.default]) {
    for (const name of DISPATCHER_EXPORTS) patchDispatcherPrototype(namespace?.[name])
  }
}
catch {
  // undici 不存在或加载失败：没有可补的对象，保持静默（preload 不允许抛错）。
}
