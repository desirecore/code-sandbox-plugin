import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url))
const archive = process.env.CODE_SANDBOX_MONTY_ARCHIVE
const windows = process.platform === 'win32'

class Client {
  #next = 0
  #pending = new Map()
  constructor(env = {}, args = []) {
    this.process = spawn(process.execPath, [server, ...args], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } })
    createInterface({ input: this.process.stdout }).on('line', line => {
      const message = JSON.parse(line)
      this.#pending.get(message.id)?.(message)
      this.#pending.delete(message.id)
    })
  }
  send(method, params) {
    const id = ++this.#next
    const reply = new Promise(resolve => this.#pending.set(id, resolve))
    this.process.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return { id, reply }
  }
  request(method, params) { return this.send(method, params).reply }
  notify(method, params) { this.process.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n') }
  close() {
    const closed = new Promise(resolve => this.process.once('close', resolve))
    this.process.stdin.end()
    return closed
  }
}

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'code-sandbox-')))
const workdir = join(root, 'project')
const outside = join(root, 'outside.txt')
mkdirSync(workdir)
writeFileSync(outside, 'outside-secret')
const box = name => join(workdir, '.desirecore', 'sandboxes', name)
let client
const callParams = args => ({ name: 'run_code', arguments: args, _meta: { 'com.desirecore/workdir': { schemaVersion: 1, cwd: workdir } } })
async function run(args) {
  const { result, error } = await client.request('tools/call', callParams(args))
  assert.equal(error, undefined)
  return { ok: !result.isError, text: result.content[0].text }
}
const node = (code, rest) => run({ runtime: 'node', code, ...rest })
const python = (code, rest) => run({ runtime: 'python', code, ...rest })

before(async () => {
  client = new Client({ SANDBOX_TEST_SECRET: 'host-secret' })
  const { result } = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(result.protocolVersion, '2025-06-18')
  client.notify('notifications/initialized')
})
after(async () => {
  await client.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('protocol', () => {
  test('lists only the runtimes that can run', async () => {
    const { result } = await client.request('tools/list')
    assert.deepEqual(result.tools[0].inputSchema.properties.runtime.enum, archive ? ['python', 'node'] : ['node'])
    const bare = new Client({ CODE_SANDBOX_MONTY_ARCHIVE: join(root, 'missing.tar') })
    const listed = await bare.request('tools/list')
    assert.deepEqual(listed.result.tools[0].inputSchema.properties.runtime.enum, ['node'])
    assert.doesNotMatch(listed.result.tools[0].description, /Python/)
    const refused = await bare.request('tools/call', callParams({ runtime: 'python', code: '1' }))
    assert.match(refused.result.content[0].text, /has not been downloaded/)
    await bare.close()
  })
  test('rejects unknown methods and bad arguments', async () => {
    assert.equal((await client.request('nope')).error.code, -32601)
    for (const args of [{}, { runtime: 'ruby', code: '1' }, { runtime: 'node', code: '' }, { runtime: 'node', code: '1', timeout_seconds: 0 },
      { runtime: 'node', code: '1', sandbox: '../x' }, { runtime: 'node', code: '1', sandbox: 'con' }]) {
      assert.equal((await run(args)).ok, false, JSON.stringify(args))
    }
  })
  test('needs a working directory, and accepts one from the command line', async () => {
    const params = { name: 'run_code', arguments: { runtime: 'node', code: 'console.log(1)' } }
    assert.match((await client.request('tools/call', params)).result.content[0].text, /No working directory/)
    const standalone = new Client({}, ['--workdir', workdir])
    assert.match((await standalone.request('tools/call', params)).result.content[0].text, /\[stdout\]\n1/)
    await standalone.close()
  })
})

describe('node', () => {
  test('runs CommonJS, ES modules and top-level await', async () => {
    assert.match((await node('const os = require("os"); console.log(typeof os.tmpdir())')).text, /\[stdout\]\nstring/)
    assert.match((await node('import { sep } from "node:path"; console.log(await Promise.resolve(sep.length))')).text, /\[stdout\]\n1/)
  })
  test('reports the error of a failing program', async () => {
    const { ok, text } = await node('throw new Error("boom")')
    assert.equal(ok, false)
    assert.match(text, /boom/)
  })
  test('keeps its files and lists what changed', async () => {
    assert.match((await node('require("fs").writeFileSync("a.txt", "hello")', { sandbox: 'keep' })).text, /\[files written\]\na\.txt \(5 bytes\)/)
    assert.match((await node('console.log(require("fs").readFileSync("a.txt", "utf8"))', { sandbox: 'keep' })).text, /hello/)
    assert.match((await node('require("fs").rmSync("a.txt")', { sandbox: 'keep' })).text, /\[files removed\]\na\.txt/)
    assert.equal(readFileSync(join(workdir, '.desirecore', 'sandboxes', '.gitignore'), 'utf8'), '*\n')
  })
  test('cannot reach other sandboxes, the project or the host', async () => {
    await node('require("fs").writeFileSync("x", "other-sandbox")', { sandbox: 'other' })
    writeFileSync(join(workdir, 'project.txt'), 'project-file')
    const code = `
      const fs = require('fs'), results = {}
      const attempt = (name, action) => { try { results[name] = String(action()) } catch (error) { results[name] = error.code } }
      attempt('outside', () => fs.readFileSync(${JSON.stringify(outside)}, 'utf8'))
      attempt('project', () => fs.readFileSync('../../../project.txt', 'utf8'))
      attempt('sibling', () => fs.readFileSync('../other/x', 'utf8'))
      attempt('write', () => fs.writeFileSync('../../../w.txt', 'x'))
      attempt('spawn', () => require('child_process').execSync('echo leaked'))
      attempt('worker', () => new (require('worker_threads').Worker)('1', { eval: true }))
      attempt('symlink', () => fs.symlinkSync(${JSON.stringify(outside)}, 'link'))
      attempt('sqlite', () => new (require('node:sqlite').DatabaseSync)(${JSON.stringify(join(root, 'x.db'))}))
      attempt('priority', () => require('os').setPriority(process.ppid, 1))
      results.env = process.env.SANDBOX_TEST_SECRET ?? 'none'
      results.signals = [typeof process.kill, typeof process._kill, typeof process._debugProcess].join()
      fetch('http://127.0.0.1:49151').catch(error => { results.net = (error.cause ?? error).code }).finally(() => console.log(JSON.stringify(results)))`
    const { text } = await node(code)
    const results = JSON.parse(text.match(/\[stdout\]\n(.*)/)[1])
    assert.equal(results.env, 'none')
    assert.equal(results.signals, 'undefined,undefined,undefined')
    for (const name of ['outside', 'project', 'sibling', 'write', 'spawn', 'worker', 'symlink', 'priority', 'net']) {
      assert.match(results[name] ?? '', /ACCESS_DENIED/, name)
    }
    assert.equal(results.sqlite, 'ERR_UNKNOWN_BUILTIN_MODULE')
    assert.equal(existsSync(join(workdir, 'w.txt')), false)
    assert.equal(existsSync(join(root, 'x.db')), false)
  })
  test('stops endless loops, runaway memory and cancelled calls', async () => {
    assert.match((await node('while (true) {}', { timeout_seconds: 1 })).text, /longer than 1 seconds/)
    const greedy = await node('const all = []; setInterval(() => all.push(Buffer.alloc(64 * 1024 * 1024, 1)), 20)', { timeout_seconds: 40 })
    assert.match(greedy.text, /too much memory|out of memory|failed/)
    const { id, reply } = client.send('tools/call', callParams({ runtime: 'node', code: 'while (true) {}', timeout_seconds: 40 }))
    setTimeout(() => client.notify('notifications/cancelled', { requestId: id }), 500)
    assert.match((await reply).result.content[0].text, /Cancelled/)
  })
  test('truncates large output', async () => {
    const { text } = await node('process.stdout.write("x".repeat(300000))')
    assert.match(text, /truncated/)
    assert.ok(text.length < 70_000)
  })
  test('refuses links that leave the sandbox and allows links inside it', { skip: windows && 'symlinks need privileges' }, async () => {
    mkdirSync(box('links'), { recursive: true })
    writeFileSync(join(box('links'), 'real.txt'), 'real')
    symlinkSync('real.txt', join(box('links'), 'inner'))
    assert.match((await node('console.log(require("fs").readFileSync("inner", "utf8"))', { sandbox: 'links' })).text, /\[stdout\]\nreal/)
    symlinkSync(outside, join(box('links'), 'escape'))
    const refused = await node('console.log(require("fs").readFileSync("escape", "utf8"))', { sandbox: 'links' })
    assert.equal(refused.ok, false)
    assert.doesNotMatch(refused.text, /outside-secret/)
    symlinkSync(root, box('linked-box'))
    assert.match((await node('1', { sandbox: 'linked-box' })).text, /goes through a symbolic link/)
  })
})

describe('python', { skip: !archive && 'CODE_SANDBOX_MONTY_ARCHIVE is not set' }, () => {
  test('returns the last value and printed output', async () => {
    const { text } = await python('print("hi")\n{"total": sum(range(10)), 1: [1, 2]}')
    assert.match(text, /\[stdout\]\nhi/)
    assert.match(text, /\[result\]\n\{"1":\[1,2\],"total":45\}|\[result\]\n\{"total":45,"1":\[1,2\]\}/)
  })
  test('shares files with node', async () => {
    await node('require("fs").writeFileSync("n.json", JSON.stringify({ n: 20 }))', { sandbox: 'shared' })
    assert.match((await python('import json\nopen("p.txt", "w").write("from python")\njson.loads(open("n.json").read())["n"] + 1', { sandbox: 'shared' })).text, /\[result\]\n21[\s\S]*p\.txt/)
    assert.match((await node('console.log(require("fs").readFileSync("p.txt", "utf8"))', { sandbox: 'shared' })).text, /from python/)
  })
  test('cannot leave its directory or read the environment', async () => {
    for (const code of [`open(${JSON.stringify(outside)}).read()`, 'open("../other/x").read()', 'open("../../../project.txt").read()',
      'import os\nos.environ["SANDBOX_TEST_SECRET"]', 'import subprocess']) {
      const { ok, text } = await python(code)
      assert.equal(ok, false, code)
      assert.doesNotMatch(text, /outside-secret|other-sandbox|project-file|host-secret/)
    }
  })
  test('stops endless loops, long sleeps, runaway memory and cancelled calls', async () => {
    assert.match((await python('while True:\n    pass', { timeout_seconds: 1 })).text, /longer than 1 seconds/)
    assert.match((await python('import time\ntime.sleep(30)', { timeout_seconds: 1 })).text, /longer than 1 seconds|failed/)
    assert.match((await python('x = []\nwhile True:\n    x.append("a" * 1000000)', { timeout_seconds: 40 })).text, /too much memory/)
    const { id, reply } = client.send('tools/call', callParams({ runtime: 'python', code: 'while True:\n    pass', timeout_seconds: 40 }))
    setTimeout(() => client.notify('notifications/cancelled', { requestId: id }), 500)
    const started = Date.now()
    assert.match((await reply).result.content[0].text, /Cancelled/)
    assert.ok(Date.now() - started < 5000)
    assert.match((await python('1 + 1')).text, /\[result\]\n2/)
  })
})
