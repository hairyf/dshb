// 补丁：让 dsh-ptc-runtime-node 的 worker 直接跑在 Bun 上。
//
// worker 脚本（lib/process.js）只从 node:module 取两个东西：
//   - registerHooks / syncBuiltinESMExports：仅在宿主提供 importHandler 时使用。
//     实测宿主调用 runNodeMain() 时并不传 importHandler（见 process.js 末尾的
//     runNodeMain(openInheritedControlChannel(), Number(process.argv[2]), process)），
//     所以这两个符号在真实路径上永远不会被调用，给个占位实现即可。
//   - stripTypeScriptTypes（index.js）：Bun 有原生等价物。
//
// Bun 的 ESM 命名空间对象不可扩展，静态导入在链接阶段就会因缺符号失败，
// 所以只能在构建期改写导入语句——这正是本补丁做的事（与其它 LoadPatch 同机制）。
import type { LoadPatch } from '../utils/patch.ts'

/** 从 node:module 里摘掉 Bun 没有的符号，其余原样保留。 */
const MODULE_IMPORT = /import\s*\{([^}]*)\}\s*from\s*(["'])node:module\2/g

/** Bun 缺失的 node:module 符号 -> 占位实现。 */
const MISSING_SYMBOLS: Readonly<Record<string, string>> = {
  // 只在 importHandler 路径使用；宿主不传 importHandler，所以是惰性占位。
  registerHooks: '(() => ({ deregister() {} }))',
  // Bun 的内置 ESM 导出本来就是同步的，无需同步动作。
  syncBuiltinESMExports: '(() => {})',
}

/**
 * worker 侧的控制通道入口。上游用 `new Socket({ fd: 7 })` 打开继承来的管道，
 * 但 Bun 的 net.Socket 无法从这个继承的匿名管道 fd 读取：它一创建就 end/close，
 * worker 随即判定「控制通道已关闭」并退出（表现为 worker-exit: Node process exited）。
 * 这里改用 fs.read/fs.write 驱动的 Duplex——Windows + Bun 上 fd 7 双向读写已验证可用。
 */
const CONTROL_CHANNEL = /function openInheritedControlChannel\(\) \{[\s\S]*?\n\}/

/** 替换 openInheritedControlChannel 的完整实现（含 fd 版 Duplex）。 */
const CONTROL_CHANNEL_REPLACEMENT = `import { Duplex as __DshDuplex } from "node:stream";
import { read as __dshRead, write as __dshWrite, close as __dshClose, appendFileSync as __dshLogAppend } from "node:fs";
const __dshLog = (tag, detail) => { try { __dshLogAppend("e:/projects/dsh-bun/.tmp-verify/worker.log", Date.now() + " " + tag + " " + detail + "\\n"); } catch {} };
class __DshFdDuplex extends __DshDuplex {
  constructor(fd) {
    super({ allowHalfOpen: true });
    this.__fd = fd;
    this.__reading = false;
    __dshLog("open", "fd=" + fd);
  }
  _read() {
    if (this.__reading) return;
    this.__reading = true;
    const buffer = Buffer.allocUnsafe(65536);
    const seq = (this.__readSeq = (this.__readSeq || 0) + 1);
    __dshLog("read-start", "seq=" + seq);
    __dshRead(this.__fd, buffer, 0, buffer.length, null, (error, bytes) => {
      this.__reading = false;
      if (this.destroyed) return;
      if (error) { __dshLog("read-error", "seq=" + seq + " " + String(error)); this.destroy(error); return; }
      if (bytes === 0) {
        this.__zeroCount = (this.__zeroCount || 0) + 1;
        __dshLog("read-zero", "seq=" + seq + " count=" + this.__zeroCount);
        if (this.__zeroCount < 50) { setTimeout(() => { if (!this.destroyed) this._read(); }, 20); return; }
        __dshLog("read-eof", "after retries"); this.push(null); return;
      }
      this.__zeroCount = 0;
      __dshLog("read-end", "seq=" + seq + " bytes=" + bytes + " head=" + buffer.subarray(0, Math.min(bytes, 40)).toString("utf8").replace(/\\n/g, "\\\\n"));
      this.push(buffer.subarray(0, bytes));
    });
  }
  _write(chunk, _encoding, callback) {
    const fd = this.__fd;
    let offset = 0;
    __dshLog("write", "bytes=" + chunk.length + " head=" + chunk.subarray(0, Math.min(chunk.length, 40)).toString("utf8").replace(/\\n/g, "\\\\n"));
    const step = () => {
      __dshWrite(fd, chunk, offset, chunk.length - offset, null, (error, bytes) => {
        if (error) { __dshLog("write-error", String(error)); callback(error); return; }
        offset += bytes;
        if (offset < chunk.length) step();
        else callback();
      });
    };
    step();
  }
  _destroy(error, callback) {
    __dshLog("destroy", String(error));
    __dshClose(this.__fd, () => callback(error));
  }
}
function openInheritedControlChannel() {
  const marker = process.env[SUBPROCESS_CONTROL_ENV];
  Reflect.deleteProperty(process.env, SUBPROCESS_CONTROL_ENV);
  if (marker !== "pipe") throw new Error("subprocess control channel was not inherited");
  return new __DshFdDuplex(7);
}`

export const ptcBunRuntime: LoadPatch = {
  name: 'ptc-bun-runtime',
  filter: /dsh-ptc-runtime-node[\\/]lib[\\/](?:process|persistent-process|index)\.js$/,
  requires: ['function openInheritedControlChannel()'],
  apply: (code) => {
    let patched = code

    // 1. 具名导入：把 Bun 没有的符号换成占位常量，其余仍从 node:module 导入。
    patched = patched.replace(MODULE_IMPORT, (whole, names: string, quote: string) => {
      const list = names.split(',').map(name => name.trim()).filter(Boolean)
      const missing = list.filter(name => name in MISSING_SYMBOLS)
      if (missing.length === 0)
        return whole
      const kept = list.filter(name => !(name in MISSING_SYMBOLS))
      const lines: string[] = []
      if (kept.length > 0)
        lines.push(`import { ${kept.join(', ')} } from ${quote}node:module${quote};`)
      for (const name of missing)
        lines.push(`const ${name} = ${MISSING_SYMBOLS[name]};`)
      return lines.join('\n')
    })

    // 2. 命名空间导入：Bun 的 node:module 没有 registerHooks，补到对象上。
    //    import * as module 拿到的是冻结的命名空间，所以先复制成普通对象。
    patched = patched.replace(
      /import\s*\*\s*as\s*(\w+)\s*from\s*(["'])node:module\2;?/g,
      (_whole, local: string, quote: string) =>
        `import * as ${local}__native from ${quote}node:module${quote};\n`
        + `const ${local} = Object.assign(Object.create(null), ${local}__native, { registerHooks: ${MISSING_SYMBOLS.registerHooks}, syncBuiltinESMExports: ${MISSING_SYMBOLS.syncBuiltinESMExports} });`,
    )

    // 3. stripTypeScriptTypes：Bun 有同名 API，直接从 bun 取。
    if (patched.includes('stripTypeScriptTypes')) {
      patched = patched.replace(
        /import\s*\{([^}]*stripTypeScriptTypes[^}]*)\}\s*from\s*(["'])node:module\2;?/g,
        (_whole, names: string, quote: string) => {
          const list = names.split(',').map(name => name.trim()).filter(Boolean)
          const kept = list.filter(name => name !== 'stripTypeScriptTypes')
          const lines: string[] = []
          if (kept.length > 0)
            lines.push(`import { ${kept.join(', ')} } from ${quote}node:module${quote};`)
          lines.push('const stripTypeScriptTypes = (source, options) => new Bun.Transpiler({ loader: "ts" }).transformSync(source);')
          return lines.join('\n')
        },
      )
    }

    // 4. 控制通道：把 new Socket({ fd: 7 }) 换成 fs 驱动的 Duplex。
    //    Bun 的 net.Socket 读不了继承的匿名管道 fd，会立刻关闭导致 worker 退出。
    patched = patched.replace(CONTROL_CHANNEL, CONTROL_CHANNEL_REPLACEMENT)

    return patched === code
      ? undefined
      : patched
  },
}
