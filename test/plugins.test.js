import test from 'node:test'
import assert from 'node:assert/strict'
import { Expose } from '../src/Expose.js'
import { createAutoplay } from '../src/plugins/autoplay.js'
import { createDownload } from '../src/plugins/download.js'

test('a failed plugin installation is atomic', () => {
  const gallery = new Expose([])
  assert.throws(() => gallery.use({
    name: 'plugin',
    install(context) {
      context.toolbar.add({ name: 'owned-button', icon: '', onClick() {} })
      context.on('open', () => {})
      throw new Error('installation failed')
    },
  }), /installation failed/)

  assert.doesNotThrow(() => gallery.use({ name: 'plugin', install() {} }))
  assert.equal(gallery.getPlugin('plugin')?.name, 'plugin')
  gallery.destroy()
})

test('a failed plugin releases only its own copy of a shared callback', () => {
  const gallery = new Expose([])
  let calls = 0
  const handler = () => calls++
  try {
    gallery.on('slides:change', handler)
    assert.throws(() => gallery.use({ name: 'failed', install(ctx) {
      ctx.on('slides:change', handler)
      throw new Error('failed')
    } }), /failed/)
    gallery.addSlide({ src: '/first.jpg' })
    assert.equal(calls, 1)
    gallery.use({ name: 'ok', install(ctx) {
      ctx.on('slides:change', handler)
      ctx.on('slides:change', handler)
    } })
    gallery.addSlide({ src: '/second.jpg' })
    assert.equal(calls, 3)
  } finally { gallery.destroy() }
})

test('plugin callbacks in a pending event snapshot cannot run after teardown', () => {
  const gallery = new Expose([])
  const calls = []
  gallery.on('slides:change', () => gallery.destroy())
  gallery.use({
    name: 'probe',
    install(ctx) {
      ctx.on('slides:change', () => calls.push('on'))
      ctx.once('slides:change', () => calls.push('once'))
    },
    destroy() { calls.push('destroy') },
  })
  gallery.addSlide({ src: '/a.jpg' })
  assert.deepEqual(calls, ['destroy'])
})

test('a nested installation cannot overwrite a plugin of the same name', () => {
  const gallery = new Expose([])
  const nested = { name: 'duplicate', install() {} }
  let duplicateError
  const plugin = {
    name: 'duplicate',
    install() {
      try { gallery.use(nested) } catch (error) { duplicateError = error }
    },
  }
  const other = new Expose([])

  try {
    gallery.use(plugin)
    assert.match(duplicateError?.message ?? '', /already installed/)
    assert.equal(gallery.getPlugin('duplicate'), plugin)
    assert.doesNotThrow(() => other.use(nested))
  } finally {
    gallery.destroy()
    other.destroy()
  }
})

test('a rejected async install is observed even if it destroys the gallery', async () => {
  const gallery = new Expose([])
  assert.throws(() => gallery.use({
    name: 'async-destroy',
    async install() {
      gallery.destroy()
      throw new Error('Rejected after destruction')
    },
  }), /invalidated/)
  await new Promise(resolve => setImmediate(resolve))
})

test('plugin context preserves variadic custom events and deeply protects options', () => {
  const toolbarItem = { name: 'host', icon: 'H', onClick() {} }
  const gallery = new Expose([], { toolbar: [toolbarItem] })
  let received = null
  let toolbarMutationRejected = false
  gallery.use({
    name: 'contract',
    install(context) {
      context.on('custom:event', (...args) => { received = args })
      context.emit('custom:event', 1, 2)
      try { context.options.toolbar[0].name = 'mutated' } catch { toolbarMutationRejected = true }
    },
  })
  assert.deepEqual(received, [1, 2])
  assert.equal(toolbarMutationRejected, true)
  assert.equal(toolbarItem.name, 'host')
  gallery.destroy()
})

test('slide metadata and source flags reject coercive values', () => {
  assert.throws(() => new Expose([{ src: '/image.jpg', alt: 1 }]), TypeError)
  assert.throws(() => new Expose([{ src: { url: '/video.mp4', type: 'video', autoplay: 'yes' } }]), TypeError)
  assert.throws(() => new Expose([{ src: '/image.jpg', download: {} }]), TypeError)
})

test('a plugin instance has one owner and can be reused after destroy', () => {
  const plugin = { name: 'single-owner', install() {} }
  const first = new Expose([])
  const second = new Expose([])
  first.use(plugin)
  assert.throws(() => second.use(plugin), /already owned/)
  first.destroy()
  assert.doesNotThrow(() => second.use(plugin))
  second.destroy()
})

for (const action of ['close', 'destroy']) test('aborting download cannot restart it during ' + action, async t => {
  const plugin = createDownload()
  let open = true, close, nested
  const fetch = t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    signal.addEventListener('abort', () => { nested = plugin.download() }, { once: true })
    return Promise.resolve({ ok: false, status: 404 })
  })
  plugin.install({
    isOpen: () => open,
    getSlide: () => ({ src: 'https://example.test/image.jpg', download: true }),
    toolbar: { add() {}, remove() {} },
    on(event, handler) { if (event === 'close') close = handler; return () => {} },
  })
  try {
    const pending = plugin.download()
    if (action === 'close') { open = false; close() }
    else plugin.destroy()
    await Promise.all([pending, nested, plugin.download()])
    assert.equal(fetch.mock.callCount(), 1)
  } finally { plugin.destroy() }
})

test('download request is aborted when the gallery closes', async () => {
  const handlers = new Map()
  let aborted = false
  const previousFetch = globalThis.fetch
  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      aborted = true
      reject(new DOMException('Aborted', 'AbortError'))
    }, { once: true })
  })
  const plugin = createDownload()
  try {
    plugin.install({
      getSlide: () => ({ src: 'https://example.test/image.jpg', download: true }),
      resolveType: () => 'image',
      toolbar: { add() {}, remove() {} },
      on(event, handler) {
        handlers.set(event, handler)
        return () => handlers.delete(event)
      },
    })
    const pending = plugin.download()
    await Promise.resolve()
    handlers.get('close')?.()
    await pending
    assert.equal(aborted, true)
  } finally {
    plugin.destroy()
    globalThis.fetch = previousFetch
  }
})

test('autoplay keeps its toolbar toggle inactive when there is only one slide', () => {
  let toggleState = null
  const plugin = createAutoplay()
  plugin.install({
    getSlideCount: () => 1,
    isOpen: () => true,
    emit() {},
    on: () => () => {},
    toolbar: {
      add() {},
      remove() {},
      setToggleState(_name, active) { toggleState = active },
    },
  })

  assert.equal(plugin.start(), false)
  assert.equal(plugin.isActive(), false)
  assert.equal(toggleState, false)
  plugin.destroy()
})

test('toolbar collisions are rejected at configuration and plugin installation time', () => {
  const button = { name: 'shared-action', icon: 'x', onClick() {} }
  assert.throws(() => new Expose([], { toolbar: [button, button] }), /duplicate toolbar item/)
  const gallery = new Expose([], { toolbar: [button] })
  const conflicting = {
    name: 'conflicting-plugin',
    install(context) {
      context.toolbar.add({ name: 'shared-action', icon: 'P', onClick() {} })
    },
  }
  assert.throws(() => gallery.use(conflicting), /already registered/)
  assert.equal(gallery.getPlugin(conflicting.name), undefined)
  assert.doesNotThrow(() => gallery.use({ name: 'valid-after-failure', install() {} }))
  gallery.destroy()
})

test('asynchronous plugin installation is rejected rather than silently detached', () => {
  const gallery = new Expose([])
  const rejected = Promise.reject(new Error('asynchronous installation rejected'))
  void rejected.catch(() => {}) // do not let the intentionally rejected fixture escape the test
  const faulty = {
    name: 'async-install',
    install(context) {
      context.on('open', () => {})
      context.toolbar.add({ name: 'transient', icon: 'x', onClick() {} })
      return rejected
    },
  }
  try {
    assert.throws(() => gallery.use(faulty), /synchronous|Promise|async/i)
    assert.equal(gallery.getPlugin('async-install'), undefined)
    assert.doesNotThrow(() => gallery.use({ name: 'fresh', install() {} }))
  } finally { gallery.destroy() }
})

test('autoplay stops immediately when slides are reduced to one', () => {
  const listeners = new Map()
  const state = { count: 3, index: 0, open: true }
  const changes = []
  const plugin = createAutoplay({ interval: 10000 })
  plugin.install({
    options: { loop: false },
    isOpen: () => state.open,
    getSlideCount: () => state.count,
    getIndex: () => state.index,
    next: async () => {},
    emit: event => changes.push(event),
    on(event, handler) { listeners.set(event, handler); return () => listeners.delete(event) },
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  try {
    assert.equal(plugin.start(), true)
    state.count = 1
    listeners.get('slides:change')?.()
    assert.equal(plugin.isActive(), false)
    assert.equal(changes.filter(event => event === 'autoplay:stop').length, 1)
  } finally { plugin.destroy() }
})

test('long autoplay intervals wait for the full delay without overflowing the native timer', async t => {
  const timers = new Map()
  const view = {
    setTimeout(callback, delay) { timers.set(callback, delay); return callback },
    clearTimeout(callback) { timers.delete(callback) },
  }
  let moves = 0
  const player = createAutoplay({ interval: 2 ** 31 + 49 })
  player.install({
    options: { loop: true, ownerDocument: { defaultView: view } },
    isOpen: () => true, getSlideCount: () => 2,
    next: async () => { moves++ },
    emit() {}, on() { return () => {} },
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  t.after(() => player.destroy())
  const elapse = async delay => {
    assert.deepEqual([...timers.values()], [delay])
    const [callback] = timers.keys()
    timers.delete(callback)
    await callback()
  }
  player.start()
  await elapse(2147483647)
  assert.equal(moves, 0)
  await elapse(50)
  assert.equal(moves, 1)
  await elapse(2147483647)
  player.stop()
  assert.equal(timers.size, 0)
})

function autoplaySession(t) {
  const timers = new Map()
  let nextId = 0
  const view = {
    setTimeout(callback) { timers.set(++nextId, callback); return nextId },
    clearTimeout(id) { timers.delete(id) },
  }
  let fail, complete
  const first = new Promise((resolve, reject) => { complete = resolve; fail = reject })
  const listeners = new Map()
  const events = []
  const player = createAutoplay()
  t.mock.method(console, 'error', () => {})
  player.install({
    options: { loop: true, ownerDocument: { defaultView: view } },
    isOpen: () => true,
    getSlideCount: () => 2,
    next: () => first,
    emit: name => events.push(name),
    on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name) },
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  t.after(() => player.destroy())
  player.start()
  const tick = timers.get(1)
  timers.delete(1)
  return { player, timers, events, listeners, fail, complete, pending: tick() }
}

test('autoplay waits for navigation to finish even if the slide changes first', async t => {
  const { timers, listeners, complete, pending } = autoplaySession(t)
  listeners.get('slide:change')()
  listeners.get('slides:change')()
  assert.equal(timers.size, 0)
  complete()
  await pending
  assert.deepEqual([...timers.keys()], [2])
  listeners.get('slide:change')()
  assert.deepEqual([...timers.keys()], [3])
})

test('an earlier navigation failure cannot stop a restarted autoplay session', async t => {
  const { player, timers, events, fail, pending } = autoplaySession(t)
  player.stop()
  player.start()
  fail(new Error('previous navigation failed'))
  await pending
  assert.equal(player.isActive(), true)
  assert.deepEqual([...timers.keys()], [2])
  assert.deepEqual(events, ['autoplay:start', 'autoplay:stop', 'autoplay:start'])
})

test('autoplay stops and reports a rejected navigation', async () => {
  const events = []
  const failures = []
  const previousError = console.error
  const player = createAutoplay({ interval: 1 })
  player.install({
    options: { loop: true },
    isOpen: () => true,
    getSlideCount: () => 2,
    getIndex: () => 0,
    next: async () => { throw new Error('navigation failed') },
    emit: name => events.push(name),
    on() { return () => {} },
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  console.error = (...args) => failures.push(args)
  try {
    assert.equal(player.start(), true)
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(player.isActive(), false)
    assert.equal(events.filter(name => name === 'autoplay:stop').length, 1)
    assert.equal(failures.length, 1)
    assert.match(failures[0][0], /autoplay navigation failed/)
  } finally {
    player.destroy()
    console.error = previousError
  }
})

test('async failures from plugin destroy do not escape as unhandled rejections', async () => {
  const previousError = console.error
  const logged = []
  console.error = (...args) => logged.push(args)
  const gallery = new Expose([], {
    plugins: [{
      name: 'rejected-destroy',
      install() {},
      destroy() { return Promise.reject(new Error('teardown rejected')) },
    }],
  })
  try {
    assert.doesNotThrow(() => gallery.destroy())
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(logged.length, 1)
    assert.match(logged[0][0], /failed to destroy/)
    assert.match(logged[0][1].message, /teardown rejected/)
  } finally {
    console.error = previousError
    gallery.destroy()
  }
})

test('failed plugin install preserves its original error despite async destroy failure', async () => {
  const gallery = new Expose([])
  try {
    assert.throws(() => gallery.use({
      name: 'failed-with-teardown',
      install() { throw new Error('install failed') },
      destroy() { return Promise.reject(new Error('teardown failed')) },
    }), /install failed/)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(gallery.getPlugin('failed-with-teardown'), undefined)
  } finally { gallery.destroy() }
})

test('failed plugin installation revokes its captured context', () => {
  const gallery = new Expose([{ src: '/a.jpg' }])
  let captured
  assert.throws(() => gallery.use({
    name: 'failed-context',
    install(context) {
      captured = context
      context.toolbar.add({ name: 'owned-before-failure', icon: 'x', onClick() {} })
      throw new Error('failed install')
    },
  }), /failed install/)
  try {
    assert.throws(() => captured.on('open', () => {}), /inactive|destroyed/i)
    assert.throws(() => captured.once('open', () => {}), /inactive|destroyed/i)
    assert.throws(() => captured.emit('open'), /inactive|destroyed/i)
    assert.throws(() => captured.toolbar.add({ name: 'resurrected', icon: 'x', onClick() {} }), /inactive|destroyed/i)
    assert.throws(() => captured.gestures.setSwipeBlocked(true), /inactive|destroyed/i)
    assert.doesNotThrow(() => gallery.use({ name: 'healthy', install() {} }))
  } finally { gallery.destroy() }
})

test('destroy revokes the plugin context and cannot restart subscriptions', () => {
  let captured
  const gallery = new Expose([])
  gallery.use({ name: 'captured-context', install(ctx) { captured = ctx } })
  gallery.destroy()
  assert.throws(() => captured.on('custom:event', () => {}), /inactive|destroyed/i)
  assert.throws(() => captured.toolbar.add({ name: 'resurrected', icon: 'x', onClick() {} }), /inactive|destroyed/i)
  assert.throws(() => captured.gestures.setSwipeBlocked(true), /inactive|destroyed/i)
})

test('plugin installation that destroys the owner is rolled back atomically', () => {
  const gallery = new Expose([])
  let cleanupCalls = 0
  const plugin = {
    name: 'destroy-during-install',
    install() { gallery.destroy() },
    destroy() { cleanupCalls++ },
  }
  assert.throws(() => gallery.use(plugin), /destroy|install|inactive/i)
  assert.equal(cleanupCalls, 1, 'failed installation must release plugin resources')
  assert.equal(gallery.getPlugin(plugin.name), undefined)
  const replacement = new Expose([])
  try {
    assert.doesNotThrow(() => replacement.use(plugin), 'failed installation leaked global plugin ownership')
  } finally { replacement.destroy() }
})

test('plugin cleanup continues if the application error reporter throws', t => {
  const gallery = new Expose([])
  const successor = new Expose([])
  let detached = false
  const reusable = { name: 'reusable', install() {}, destroy() { detached = true } }

  t.mock.method(console, 'error', () => { throw new Error('application logger failed') })
  t.after(() => successor.destroy())
  gallery.use(reusable)
  gallery.use({
    name: 'failing',
    install() {},
    destroy() { throw new Error('extension cleanup failed') },
  })

  assert.doesNotThrow(() => gallery.destroy())
  assert.equal(detached, true)
  assert.doesNotThrow(() => successor.use(reusable))
})
