/** 打包 DesireCore 可安装的 ZIP。一个包适用于全部平台，运行环境的大文件由宿主按需下载，不在包里。 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { zipSync } from 'fflate'
import { definition as currentDefinition } from './manifest.mjs'

// 首个支持插件自带智能体工具服务和按需下载文件的 DesireCore 版本。
const minimumClientVersion = '10.0.226'
const root = resolve(import.meta.dirname, '..')
const out = resolve(process.argv[2] ?? join(root, 'dist'))
const sha256 = data => createHash('sha256').update(data).digest('hex')
const names = [
  'LICENSE', 'README.md', 'install.md', 'package.json', 'app.json', 'runtime.json', 'tools.json',
  ...readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')),
].sort()
const contents = Object.fromEntries(names.map(name => [name, readFileSync(join(root, name))]))
const definition = JSON.parse(contents['app.json'])
if (!isDeepStrictEqual(definition, currentDefinition())) throw new Error('app.json is out of date. Run npm run manifest.')

const files = names.map(path => ({
  path, sha256: sha256(contents[path]), size: contents[path].length, role: path === 'LICENSE' ? 'license' : path.endsWith('.md') ? 'documentation' : 'runtime',
}))
contents['app-release.json'] = Buffer.from(JSON.stringify({
  schemaVersion: 1, canonicalization: 'app-release-c14n-v1', definition,
  delivery: { type: 'native-app', runtimeInstructionsPath: 'install.md' },
  files, source: { kind: 'worktree', sha256: sha256(JSON.stringify(files)) },
  supportedPlatforms: ['darwin', 'linux', 'win32'], minimumClientVersion, requiredCapabilities: [],
}, null, 2) + '\n')

const archive = zipSync(Object.fromEntries(Object.keys(contents).sort()
  .map(name => [name, [contents[name], { mtime: new Date(2000, 0, 1), os: 0 }]])), { level: 9 })
const name = `code-sandbox-${definition.version}.zip`
mkdirSync(out, { recursive: true })
writeFileSync(join(out, name), archive)
writeFileSync(join(out, `${name}.sha256`), `${sha256(archive)}  ${name}\n`)
console.log(`${name} ${archive.length} ${sha256(archive)}`)
