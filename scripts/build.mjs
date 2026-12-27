import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, cpSync, mkdirSync, existsSync } from 'node:fs'
import { extname } from 'node:path'

const contentTypes = {
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
}
const assets = {}
for (const file of readdirSync('dist/client', { recursive: true })) {
  const mime = contentTypes[extname(file)]
  if (mime) assets['/' + file] = [mime, readFileSync('dist/client/' + file).toString('base64')]
}
const revision = existsSync('.git')
  ? execFileSync('git', ['rev-parse', 'HEAD']).toString().trim()
  : 'source'
mkdirSync('dist/.openai', { recursive: true })
cpSync('.openai/hosting.json', 'dist/.openai/hosting.json')
await build({
  entryPoints: ['src/server.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  outfile: 'dist/server.js',
})
await build({
  entryPoints: ['src/worker.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  minify: true,
  outfile: 'dist/server/index.js',
  define: { STATIC_ASSETS: JSON.stringify(assets), BUILD_REVISION: JSON.stringify(revision) },
})
