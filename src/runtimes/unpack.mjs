/** 解开 monty-builds 的归档。归档由宿主按固定摘要校验过；这里只接受平铺的普通文件。 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const BLOCK = 512

export function unpack(archive) {
  const parent = dirname(archive)
  const target = join(parent, 'unpacked')
  if (existsSync(target)) return target
  mkdirSync(parent, { recursive: true })
  const staged = mkdtempSync(join(parent, '.unpack-'))
  try {
    for (const { name, data } of entries(readFileSync(archive))) {
      writeFileSync(join(staged, name), data, { flag: 'wx' })
      if (name === 'monty') chmodSync(join(staged, name), 0o755)
    }
    try { renameSync(staged, target) } catch (error) { if (!existsSync(target)) throw error }
    return target
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
}

export function* entries(tar) {
  for (let offset = 0; offset + BLOCK <= tar.length;) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every(byte => byte === 0)) return
    const text = (start, length) => header.toString('latin1', start, start + length).replace(/\0.*$/s, '')
    const name = text(0, 100)
    const size = Number.parseInt(text(124, 12).trim(), 8)
    const type = text(156, 1) || '0'
    if (type !== '0' || text(345, 155) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !Number.isSafeInteger(size)
      || offset + BLOCK + size > tar.length) throw new Error('Unexpected entry in the runtime archive.')
    yield { name, data: tar.subarray(offset + BLOCK, offset + BLOCK + size) }
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK
  }
}
