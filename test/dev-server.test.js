import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'

test('the browser runner can identify its own ephemeral demo server', async t => {
  const host = '127.0.0.1'
  const child = fork(new URL('../scripts/dev-server.mjs', import.meta.url), {
    env: { ...process.env, HOST: host, PORT: '0' },
    silent: true,
    windowsHide: true,
  })
  t.after(() => child.kill())
  const [{ port }] = await once(child, 'message', { signal: AbortSignal.timeout(6000) })
  assert.ok(Number.isInteger(port) && port > 0)
  const response = await fetch(`http://${host}:${port}/tests/browser/lifecycle.html`)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /id="focus-origin"/)
})
