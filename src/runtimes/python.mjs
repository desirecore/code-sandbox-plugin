/** Python 运行环境：Monty 解释器，只挂载沙箱目录。归档由宿主按需下载，路径经环境变量给出。 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cleanEnv, runChild } from './child.mjs'
import { unpack } from './unpack.mjs'

const HOST = fileURLToPath(new URL('./python-host.mjs', import.meta.url))
// 解释器自己先按时限停下并给出原因；这里只兜底
const GRACE_MS = 3000
const archive = () => process.env.CODE_SANDBOX_MONTY_ARCHIVE

export const pythonRuntime = {
  id: 'python',
  summary: 'Python (Monty interpreter, a subset of Python 3). Good for calculations, text, JSON and file processing. No third-party packages (no numpy or pandas), no `yield`, limited classes and standard library. The value of the last expression is returned; print() also works.',
  available: () => Boolean(archive() && existsSync(archive())),
  unavailableReason: 'The Python runtime has not been downloaded. The user can download it in the settings of the Code Sandbox plugin.',
  run,
}

async function run({ code, dir, timeoutMs, signal, output }) {
  const engine = unpack(archive())
  let result
  const { stopped, exitCode, exitSignal } = await runChild([HOST], {
    cwd: engine, env: cleanEnv(dir), signal, timeoutMs: timeoutMs + GRACE_MS,
    input: JSON.stringify({ code, dir, engine, seconds: timeoutMs / 1000 }),
    onStdout: chunk => output.write('stdout', chunk), onStderr: chunk => output.write('stderr', chunk),
    onMessage: message => { result = message },
  })
  if (stopped) return { status: stopped }
  return result ?? { status: 'error', detail: `The interpreter stopped unexpectedly (${exitSignal ?? exitCode}).` }
}
