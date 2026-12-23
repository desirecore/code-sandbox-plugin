/** 生成 app.json。改了 runtime.json、tools.json 或版本号后运行。 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const file = name => new URL(`../${name}`, import.meta.url)
const ref = path => ({ path, sha256: createHash('sha256').update(readFileSync(file(path))).digest('hex') })

export const definition = () => ({
  id: 'code-sandbox',
  name: '代码沙箱',
  productKind: 'plugin',
  version: JSON.parse(readFileSync(file('package.json'), 'utf8')).version,
  entrypoints: [],
  placementPolicy: { showInMyApps: false, allowNavPin: false, allowAgentBinding: false },
  extension: {
    apiVersion: '1.0.0',
    hosts: ['agent-service'],
    runtime: { kind: 'service', protocol: 'mcp', descriptorRef: ref('runtime.json') },
    contributes: [{ id: 'sandbox', point: 'tools', contractVersion: 1, definitionRef: ref('tools.json') }],
  },
})

if (import.meta.main) writeFileSync(file('app.json'), JSON.stringify(definition(), null, 2) + '\n')
