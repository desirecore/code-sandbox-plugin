/** Node.js 运行环境：用当前 Node 的权限模型运行，只放行沙箱目录。 */
import { fileURLToPath } from 'node:url'
import { cleanEnv, runChild } from './child.mjs'

const PRELUDE = fileURLToPath(new URL('./node-prelude.cjs', import.meta.url))
// 权限模型从 Node 25 起默认拦截网络；更早的版本仍能联网，不能当作隔离环境
const MIN_MAJOR = 25
const HEAP_MB = 256
// V8 的堆上限管不住 Buffer，内存总量另外监控
const MEMORY_BYTES = 768 * 1024 * 1024

export const nodeRuntime = {
  id: 'node',
  summary: `Node.js ${process.versions.node}. CommonJS or ES modules (do not mix require with top-level await). The standard library is available except network, child processes, workers, native addons and node:sqlite. No npm packages. Print results with console.log.`,
  available: () => Number(process.versions.node.split('.')[0]) >= MIN_MAJOR,
  unavailableReason: `Node.js ${MIN_MAJOR} or newer is required; this host runs ${process.versions.node}.`,
  run,
}

async function run({ code, dir, timeoutMs, signal, output }) {
  const { stopped, exitCode, exitSignal } = await runChild([
    '--permission', `--allow-fs-read=${dir}`, `--allow-fs-write=${dir}`, `--allow-fs-read=${PRELUDE}`,
    `--max-old-space-size=${HEAP_MB}`, '--disable-sigusr1',
    // node:sqlite 不经权限模型检查，能打开沙箱外的数据库文件
    '--no-experimental-sqlite',
    '--require', PRELUDE, '-',
  ], {
    cwd: dir, env: cleanEnv(dir), input: code, timeoutMs, memoryBytes: MEMORY_BYTES, signal,
    onStdout: chunk => output.write('stdout', chunk), onStderr: chunk => output.write('stderr', chunk),
  })
  if (stopped) return { status: stopped }
  if (exitCode === 0) return { status: 'ok' }
  return { status: 'error', detail: exitSignal ? `Terminated by ${exitSignal} (usually out of memory).` : `Exit code ${exitCode}.` }
}
