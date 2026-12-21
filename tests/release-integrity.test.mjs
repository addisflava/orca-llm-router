// Guard against release artifacts where a worker module is truncated or a
// relative import target is left out of the tag (see issue #19).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const workerDir = join(rootDir, 'worker')

function listModules(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listModules(path))
    else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(path)
  }
  return files
}

test('every worker module parses', () => {
  const files = listModules(workerDir)
  assert.ok(files.length > 0, 'no worker modules found')
  for (const file of files) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    assert.equal(result.status, 0, `node --check failed for ${relative(rootDir, file)}:\n${result.stderr}`)
  }
})

test('every relative import in the worker resolves to a file', () => {
  const specifier = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g
  for (const file of listModules(workerDir)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(specifier)) {
      const target = resolve(dirname(file), match[1])
      assert.ok(
        existsSync(target) && statSync(target).isFile(),
        `${relative(rootDir, file)} imports missing file ${match[1]}`
      )
    }
  }
})
