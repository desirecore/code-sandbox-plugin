/** 每次运行一个进程：从标准输入读取请求，运行 Monty，结果经 IPC 返回。取消时由上级结束整个进程组。 */
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'

const MEMORY_BYTES = 512 * 1024 * 1024

const { code, dir, engine, seconds } = JSON.parse(await text(process.stdin))
const { Monty, MountDir } = await import(pathToFileURL(join(engine, 'index.mjs')))
const pool = await Monty.create({
  binaryPath: join(engine, process.platform === 'win32' ? 'monty.exe' : 'monty'), minProcesses: 1, maxProcesses: 1,
})
const session = await pool.checkout({
  scriptName: 'main.py',
  limits: { maxFeedDurationSecs: seconds, maxTotalSleepSecs: seconds, maxMemory: MEMORY_BYTES },
})
const mount = new MountDir({ hostPath: dir, virtualPath: '/sandbox', mode: 'read-write' })
const result = await session.feedRun(code, {
  mount, printCallback: (stream, chunk) => { process[stream].write(chunk) },
}).then(value => ({ status: 'ok', ...(value !== null && value !== undefined && { value: format(value) }) }), failure)
await session.close()
await pool.close()
mount.close()
process.send(result, () => process.disconnect())

function failure(error) {
  const message = error instanceof Error ? error.message : String(error)
  const last = message.trimEnd().split('\n').at(-1) ?? ''
  if (last.startsWith('TimeoutError')) return { status: 'timeout' }
  if (last.startsWith('MemoryError')) return { status: 'memory' }
  return { status: 'error', detail: message }
}

/** Python 的 dict 以 Map 返回，集合以 Set 返回。 */
function format(value) {
  if (typeof value === 'string') return value
  const plain = item => {
    if (item instanceof Map) return Object.fromEntries([...item].map(([key, entry]) => [String(key), plain(entry)]))
    if (item instanceof Set) return [...item].map(plain)
    if (Array.isArray(item)) return item.map(plain)
    if (typeof item === 'bigint') return item.toString()
    return item
  }
  return JSON.stringify(plain(value)) ?? String(value)
}
