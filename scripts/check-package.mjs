import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const npm = process.env.npm_execpath
if (!npm) throw new Error('Run this check with npm run test:package')
const root = fileURLToPath(new URL('../', import.meta.url))
const compiler = createRequire(import.meta.url).resolve('typescript/lib/tsc.js')
const consumer = await mkdtemp(join(tmpdir(), 'expose-package-'))

try {
  const [pack] = JSON.parse(execFileSync(process.execPath, [
    npm, 'pack', '--json', '--pack-destination', consumer,
  ], { cwd: root, encoding: 'utf8' }))
  const files = pack.files.map(({ path }) => path)
  for (const required of ['dist/src/index.js', 'dist/src/index.d.ts', 'dist/styles/expose.css', 'LICENSE']) {
    assert.ok(files.includes(required), `${required} is missing from the archive`)
  }
  assert.ok(files.every(path => path.startsWith('dist/')
    || ['package.json', 'README.md', 'README.ru.md', 'LICENSE'].includes(path)))

  await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  execFileSync(process.execPath, [
    npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', join(consumer, pack.filename),
  ], { cwd: consumer, stdio: 'inherit' })

  await writeFile(join(consumer, 'runtime.mjs'), `
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AnimationManager, Expose, createZoom, exposeStylesUrl } from '@shelamkoff/expose'

assert.equal(typeof createZoom, 'function')
assert.ok(AnimationManager.get('blinds'))
assert.equal(exposeStylesUrl, import.meta.resolve('@shelamkoff/expose/styles.css'))
assert.ok(readFileSync(new URL(exposeStylesUrl), 'utf8').includes('.expose'))
const manifest = new URL(import.meta.resolve('@shelamkoff/expose/package.json'))
assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, ${JSON.stringify(pack.version)})
const gallery = new Expose([{ src: '/photo.jpg' }])
assert.deepEqual(gallery.getSlides(), [{ src: '/photo.jpg' }])
gallery.destroy()
`)
  execFileSync(process.execPath, ['runtime.mjs'], { cwd: consumer, stdio: 'inherit' })
  await cp(join(root, 'typecheck/package-consumer.mts'), join(consumer, 'consumer.mts'))
  for (const resolution of ['NodeNext', 'Bundler']) {
    execFileSync(process.execPath, [
      compiler, '--noEmit', '--strict', '--noUncheckedSideEffectImports', '--target', 'ES2022',
      '--module', resolution === 'NodeNext' ? 'NodeNext' : 'ESNext',
      '--moduleResolution', resolution, 'consumer.mts',
    ], { cwd: consumer, stdio: 'inherit' })
    console.log(`Installed package declarations (${resolution}, strict): PASS`)
  }
  console.log(`Installed ESM, CSS and metadata: PASS (${pack.filename}, ${files.length} files, ${pack.size} bytes packed)`)
} finally {
  await rm(consumer, { recursive: true, force: true })
}
