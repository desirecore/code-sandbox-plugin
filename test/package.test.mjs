import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { definition } from '../scripts/manifest.mjs'
import { entries } from '../src/runtimes/unpack.mjs'
import { listTools } from '../src/tool.mjs'

const json = name => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'))

test('app.json is up to date', () => assert.deepEqual(json('app.json'), definition()))
test('declared tools match the server', () => assert.deepEqual(json('tools.json').toolNames, listTools().map(tool => tool.name)))

test('the archive reader rejects anything but plain top-level files', () => {
  const entry = (name, type = '0') => {
    const block = Buffer.alloc(1024)
    block.write(name, 0); block.write('00000000001\0', 124); block.write(type, 156); block.write('x', 512)
    return block
  }
  assert.deepEqual([...entries(entry('monty'))].map(({ name, data }) => [name, String(data)]), [['monty', 'x']])
  for (const bad of [entry('../monty'), entry('a/b'), entry('/abs'), entry('.hidden'), entry('link', '2'), entry('monty').subarray(0, 512)]) {
    assert.throws(() => [...entries(bad)], /Unexpected entry/)
  }
})
