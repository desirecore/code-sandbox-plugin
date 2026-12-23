/** stdio MCP 服务端，没有第三方依赖。--workdir 供没有传入工作目录的其他 MCP 客户端使用。 */
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { killAll } from './runtimes/child.mjs'
import { callTool, listTools } from './tool.mjs'

const { values } = parseArgs({ options: { workdir: { type: 'string' } } })
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const running = new Map()
let stopping = false

const send = message => stopping || process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')

async function handle({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'code-sandbox', title: 'Code Sandbox', version },
      }
    case 'ping': return {}
    case 'tools/list': return { tools: listTools() }
    case 'tools/call': {
      const controller = new AbortController()
      running.set(id, controller)
      try {
        return await callTool(params?.name, params?.arguments, {
          meta: params?._meta, defaultWorkdir: values.workdir, signal: controller.signal,
        })
      } finally { running.delete(id) }
    }
    default: throw Object.assign(new Error('Method not found'), { rpc: -32601 })
  }
}

function receive(line) {
  if (!line.trim()) return
  let message
  try { message = JSON.parse(line) } catch { return send({ id: null, error: { code: -32700, message: 'Parse error' } }) }
  if (message?.id === undefined) {
    if (message?.method === 'notifications/cancelled') running.get(message.params?.requestId)?.abort()
    return
  }
  if (typeof message.method !== 'string') return
  handle(message).then(
    result => send({ id: message.id, result }),
    error => send({ id: message.id, error: { code: error.rpc ?? -32603, message: error.message } }),
  )
}

/** 连接断开：结束还在运行的程序再退出。Windows 的 taskkill 是独立进程，需要留时间发出。 */
const stop = () => {
  if (stopping) return
  stopping = true
  killAll()
  setTimeout(() => process.exit(0), 500)
}
process.stdout.on('error', stop)
createInterface({ input: process.stdin }).on('line', receive).on('close', stop)
