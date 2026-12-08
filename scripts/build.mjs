// Builds a standalone dist/ folder that can be started with
//   node --env-file-if-exists=.env server/server.js
// The project has no third-party runtime dependencies, so the build is a copy
// of the server, the static client (maps, flags, textures) and the manifests.

import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.join(ROOT, 'dist')

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch (error) {
    return ''
  }
}

async function main() {
  await rm(DIST, { recursive: true, force: true })
  await mkdir(path.join(DIST, 'data'), { recursive: true })
  await cp(path.join(ROOT, 'server'), path.join(DIST, 'server'), { recursive: true })
  await cp(path.join(ROOT, 'public'), path.join(DIST, 'public'), { recursive: true })
  await cp(path.join(ROOT, '.env.example'), path.join(DIST, '.env.example'))
  await cp(path.join(ROOT, 'README.md'), path.join(DIST, 'README.md'))

  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
  const manifest = {
    name: pkg.name,
    version: pkg.version,
    private: true,
    type: 'module',
    description: pkg.description,
    engines: pkg.engines,
    dependencies: pkg.dependencies || {},
    scripts: {
      start: 'node --env-file-if-exists=.env server/server.js',
    },
  }
  await writeFile(path.join(DIST, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  const commit = git(['rev-parse', 'HEAD'])
  const subject = git(['log', '-1', '--pretty=%s'])
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const builtAt = new Date().toISOString()
  const info = [
    `name=${manifest.name}`,
    `version=${manifest.version}`,
    `builtAt=${builtAt}`,
    `commit=${commit || 'unknown'}`,
    `branch=${branch || 'unknown'}`,
    `subject=${subject || 'unknown'}`,
    `node=${process.version}`,
  ].join('\n')
  await writeFile(path.join(DIST, 'BUILD-INFO'), `${info}\n`)

  const dependencies = [
    'Runtime dependencies: none (Node.js built-in modules only).',
    `Node.js engine: ${manifest.engines.node}`,
    'Static assets: public/index.html, public/js/*, public/data/* (maps, flags, textures).',
    'Data directory: data/world-state.json (created on first write).',
  ].join('\n')
  await writeFile(path.join(DIST, 'DEPENDENCIES.txt'), `${dependencies}\n`)

  process.stdout.write(`[build] dist ready\n${info}\n`)
}

main().catch((error) => {
  process.stderr.write(`[build] failed: ${error.message}\n`)
  process.exitCode = 1
})
