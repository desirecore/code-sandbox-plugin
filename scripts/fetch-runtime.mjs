/** 开发与 CI 用：按 runtime.json 下载本平台的运行环境到 .cache/，输出归档路径。在 DesireCore 里由宿主下载。 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '..')
const [asset] = JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')).assets
const file = asset.platforms[`${process.platform}-${process.arch}`]
if (!file) throw new Error(`No ${asset.id} build for ${process.platform}-${process.arch}.`)
const dir = join(root, '.cache', file.sha256.slice(0, 16))
const path = join(dir, `${asset.id}.tar`)
if (!existsSync(path)) {
  const response = await fetch(file.url)
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`)
  const data = zstdDecompressSync(Buffer.from(await response.arrayBuffer()))
  if (data.length !== file.size || createHash('sha256').update(data).digest('hex') !== file.sha256) throw new Error('Checksum mismatch.')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path, data)
}
console.log(path)
