/** 沙箱目录：每个沙箱是工作目录下 .desirecore/sandboxes/ 里的一个独立目录，文件保留到下次运行。 */
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

const MAX_ENTRIES = 20_000
const MAX_REPORTED = 50
// Windows 的保留设备名不能作目录名
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/

export class SandboxError extends Error {}

/** 不跟随链接；只有真正缺失才允许创建。 */
function existingEntry(path) {
  try { return lstatSync(path) } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

function requireSandboxDirectory(base, path) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new SandboxError('The sandbox directory goes through a symbolic link or is not a directory.')
  const actual = realpathSync.native(path)
  const within = relative(base, actual)
  if (actual !== path || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) {
    throw new SandboxError('The sandbox directory goes through a symbolic link.')
  }
}

/** 每次只创建一个已核验父目录下的子目录；EEXIST 时也重新核验。 */
function ensureSandboxDirectory(base, parent, segment) {
  requireSandboxDirectory(base, parent)
  const dir = join(parent, segment)
  if (!existingEntry(dir)) {
    requireSandboxDirectory(base, parent)
    try { mkdirSync(dir) } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  requireSandboxDirectory(base, dir)
  return dir
}

function ensureSandboxIgnore(base, root) {
  requireSandboxDirectory(base, root)
  const ignore = join(root, '.gitignore')
  const check = stat => {
    if (stat.isSymbolicLink() || !stat.isFile()) throw new SandboxError('The sandbox .gitignore is not a regular file.')
  }
  const existing = existingEntry(ignore)
  if (existing) { check(existing); return }
  requireSandboxDirectory(base, root)
  let fd
  try {
    fd = openSync(ignore, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o666)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    requireSandboxDirectory(base, root)
    check(lstatSync(ignore))
    return
  }
  try { writeFileSync(fd, '*\n') } finally { closeSync(fd) }
}

export function openSandbox(workdir, name) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) || RESERVED.test(name)) throw new SandboxError('Invalid sandbox name.')
  let base
  try { base = realpathSync.native(workdir) } catch { throw new SandboxError('The working directory does not exist.') }
  const desirecore = ensureSandboxDirectory(base, base, '.desirecore')
  const root = ensureSandboxDirectory(base, desirecore, 'sandboxes')
  const dir = ensureSandboxDirectory(base, root, name)
  ensureSandboxIgnore(base, root)
  return dir
}

/**
 * 列出沙箱里的普通文件及其大小与修改时间，同时拒绝指向沙箱外的符号链接：Node 的权限模型会跟随它们读写外部文件。
 * 沙箱里的代码自己建不了符号链接，只可能是从外面放进来的。
 */
export function scan(dir) {
  const files = new Map()
  const pending = [dir]
  let count = 0
  while (pending.length) {
    const current = pending.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (++count > MAX_ENTRIES) throw new SandboxError(`The sandbox holds more than ${MAX_ENTRIES} files.`)
      const path = join(current, entry.name)
      const name = relative(dir, path).split(sep).join('/')
      // Windows 的目录联接（junction）也由 lstat 报告为符号链接
      if (lstatSync(path).isSymbolicLink()) {
        let target
        try { target = relative(dir, realpathSync.native(path)) } catch { target = '..' }
        if (target === '..' || target.startsWith('..' + sep) || isAbsolute(target)) {
          throw new SandboxError(`"${name}" is a symbolic link that leaves the sandbox. Remove it or copy the real file in.`)
        }
      } else if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) {
        const { size, mtimeMs } = statSync(path)
        files.set(name, { size, mtimeMs })
      }
    }
  }
  return files
}

/** 运行前后的文件差异，给调用方看这次写了什么。 */
export function changes(before, after) {
  const written = [...after].filter(([name, now]) => {
    const old = before.get(name)
    return !old || old.size !== now.size || old.mtimeMs !== now.mtimeMs
  }).map(([name, { size }]) => `${name} (${size} bytes)`)
  const removed = [...before.keys()].filter(name => !after.has(name))
  const limit = list => list.length > MAX_REPORTED
    ? [...list.slice(0, MAX_REPORTED), `… and ${list.length - MAX_REPORTED} more`] : list
  return { written: limit(written.sort()), removed: limit(removed.sort()) }
}
