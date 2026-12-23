/** 唯一的工具 run_code：说明与参数只列当前可用的运行环境。 */
import { nodeRuntime } from './runtimes/node.mjs'
import { pythonRuntime } from './runtimes/python.mjs'
import { changes, openSandbox, SandboxError, scan } from './sandbox.mjs'

const RUNTIMES = [pythonRuntime, nodeRuntime]
const OUTPUT_LIMIT = 64 * 1024
const CODE_LIMIT = 1024 * 1024
const DEFAULT_TIMEOUT = 30
const MAX_TIMEOUT = 50
export const WORKDIR_META = 'com.desirecore/workdir'

export function listTools() {
  const runtimes = RUNTIMES.filter(runtime => runtime.available())
  if (!runtimes.length) return []
  return [{
    name: 'run_code',
    title: 'Run code in a sandbox',
    description: [
      'Run a short program in an isolated sandbox and get its output. Use it for calculations, data conversion and trying out code without touching the project.',
      '',
      'Runtimes:',
      ...runtimes.map(runtime => `- ${runtime.id}: ${runtime.summary}`),
      '',
      'Each sandbox has its own directory, `.desirecore/sandboxes/<sandbox>/` inside the current working directory. Code starts there and can freely read and write files in it with relative paths. Files stay for later runs and are shared by all runtimes; variables are not kept.',
      'Code cannot see files outside that directory, environment variables, the network or other processes. To process a project file, copy it into the sandbox directory first with your file tools, and copy results out the same way.',
    ].join('\n'),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runtime', 'code'],
      properties: {
        runtime: { type: 'string', enum: runtimes.map(runtime => runtime.id), description: 'Runtime to use.' },
        code: { type: 'string', minLength: 1, maxLength: CODE_LIMIT, description: 'Complete program source.' },
        sandbox: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$', default: 'default', description: 'Sandbox name. Reuse a name to keep working with its files; use a new name for a clean one.' },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: MAX_TIMEOUT, default: DEFAULT_TIMEOUT, description: 'Stop the program after this many seconds.' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }]
}

const queues = new Map()

export async function callTool(name, args, { meta, defaultWorkdir, signal }) {
  if (name !== 'run_code') return failure(`Unknown tool: ${name}`)
  const { runtime: id, code, sandbox = 'default', timeout_seconds: timeout = DEFAULT_TIMEOUT } = args ?? {}
  const runtime = RUNTIMES.find(candidate => candidate.id === id)
  if (!runtime) return failure(`Unknown runtime. Available: ${RUNTIMES.filter(item => item.available()).map(item => item.id).join(', ') || 'none'}.`)
  if (!runtime.available()) return failure(runtime.unavailableReason)
  if (typeof code !== 'string' || !code || Buffer.byteLength(code) > CODE_LIMIT) return failure('`code` must be a non-empty string of at most 1 MiB.')
  if (typeof sandbox !== 'string') return failure('`sandbox` must be a string.')
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) return failure(`\`timeout_seconds\` must be an integer from 1 to ${MAX_TIMEOUT}.`)
  const workdir = meta?.[WORKDIR_META]?.cwd ?? defaultWorkdir
  if (!workdir) return failure('No working directory is available, so there is no place for the sandbox.')
  try {
    const dir = openSandbox(workdir, sandbox)
    return await inOrder(dir, () => execute(runtime, { code, dir, sandbox, timeoutMs: timeout * 1000, signal }))
  } catch (error) {
    if (error instanceof SandboxError) return failure(error.message)
    throw error
  }
}

/** 同一个沙箱里的运行依次进行，文件变化才说得清是谁写的。 */
function inOrder(dir, task) {
  const turn = (queues.get(dir) ?? Promise.resolve()).then(task, task)
  queues.set(dir, turn)
  const done = () => { if (queues.get(dir) === turn) queues.delete(dir) }
  turn.then(done, done)
  return turn
}

async function execute(runtime, { code, dir, sandbox, timeoutMs, signal }) {
  if (signal.aborted) return failure('Cancelled.')
  const before = scan(dir)
  const output = new Output()
  const result = await runtime.run({ code, dir, timeoutMs, signal, output })
  const { written, removed } = changes(before, scan(dir))
  const headline = {
    ok: 'Finished.',
    error: 'The program failed.',
    timeout: `Stopped: it ran longer than ${timeoutMs / 1000} seconds.`,
    memory: 'Stopped: it used too much memory.',
    cancelled: 'Cancelled.',
  }[result.status]
  const text = [
    headline,
    section('stdout', output.text('stdout')),
    section('stderr', output.text('stderr')),
    section('error', result.detail),
    section('result', result.value && clip(result.value)),
    section('files written', written.join('\n')),
    section('files removed', removed.join('\n')),
    `Sandbox "${sandbox}": ${dir}`,
  ].filter(Boolean).join('\n\n')
  return { content: [{ type: 'text', text }], ...(result.status !== 'ok' && { isError: true }) }
}

const section = (title, body) => body ? `[${title}]\n${body.trimEnd()}` : ''
const clip = text => text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n… (truncated)` : text
const failure = text => ({ content: [{ type: 'text', text }], isError: true })

/** 每个输出流最多保留 64 KiB，其余丢弃并注明。 */
class Output {
  #streams = { stdout: { chunks: [], bytes: 0, cut: false }, stderr: { chunks: [], bytes: 0, cut: false } }
  write(name, data) {
    const stream = this.#streams[name]
    const chunk = Buffer.from(data)
    const room = OUTPUT_LIMIT - stream.bytes
    if (chunk.length > room) stream.cut = true
    if (room <= 0) return
    stream.chunks.push(chunk.subarray(0, room))
    stream.bytes += Math.min(chunk.length, room)
  }
  text(name) {
    const { chunks, cut } = this.#streams[name]
    return Buffer.concat(chunks).toString('utf8') + (cut ? '\n… (truncated)' : '')
  }
}
