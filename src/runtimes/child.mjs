/** 启动一个可以整组结束的子进程，统一处理时限、取消、内存上限与输出。 */
import { execFile, spawn } from 'node:child_process'

const live = new Set()

/** 服务端退出时结束还在运行的程序。 */
export function killAll() {
  for (const stop of live) stop('cancelled')
}

/** @returns {Promise<{ stopped?: string, exitCode: number | null, exitSignal: string | null }>} */
export function runChild(args, { cwd, env, input, timeoutMs, memoryBytes, signal, onStdout, onStderr, onMessage }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd, env, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe', ...(onMessage ? ['ipc'] : [])],
    })
    let stopped
    const stop = reason => {
      if (stopped) return
      stopped = reason
      killTree(child)
    }
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    const memory = memoryBytes && setInterval(() => void residentBytes(child.pid).then(bytes => {
      if (bytes > memoryBytes) stop('memory')
    }), 500)
    const onAbort = () => stop('cancelled')
    const settle = () => {
      live.delete(stop)
      clearTimeout(timer)
      clearInterval(memory)
      signal.removeEventListener('abort', onAbort)
    }
    live.add(stop)
    signal.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', onStdout)
    child.stderr.on('data', onStderr)
    if (onMessage) child.on('message', onMessage)
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', error => { settle(); reject(error) })
    child.on('close', (exitCode, exitSignal) => { settle(); resolve({ stopped, exitCode, exitSignal }) })
    if (signal.aborted) onAbort()
  })
}

/** 不传入宿主的环境变量；临时目录与主目录都指向沙箱。Windows 启动进程本身需要 SystemRoot。 */
export function cleanEnv(dir) {
  return {
    HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TMP: dir, NO_COLOR: '1',
    ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
  }
}

function killTree(child) {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => child.kill('SIGKILL'))
    return
  }
  try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
}

/** 进程占用的物理内存；取不到时按 0，不影响运行。 */
function residentBytes(pid) {
  const [command, args, parse] = process.platform === 'win32'
    ? ['tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], text => Number(text.trim().split('","').at(-1)?.replace(/\D/g, '')) * 1024]
    : ['ps', ['-o', 'rss=', '-p', String(pid)], text => Number(text.trim()) * 1024]
  return new Promise(resolve => execFile(command, args, { timeout: 5000, windowsHide: true }, (error, stdout) => {
    resolve(error ? 0 : parse(stdout) || 0)
  }))
}
