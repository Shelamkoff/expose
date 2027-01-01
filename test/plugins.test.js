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

test('public and plugin event listeners receive no receiver and explicit bindings keep their owner', () => {
  const gallery = new Expose([])
  const seen = []
  const owner = {
    calls: 0,
    handle(value) { this.calls += value },
  }
  const bound = owner.handle.bind(owner)
  let context
  try {
    gallery.on('custom:receiver', function (value) { seen.push(['gallery', this, value]) })
    gallery.once('custom:receiver', function (value) { seen.push(['gallery once', this, value]) })
    gallery.on('custom:receiver', bound)
    gallery.use({
      name: 'receiver-contract',
      install(ctx) {
        context = ctx
        ctx.on('custom:receiver', function (value) { seen.push(['plugin', this, value]) })
        ctx.once('custom:receiver', function (value) { seen.push(['plugin once', this, value]) })
        ctx.on('custom:receiver', bound)
      },
    })
    context.emit('custom:receiver', 2)
    gallery.off('custom:receiver', owner.handle)
    context.emit('custom:receiver', 3)
    gallery.off('custom:receiver', bound)
    context.emit('custom:receiver', 5)
    assert.deepEqual(seen, [
      ['gallery', undefined, 2], ['gallery once', undefined, 2],
      ['plugin', undefined, 2], ['plugin once', undefined, 2],
      ['gallery', undefined, 3], ['plugin', undefined, 3],
      ['gallery', undefined, 5], ['plugin', undefined, 5],
    ])
    // The host and plugin registrations are independently owned.
    assert.equal(owner.calls, 15)
  } finally { gallery.destroy() }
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

for (const mode of ['fulfilled Promise value', 'getter-backed thenable']) {
  test(`unsupported async install observes ${mode} once without propagating it`, async () => {
    const gallery = new Expose([])
    let reads = 0
    let calls = 0
    let receiver
    let destroyed = 0
    let retiredContext
    let inactiveWhenObserved = false
    let healthy = false
    const thenable = {
      get then() {
        reads++
        if (reads !== 1) return undefined
        return function (_resolve, reject) {
          calls++
          receiver = this
          try { retiredContext.on('open', () => {}) } catch (error) {
            inactiveWhenObserved = /inactive/.test(error.message)
          }
          reject(new Error('async install rejected'))
        }
      },
    }
    const value = {
      get then() {
        if (++reads === 1) return undefined
        throw new Error('ignored installation fulfillment was re-inspected')
      },
    }
    const plugin = {
      name: 'async-return',
      install(context) {
        context.on('open', () => {})
        context.toolbar.add({ name: 'owned-action', icon: 'x', onClick() {} })
        if (healthy) return
        retiredContext = context
        return mode === 'fulfilled Promise value' ? Promise.resolve(value) : thenable
      },
      destroy() { destroyed++ },
    }
    try {
      assert.throws(() => gallery.use(plugin), /install\(\) must be synchronous/)
      assert.equal(gallery.getPlugin(plugin.name), undefined)
      assert.equal(destroyed, 1)
      assert.throws(() => retiredContext.on('open', () => {}), /inactive/)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(reads, 1)
      if (mode === 'getter-backed thenable') {
        assert.equal(calls, 1)
        assert.equal(receiver, thenable)
        assert.equal(inactiveWhenObserved, true)
      }
      healthy = true
      assert.equal(gallery.use(plugin), gallery)
      assert.equal(gallery.getPlugin(plugin.name), plugin)
    } finally { gallery.destroy() }
    assert.equal(destroyed, 2)
  })
}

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
  let now = 0
  const view = {
    performance: { now: () => now },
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
    now += delay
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
  assert.equal(timers.size, 0)
  listeners.get('slides:change')()
  const premature = timers.get(2)
  timers.delete(2)
  await premature()
  assert.equal(timers.size, 0)
  complete()
  await pending
  assert.deepEqual([...timers.keys()], [3])
  listeners.get('slide:change')()
  assert.deepEqual([...timers.keys()], [4])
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

test('plugin rollback and unsubscribe preserve independently owned callbacks with shared identities', () => {
  const gallery = new Expose([])
  const calls = []
  const shared = value => calls.push(value)
  let publish, unsubscribe, duplicate
  gallery.on('custom:event', shared)
  gallery.use({ name: 'publisher', install(ctx) { publish = ctx.emit } })
  try {
    assert.throws(() => gallery.use({
      name: 'failed',
      install(ctx) {
        ctx.on('custom:event', shared)
        throw new Error('ordinary installation failure')
      },
    }), /ordinary installation failure/)
    publish('custom:event', 'host')
    assert.deepEqual(calls, ['host'])
    gallery.use({
      name: 'healthy',
      install(ctx) {
        unsubscribe = ctx.on('custom:event', shared)
        duplicate = ctx.on('custom:event', shared)
      },
    })
    publish('custom:event', 'both')
    assert.deepEqual(calls, ['host', 'both', 'both'])
    duplicate()
    unsubscribe()
    publish('custom:event', 'host again')
    assert.deepEqual(calls, ['host', 'both', 'both', 'host again'])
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

test('a late navigation rejection cannot stop a restarted autoplay session', async () => {
  const callbacks = new Map()
  let sequence = 0
  const clock = {
    setTimeout(callback) { callbacks.set(++sequence, callback); return sequence },
    clearTimeout(id) { callbacks.delete(id) },
  }
  let rejectNavigation
  const pending = new Promise((_, reject) => { rejectNavigation = reject })
  const player = createAutoplay()
  const events = []
  player.install({
    options: { loop: true, ownerDocument: { defaultView: clock } },
    isOpen: () => true,
    getSlideCount: () => 2,
    getIndex: () => 0,
    next: () => pending,
    emit: name => events.push(name),
    on() { return () => {} },
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  try {
    player.start()
    const first = callbacks.get(1)
    callbacks.delete(1)
    const navigation = first()
    player.stop()
    player.start()
    rejectNavigation(new Error('previous session interrupted'))
    await navigation
    assert.equal(player.isActive(), true)
    assert.deepEqual([...callbacks.keys()], [2])
    assert.deepEqual(events, ['autoplay:start', 'autoplay:stop', 'autoplay:start'])
  } finally { player.destroy() }
  assert.equal(callbacks.size, 0)
})

test('destroy cannot leave autoplay running when a stop observer calls start', () => {
  const timers = new Set()
  const clock = {
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) },
  }
  const autoplay = createAutoplay()
  const events = []
  autoplay.install({
    options: { loop: true, ownerDocument: { defaultView: clock } },
    isOpen: () => true,
    getSlideCount: () => 2,
    getIndex: () => 0,
    on() { return () => {} },
    emit(name) {
      events.push(name)
      if (name === 'autoplay:stop') autoplay.start()
    },
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  autoplay.start()
  autoplay.destroy()
  assert.equal(autoplay.isActive(), false)
  assert.equal(timers.size, 0)
  assert.deepEqual(events, ['autoplay:start', 'autoplay:stop'])
})

function galleryDownload(ownerDocument) {
  const handlers = new Map()
  const plugin = createDownload()
  plugin.install({
    options: { ownerDocument },
    getSlide: () => ({ src: 'https://example.test/image.jpg', download: true }),
    resolveType: () => 'image',
    toolbar: { add() {}, remove() {} },
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
  })
  return { plugin, close: () => handlers.get('close')() }
}

test('reentrant download during abort remains owned and can be cancelled by close', async t => {
  const { plugin, close } = galleryDownload()
  const signals = []
  let nested
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    signals.push(signal)
    return Promise.resolve({ ok: true, blob: async () => new Blob() })
  })
  try {
    const first = plugin.download()
    signals[0].addEventListener('abort', () => { nested = plugin.download() })
    const second = plugin.download()
    close()
    await Promise.all([first, second, nested])
    assert.equal(signals.length, 2)
    assert.ok(signals.every(signal => signal.aborted))
  } finally { plugin.destroy() }
})

test('an aborted download ignores a late response without buffering its body', async t => {
  const { plugin, close } = galleryDownload()
  let reads = 0, cancels = 0
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    body: { async cancel() { cancels++ } },
    async blob() { reads++; return new Blob() },
  }))
  try {
    const pending = plugin.download()
    close()
    await pending
    assert.deepEqual({ reads, cancels }, { reads: 0, cancels: 1 })
  } finally { plugin.destroy() }
})

test('download cancels the unread response body before falling back on HTTP errors', async () => {
  const calls = []
  const { plugin } = galleryDownload({
    baseURI: 'https://example.test/',
    defaultView: {
      open: url => calls.push(url),
      fetch: async () => new Response(new ReadableStream({
        cancel() { calls.push('cancel') },
      }), { status: 503 }),
    },
  })
  try {
    await plugin.download()
    assert.deepEqual(calls, ['cancel', 'https://example.test/image.jpg'])
  } finally { plugin.destroy() }
})

for (const action of ['throw', 'close']) {
  test(`download cleans up its temporary link on ${action}`, async () => {
    const calls = []
    const view = {
      fetch: async () => new Response(new Blob(['image'])),
      URL: {
        createObjectURL: () => 'blob:test',
        revokeObjectURL: url => calls.push('revoke ' + url),
      },
      open: () => calls.push('fallback'),
    }
    const { plugin, close } = galleryDownload({
      baseURI: 'https://example.test/',
      defaultView: view,
      createElement: () => ({
        click() { calls.push('click'); throw new Error('activation failed') },
        remove() { calls.push('remove') },
      }),
      body: { appendChild() { if (action === 'close') close() } },
    })
    try {
      await plugin.download()
      assert.deepEqual(calls, action === 'throw'
        ? ['click', 'remove', 'fallback', 'revoke blob:test']
        : ['remove', 'revoke blob:test'])
    } finally { plugin.destroy() }
  })
}

test('closing a gallery cannot start another download through the abort listener', async t => {
  const { plugin, close } = galleryDownload()
  const signals = []
  let nested
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    signals.push(signal)
    return { ok: true, blob: async () => new Blob() }
  })
  try {
    const first = plugin.download()
    signals[0].addEventListener('abort', () => { nested = plugin.download() })
    close()
    await Promise.all([first, nested])
    assert.equal(signals.length, 1)
    assert.equal(signals[0].aborted, true)
  } finally { plugin.destroy() }
})

test('autoplay waits out long intervals without overflowing the native timer', async () => {
  const max = 2_147_483_647
  let time = 0
  let advances = 0
  const timers = new Map()
  const clock = {
    performance: { now: () => time },
    setTimeout(callback, delay) { timers.set(callback, delay); return callback },
    clearTimeout(callback) { timers.delete(callback) },
  }
  const autoplay = createAutoplay({ interval: max + 100 })
  autoplay.install({
    options: { loop: true, ownerDocument: { defaultView: clock } },
    isOpen: () => true,
    getSlideCount: () => 2,
    getIndex: () => 0,
    next: async () => { advances++ },
    on() { return () => {} },
    emit() {},
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  async function wake(delay) {
    const [callback] = timers.keys()
    timers.delete(callback)
    time += delay
    await callback()
  }
  try {
    autoplay.start()
    assert.deepEqual([...timers.values()], [max])
    await wake(max + 40)
    assert.equal(advances, 0)
    assert.deepEqual([...timers.values()], [60])
    await wake(60)
    assert.equal(advances, 1)
    assert.deepEqual([...timers.values()], [max])
  } finally { autoplay.destroy() }
  assert.equal(timers.size, 0)
})

test('a replaced autoplay timeout cannot advance or discard the current timer', async () => {
  const timers = new Set()
  const handlers = new Map()
  let advances = 0
  const clock = {
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) },
  }
  const autoplay = createAutoplay()
  autoplay.install({
    options: { loop: true, ownerDocument: { defaultView: clock } },
    isOpen: () => true,
    getSlideCount: () => 3,
    getIndex: () => 0,
    next: async () => { advances++ },
    on(name, callback) { handlers.set(name, callback); return () => handlers.delete(name) },
    emit() {},
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  try {
    autoplay.start()
    const [stale] = timers
    handlers.get('slide:change')()
    const [current] = timers
    await stale()
    assert.equal(advances, 0)
    assert.deepEqual([...timers], [current])
  } finally { autoplay.destroy() }
  assert.equal(timers.size, 0)
})

test('rescheduling after a slide list change preserves navigation failures in this session', async t => {
  const timers = new Set()
  const handlers = new Map()
  const clock = {
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) },
  }
  const failure = new Error('navigation failed')
  const report = t.mock.method(console, 'error', () => {})
  let rejectNavigation
  const pending = new Promise((_, reject) => { rejectNavigation = reject })
  const autoplay = createAutoplay()
  autoplay.install({
    options: { loop: true, ownerDocument: { defaultView: clock } },
    isOpen: () => true,
    getSlideCount: () => 3,
    getIndex: () => 0,
    next: () => pending,
    on(name, callback) { handlers.set(name, callback); return () => handlers.delete(name) },
    emit() {},
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  try {
    autoplay.start()
    const [advance] = timers
    timers.delete(advance)
    const navigation = advance()
    handlers.get('slides:change')()
    assert.equal(timers.size, 1)
    rejectNavigation(failure)
    await navigation
    assert.equal(autoplay.isActive(), false)
    assert.equal(timers.size, 0)
    assert.deepEqual(report.mock.calls.map(call => call.arguments), [['Expose: autoplay navigation failed', failure]])
  } finally { autoplay.destroy() }
})

for (const trigger of ['slides:change', 'navigation', 'long wait']) {
  test('autoplay stops and can retry when a replacement timer fails during ' + trigger, async t => {
    const failure = new Error('timer unavailable')
    const report = t.mock.method(console, 'error', () => {})
    const timers = new Set()
    const handlers = new Map()
    const events = []
    let unavailable = false
    let time = 0
    let advances = 0
    let toggle = false
    const clock = {
      performance: { now: () => time },
      setTimeout(callback) {
        if (unavailable) throw failure
        timers.add(callback)
        return callback
      },
      clearTimeout(callback) { timers.delete(callback) },
    }
    const autoplay = createAutoplay({
      interval: trigger === 'long wait' ? 2_147_483_747 : 3000,
    })
    autoplay.install({
      options: { loop: true, ownerDocument: { defaultView: clock } },
      isOpen: () => true,
      getSlideCount: () => 3,
      getIndex: () => 0,
      next: async () => { advances++ },
      on(name, callback) { handlers.set(name, callback); return () => handlers.delete(name) },
      emit(event) { events.push(event) },
      toolbar: { add() {}, remove() {}, setToggleState(_, value) { toggle = value } },
    })
    try {
      autoplay.start()
      const [stale] = timers
      unavailable = true
      if (trigger === 'slides:change') {
        handlers.get(trigger)()
      } else {
        timers.delete(stale)
        time += trigger === 'long wait' ? 2_147_483_647 : 3000
        await stale()
      }
      assert.equal(autoplay.isActive(), false)
      assert.equal(toggle, false)
      assert.equal(timers.size, 0)
      assert.deepEqual(events, ['autoplay:start', 'autoplay:stop'])
      assert.deepEqual(report.mock.calls.map(call => call.arguments), [['Expose: autoplay timer failed', failure]])
      unavailable = false
      assert.equal(autoplay.start(), true)
      assert.equal(timers.size, 1)
      await stale()
      assert.equal(timers.size, 1)
      assert.equal(advances, trigger === 'navigation' ? 1 : 0)
    } finally { autoplay.destroy() }
    assert.equal(timers.size, 0)
  })
}

test('autoplay can retry after host timer registration fails', () => {
  const failure = new Error('timer unavailable')
  const timers = new Set()
  let unavailable = true
  const clock = {
    setTimeout(callback) {
      if (unavailable) throw failure
      timers.add(callback)
      return callback
    },
    clearTimeout(callback) { timers.delete(callback) },
  }
  const autoplay = createAutoplay()
  autoplay.install({
    options: { loop: true, ownerDocument: { defaultView: clock } },
    isOpen: () => true,
    getSlideCount: () => 2,
    on() { return () => {} },
    emit() {},
    toolbar: { add() {}, remove() {}, setToggleState() {} },
  })
  try {
    assert.throws(() => autoplay.start(), error => error === failure)
    unavailable = false
    assert.equal(autoplay.isActive(), false)
    assert.equal(autoplay.start(), true)
    assert.equal(timers.size, 1)
  } finally { autoplay.destroy() }
})


test('unavailable direct downloads do not supersede an already admitted media request', async () => {
  const requests = [], clicks = [], revoked = []
  let resolve
  let slide = { src: { type: 'image', url: '/local-pixel.png' } }
  let toolbar
  const plugin = createDownload()
  const ownerDocument = {
    baseURI: 'http://127.0.0.1/',
    defaultView: {
      fetch: (url, { signal }) => {
        requests.push({ url, signal })
        return new Promise(complete => { resolve = complete })
      },
      URL: { createObjectURL: () => 'blob:local-fixture', revokeObjectURL: url => revoked.push(url) },
      open: () => { throw new Error('Unexpected fallback') },
    },
    body: { appendChild() {} },
    createElement: () => ({ click() { clicks.push('click') }, remove() {} }),
  }
  plugin.install({ options: { ownerDocument }, getSlide: () => slide,
    resolveType: src => typeof src === 'function' ? 'render' : src.type,
    toolbar: { add(config) { toolbar = config }, remove() {} }, on() { return () => {} },
  })
  try {
    assert.equal(toolbar.visible(slide), true)
    const pending = plugin.download()
    for (const disabled of [{ src: { type: 'iframe', url: '/local-frame.html' } },
      { src: { type: 'iframe', url: '/local-frame.html' }, download: false }, { src: () => {} }]) {
      slide = disabled
      assert.equal(toolbar.visible(slide), false)
      const unavailable = plugin.download()
      assert.equal(requests.length, 1)
      assert.equal(requests[0].signal.aborted, false)
      await unavailable
    }
    resolve({ ok: true, blob: async () => new Blob(['fixture'], { type: 'image/png' }) })
    await pending
    assert.deepEqual(clicks, ['click'])
    assert.deepEqual(revoked, ['blob:local-fixture'])
  } finally { plugin.destroy() }
})

for (const initiator of ['host', 'plugin']) {
  test(`destroyed plugin skips retired event callbacks after ${initiator} destroys its owner`, () => {
    const gallery = new Expose([])
    const successor = new Expose([])
    const calls = []
    let captured, publish
    const destroy = () => { calls.push('destroy request'); gallery.destroy() }
    const observer = {
      name: 'retired-observer',
      install(context) {
        captured = context
        if (initiator === 'plugin') context.on('custom:work', destroy)
        context.on('custom:work', () => calls.push('retired on'))
        context.once('custom:work', () => calls.push('retired once'))
        context.on('destroy', () => calls.push('destroy event'))
        context.once('destroy', () => calls.push('destroy once'))
      },
      destroy() { calls.push('plugin destroy') },
    }
    try {
      if (initiator === 'host') gallery.on('custom:work', destroy)
      gallery.use(observer)
      gallery.use({ name: 'publisher', install(context) { publish = context.emit } })
      publish('custom:work', 1)
      assert.deepEqual(calls, ['destroy request', 'destroy event', 'destroy once', 'plugin destroy'])
      assert.throws(() => captured.on('custom:work', () => {}), /inactive/)
      assert.doesNotThrow(() => successor.use(observer))
    } finally { gallery.destroy(); successor.destroy() }
  })
}

test('live plugin subscriptions retain snapshot delivery after an individual unsubscribe', () => {
  const gallery = new Expose([])
  const calls = []
  let off, publish
  gallery.on('custom:sample', () => { calls.push('host'); off?.() })
  gallery.use({ name: 'live-observer', install(context) {
    publish = context.emit
    off = context.on('custom:sample', value => calls.push(`on:${value}`))
    context.once('custom:sample', value => calls.push(`once:${value}`))
    context.on('destroy', () => calls.push('destroy'))
  } })
  try {
    publish('custom:sample', 1)
    publish('custom:sample', 2)
    gallery.destroy()
    assert.deepEqual(calls, ['host', 'on:1', 'once:1', 'host', 'destroy'])
  } finally { gallery.destroy() }
})

test('autoplay motion restoration follows the current timer epoch and owns each bar listener', () => {
  const handlers = new Map(), pending = new Map(), listeners = new Set(), bars = []
  let now = 100, timerId = 0, registrations = 0, open = true
  const preference = {
    matches: false,
    addEventListener(type, fn) { assert.equal(type, 'change'); listeners.add(fn) },
    removeEventListener(type, fn) { assert.equal(type, 'change'); listeners.delete(fn) },
  }
  const view = {
    performance: { now: () => now },
    matchMedia(query) { assert.equal(query, '(prefers-reduced-motion: reduce)'); return preference },
    setTimeout(fn, delay) { registrations++; const id = ++timerId; pending.set(id, { fn, delay }); return id },
    clearTimeout(id) { pending.delete(id) },
  }
  const doc = { defaultView: view, createElement() {
    const element = { ownerDocument: doc, style: {}, classList: { add() {}, remove() {} }, offsetWidth: 100,
      remove() { element.removed = true } }
    bars.push(element); return element
  } }
  const overlay = { ownerDocument: doc, appendChild() {} }
  const context = {
    options: { loop: true }, getOverlay: () => overlay, getSlideCount: () => 3, getIndex: () => 0, isOpen: () => open,
    toolbar: { add() {}, remove() {}, setToggleState() {} }, emit() {},
    on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name) },
  }
  const player = createAutoplay({ interval: 1000 })
  const fire = matches => { preference.matches = matches; for (const fn of [...listeners]) fn() }
  try {
    player.install(context)
    // Starting in an earlier open callback must keep the actual timer epoch.
    assert.equal(player.start(), true)
    now = 150
    handlers.get('open')()
    assert.equal(bars[0].style.animationDelay, '-50ms')
    assert.equal(listeners.size, 1)
    const retired = [...listeners][0]
    now = 400
    fire(true)
    assert.equal(bars[0].style.animationDelay, '-50ms', 'static reduced-motion indicator is unchanged')
    now = 750
    fire(false)
    assert.equal(bars[0].style.animationDelay, '-650ms')
    assert.equal(registrations, 1)
    assert.equal(pending.size, 1)
    now = 850
    handlers.get('slide:change')()
    assert.equal(bars[0].style.animationDelay, '-0ms', 'a legitimate new countdown resets the visual epoch')
    assert.equal(registrations, 2)
    now = 1050
    fire(false)
    assert.equal(bars[0].style.animationDelay, '-200ms')
    assert.equal(registrations, 2)
    player.stop()
    now = 1250
    fire(false)
    assert.equal(bars[0].style.display, 'none')
    assert.equal(bars[0].style.animationDelay, '-200ms')
    assert.equal(pending.size, 0)
    open = false
    handlers.get('close')()
    assert.equal(listeners.size, 0)
    assert.equal(bars[0].removed, true)
    open = true
    handlers.get('open')()
    assert.equal(player.start(), true)
    assert.equal(listeners.size, 1)
    now = 1450
    const before = bars[1].style.animationDelay
    retired()
    assert.equal(bars[1].style.animationDelay, before, 'retired listener cannot change a new bar')
    fire(false)
    assert.equal(bars[1].style.animationDelay, '-200ms')
    assert.equal(registrations, 3)
  } finally { player.destroy() }
  assert.equal(pending.size, 0)
  assert.equal(listeners.size, 0)
  assert.equal(bars.at(-1).removed, true)
})

for (const mode of ['registration failure', 'reentrant close']) {
  test(`autoplay motion listener rolls back on ${mode} without stranding playback`, () => {
    const handlers = new Map(), listeners = new Set()
    let removed = 0, scheduled = 0, open = true
    const preference = { matches: false,
      addEventListener(_type, fn) {
        if (mode === 'reentrant close') { open = false; handlers.get('close')() }
        listeners.add(fn)
        if (mode === 'registration failure') throw new Error('incomplete media query registration')
      },
      removeEventListener(_type, fn) { listeners.delete(fn) },
    }
    const view = { performance: { now: () => 0 }, matchMedia: () => preference,
      setTimeout() { scheduled++; return scheduled }, clearTimeout() {} }
    const doc = { defaultView: view, createElement() { return { ownerDocument: doc, style: {},
      classList: { add() {}, remove() {} }, offsetWidth: 100, remove() { removed++ } } } }
    const overlay = { ownerDocument: doc, appendChild() {} }
    const player = createAutoplay()
    try {
      player.install({ options: { loop: true }, getOverlay: () => overlay, getSlideCount: () => 2,
        getIndex: () => 0, isOpen: () => open, emit() {}, toolbar: { add() {}, remove() {}, setToggleState() {} },
        on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name) },
      })
      handlers.get('open')()
      assert.equal(listeners.size, 0, 'retired or partially registered listener must be removed')
      assert.equal(player.start(), mode === 'registration failure')
      assert.equal(scheduled, mode === 'registration failure' ? 1 : 0)
    } finally { player.destroy() }
    assert.equal(listeners.size, 0)
    assert.equal(removed, 1)
    assert.equal(player.isActive(), false)
  })
}
