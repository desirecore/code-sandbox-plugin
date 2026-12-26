import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openSandbox, SandboxError, scan } from '../src/sandbox.mjs'

const windows = process.platform === 'win32'
function fixture(t) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sandbox-path-safety-')))
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))
  const project = join(base, 'project')
  const outside = join(base, 'outside')
  const metadata = join(project, '.desirecore')
  const root = join(metadata, 'sandboxes')
  mkdirSync(project)
  mkdirSync(outside)
  writeFileSync(join(outside, 'sentinel'), 'synthetic sentinel')
  return { project, outside, metadata, root }
}
const dirLink = (target, link) => symlinkSync(target, link, windows ? 'junction' : 'dir')
function fileLink(t, target, link) {
  try { symlinkSync(target, link, 'file'); return true } catch (error) {
    if (!windows || !['EPERM', 'EACCES'].includes(error?.code)) throw error
    t.skip(`Windows file symlink creation needs privileges (${error.code})`)
    return false
  }
}
function refusesWithoutChangingOutside(call, outside) {
  let caught
  try { call() } catch (error) { caught = error }
  assert.deepEqual(readdirSync(outside).sort(), ['sentinel'], 'must not create anything outside the working directory before rejecting')
  assert.equal(readFileSync(join(outside, 'sentinel'), 'utf8'), 'synthetic sentinel')
  assert.ok(caught instanceof SandboxError, `expected SandboxError, got ${String(caught)}`)
}

test('creates ordinary directories and preserves the existing regular ignore and sandbox files', t => {
  const { project, root } = fixture(t)
  const box = openSandbox(project, 'sample')
  assert.equal(box, join(root, 'sample'))
  assert.equal(lstatSync(box).isDirectory(), true)
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), '*\n')
  writeFileSync(join(root, '.gitignore'), 'custom\n')
  writeFileSync(join(box, 'keep.txt'), 'kept')
  assert.equal(openSandbox(project, 'sample'), box)
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), 'custom\n')
  assert.equal(readFileSync(join(box, 'keep.txt'), 'utf8'), 'kept')
})

for (const segment of ['metadata', 'root', 'box']) {
  test(`rejects a pre-existing ${segment} directory link before changing its external target`, t => {
    const { project, metadata, root, outside } = fixture(t)
    const box = join(root, 'sample')
    if (segment === 'root') mkdirSync(metadata)
    if (segment === 'box') mkdirSync(root, { recursive: true })
    const link = { metadata, root, box }[segment]
    dirLink(outside, link)
    refusesWithoutChangingOutside(() => openSandbox(project, 'sample'), outside)
    assert.equal(lstatSync(link).isSymbolicLink(), true)
  })
}

test('rejects linked parent even when its target remains inside the working directory', t => {
  const { project, metadata } = fixture(t)
  const target = join(project, 'other')
  mkdirSync(target)
  dirLink(target, metadata)
  assert.throws(() => openSandbox(project, 'sample'), SandboxError)
  assert.deepEqual(readdirSync(target), [])
})

test('rejects a dangling ignore link without creating its external target', t => {
  const { project, root, outside } = fixture(t)
  mkdirSync(root, { recursive: true })
  const ignore = join(root, '.gitignore')
  const target = join(outside, 'must-not-exist')
  if (!fileLink(t, target, ignore)) return
  assert.equal(lstatSync(ignore).isSymbolicLink(), true)
  assert.equal(existsSync(target), false)
  refusesWithoutChangingOutside(() => openSandbox(project, 'sample'), outside)
  assert.equal(lstatSync(ignore).isSymbolicLink(), true)
  assert.equal(existsSync(target), false)
})

test('rejects an existing ignore link without touching its target', t => {
  const { project, root, outside } = fixture(t)
  mkdirSync(root, { recursive: true })
  const ignore = join(root, '.gitignore')
  if (!fileLink(t, join(outside, 'sentinel'), ignore)) return
  refusesWithoutChangingOutside(() => openSandbox(project, 'sample'), outside)
  assert.equal(lstatSync(ignore).isSymbolicLink(), true)
})

test('rejects non-directory metadata and preserves its file', t => {
  const { project, metadata } = fixture(t)
  writeFileSync(metadata, 'not a directory')
  assert.throws(() => openSandbox(project, 'sample'), SandboxError)
  assert.equal(readFileSync(metadata, 'utf8'), 'not a directory')
})

test('rejects a nonregular ignore entry without replacing it', t => {
  const { project, root } = fixture(t)
  const ignore = join(root, '.gitignore')
  mkdirSync(ignore, { recursive: true })
  assert.throws(() => openSandbox(project, 'sample'), SandboxError)
  assert.equal(lstatSync(ignore).isDirectory(), true)
})

test('keeps existing scan policy for inside and outside directory links', t => {
  const { project, outside } = fixture(t)
  const box = openSandbox(project, 'sample')
  const inner = join(box, 'inner')
  mkdirSync(inner)
  dirLink(inner, join(box, 'inside-link'))
  writeFileSync(join(inner, 'keep.txt'), 'kept')
  assert.deepEqual([...scan(box).keys()], ['inner/keep.txt'])
  dirLink(outside, join(box, 'outside-link'))
  assert.throws(() => scan(box), SandboxError)
})
