import test from 'node:test'
import { getEventListeners } from 'node:events'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { AnimationManager } from '../src/AnimationManager.js'
import '../src/animations/index.js'
import { animationDelay, animationFrame, cssTransition } from '../src/animations/_helpers.js'

test('animation extension boundary validates duration and contract', () => {
  assert.throws(() => new AnimationManager(-1), RangeError)
  assert.throws(() => AnimationManager.register('', {}), TypeError)
  assert.throws(() => AnimationManager.register('broken', { enter() {}, exit() {} }), TypeError)
})

test('aborting an animation settles the manager even when the extension never does', async () => {
  AnimationManager.register('pending', {
    enter() { return new Promise(() => {}) },
    exit() {},
    transition() {},
  })
  const controller = new AbortController()
  const pending = new AnimationManager().enter({ style: {} }, 'pending', controller.signal)
  controller.abort()
  await pending
})

for (const kind of ['native', 'cross-realm', 'nested-thenable']) {
  test(`animation completion ignores the fulfilled ${kind} value`, async () => {
    let reads = 0
    const value = { get then() { reads++; return undefined } }
    const result = kind === 'native' ? Promise.resolve(value)
      : kind === 'cross-realm' ? runInNewContext('Promise.resolve(value)', { value })
      : { then(resolve) { resolve({ then(finish) { finish(value) } }) } }
    const name = `settled-${kind}`
    AnimationManager.register(name, {
      enter() { return result },
      exit() {},
      transition() {},
    })
    await new AnimationManager().enter({ style: {} }, name)
    assert.equal(reads, 1)
  })
}

test('animation completion still rejects genuine failures and observes late rejection after abort', async () => {
  const failure = new Error('animation failed')
  let rejectPending
  let notifyStarted
  const started = new Promise(resolve => { notifyStarted = resolve })
  AnimationManager.register('settlement-failure', {
    enter() { return Promise.reject(failure) },
    exit() {
      const result = new Promise((resolve, reject) => { rejectPending = reject })
      notifyStarted()
      return result
    },
    transition() { throw failure },
  })
  const manager = new AnimationManager()
  const overlay = { style: {} }
  await assert.rejects(manager.enter(overlay, 'settlement-failure'), error => error === failure)
  await assert.rejects(manager.transition(overlay, overlay, 1, 'settlement-failure'), error => error === failure)
  const controller = new AbortController()
  const pending = manager.exit(overlay, 'settlement-failure', controller.signal)
  await started
  controller.abort()
  await pending
  rejectPending(failure)
  await new Promise(resolve => setImmediate(resolve))
})

test('built-in animation primitives cancel pending DOM work on abort', async () => {
  const transitionController = new AbortController()
  const element = {
    style: {},
    get offsetHeight() { return 1 },
  }
  const transition = cssTransition(
    element,
    () => { element.style.opacity = '0' },
    () => { element.style.opacity = '1' },
    1_000,
    'opacity',
    transitionController.signal,
  )

  transitionController.abort()
  await assert.rejects(transition, { name: 'AbortError' })
  assert.equal(element.style.transition, '')

  const delayController = new AbortController()
  const delay = animationDelay(1_000, delayController.signal)
  delayController.abort()
  await assert.rejects(delay, { name: 'AbortError' })
})

for (const kind of ['frame', 'delay', 'transition']) {
  test(`a failed ${kind} request releases its abort listener and preserves the scheduler error`, async () => {
    const { signal } = new AbortController()
    const failure = new Error('Scheduler unavailable')
    const unavailable = () => { throw failure }
    const view = { requestAnimationFrame: unavailable, setTimeout: unavailable }
    const element = { style: {}, ownerDocument: { defaultView: view } }
    const pending = {
      frame: () => animationFrame(() => {}, signal, view),
      delay: () => animationDelay(100, signal, view),
      transition: () => cssTransition(element, () => {}, () => {}, 100, 'opacity', signal),
    }[kind]()
    await assert.rejects(pending, error => error === failure)
    assert.equal(getEventListeners(signal, 'abort').length, 0)
    assert.ok(!element.style.transition)
  })
}

test('a failed timer cleanup still resets the transition and settles its promise', async () => {
  const { signal } = new AbortController()
  const failure = new Error('Cannot clear timer')
  let tick
  const view = {
    setTimeout(callback) { tick = callback; return 0 },
    clearTimeout() { throw failure },
  }
  const element = { style: {}, ownerDocument: { defaultView: view } }
  const pending = cssTransition(element, () => {}, () => {}, 50, 'opacity', signal)
  tick()
  await assert.rejects(pending, error => error === failure)
  assert.equal(element.style.transition, '')
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('a late callback after abort cannot change a reused slide', async () => {
  const view = { requestAnimationFrame(fn) { this.tick = fn; return 0 }, cancelAnimationFrame() {} }
  const controller = new AbortController()
  let opacity = '1'
  const pending = animationFrame(() => { opacity = '0' }, controller.signal, view)
  controller.abort()
  view.tick()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(opacity, '1')
})

for (const mode of ['first', 'second', 'abort', 'finish']) test('glitch frame lifecycle: ' + mode, async () => {
  const controller = new AbortController()
  const { signal } = controller
  const frames = []
  const view = {
    requestAnimationFrame(fn) {
      if (mode === 'first' || (mode === 'second' && frames.length)) throw new Error('frame failed')
      frames.push(fn)
      return frames.length - 1
    },
    cancelAnimationFrame() {},
  }
  const current = { style: {}, ownerDocument: { defaultView: view } }
  const next = { style: { display: 'none' } }
  const pending = AnimationManager.get('glitch').transition(current, next, 1, 100, signal)
  if (mode === 'abort') {
    controller.abort()
    assert.equal(next.style.display, 'none')
    current.style.transform = 'scale(2)'
    frames[0](0)
    await assert.rejects(pending, { name: 'AbortError' })
    assert.equal(current.style.transform, 'scale(2)')
    assert.equal(frames.length, 1)
  } else if (mode === 'finish') {
    frames[0](0)
    frames[1](100)
    assert.equal(frames.length, 2)
    await pending
    assert.equal(current.style.display, 'none')
    assert.equal(next.style.display, '')
  } else {
    if (mode === 'second') frames[0](10)
    await assert.rejects(pending, /frame failed/)
    assert.equal(next.style.display, 'none')
  }
  assert.equal(next.style.opacity, '')
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('requestAnimationFrame helper rejects thrown callback errors', async () => {
  const previous = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = callback => {
    queueMicrotask(() => callback(0))
    return 1
  }
  try {
    await assert.rejects(
      animationFrame(() => { throw new Error('frame exception') }),
      /frame exception/,
    )
  } finally {
    globalThis.requestAnimationFrame = previous
  }
})

test('an aborted transition to an unknown animation leaves the visible slide and overlay alone', async () => {
  const manager = new AnimationManager()
  const overlay = { style: { opacity: '0.5' } }
  const current = { style: { display: 'block' } }
  const next = { style: { display: 'none' } }
  const signal = AbortSignal.abort()
  await manager.transition(current, next, 1, 'not-registered', signal)
  assert.equal(current.style.display, 'block')
  assert.equal(next.style.display, 'none')
  await manager.enter(overlay, 'not-registered', signal)
  assert.equal(overlay.style.opacity, '0.5')
  await manager.exit(overlay, 'not-registered', signal)
  assert.equal(overlay.style.opacity, '0.5')
  await manager.transition(current, next, 1, 'not-registered')
  assert.equal(current.style.display, 'none')
  assert.equal(next.style.display, '')
})

function transitionFixture() {
  const timers = new Set()
  const view = {
    requestAnimationFrame(fn) { queueMicrotask(fn); return 1 },
    cancelAnimationFrame() {},
    setTimeout(fn) { timers.add(fn); return fn },
    clearTimeout(fn) { timers.delete(fn) },
  }
  const ownerDocument = { defaultView: view, createElement: () => ({ style: {}, appendChild() {}, remove() {} }) }
  const getBoundingClientRect = () => ({ left: 0, top: 0, width: 120, height: 80 })
  const slide = () => {
    const image = { style: { visibility: 'visible' }, getBoundingClientRect, src: 'test.jpg' }
    return { ownerDocument, style: {}, getBoundingClientRect, appendChild() {}, querySelector: () => image }
  }
  return {
    current: slide(), next: slide(), timers,
    finishPhase() {
      assert.ok(timers.size > 0)
      for (const tick of [...timers]) tick()
    },
  }
}

for (const [name, count, half] of [['puzzle', 24, 50], ['scatter', 20, 50]]) {
  test(`${name} preserves both tile grids and timing and can abort during entry`, async () => {
    const { current, next, finishPhase, timers } = transitionFixture()
    const { ownerDocument } = current
    const view = ownerDocument.defaultView
    const grids = new Set()
    const durations = []
    const setTimeout = view.setTimeout
    view.setTimeout = (fn, ms) => { durations.push(ms); return setTimeout(fn) }
    ownerDocument.createElement = () => ({
      style: {}, tiles: [],
      appendChild(tile) { this.tiles.push(tile) },
      remove() { grids.delete(this) },
    })
    current.appendChild = next.appendChild = grid => grids.add(grid)
    const controller = new AbortController()
    const pending = new AnimationManager(100).transition(current, next, 1, name, controller.signal)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(grids.size, 1)
    const [first] = grids
    assert.equal(first.tiles.length, count)
    assert.ok(first.tiles.every(tile => tile.style.opacity === '0'))
    finishPhase()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(durations, [half, half])
    assert.equal(grids.has(first), false)
    const [second] = grids
    assert.equal(second.tiles.length, count)
    assert.ok(second.tiles.every(tile => tile.style.opacity === '1' && tile.style.transform === 'none'))
    controller.abort()
    assert.equal(grids.size, 0)
    assert.equal(timers.size, 0)
    assert.equal(next.querySelector('img').style.visibility, 'visible')
    await pending
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  })
}

const timedAnimations = [
  'blinds', 'blur', 'cube', 'drop', 'slide', 'stack', 'fade', 'rotate', 'swirl',
  'zoom-in', 'wipe', 'iris', 'flip', 'fold', 'puzzle', 'scatter',
]
for (const name of timedAnimations) {
  test(`${name} completes its transition and releases temporary styles`, async () => {
    const { current, next, finishPhase, timers } = transitionFixture()
    next.style.display = 'none'
    const pending = new AnimationManager().transition(current, next, -1, name)
    await new Promise(resolve => setImmediate(resolve))
    finishPhase()
    await new Promise(resolve => setImmediate(resolve))
    if (timers.size) finishPhase()
    await pending
    assert.equal(timers.size, 0)
    assert.equal(current.style.display, 'none')
    assert.equal(next.style.display, '')
    assert.ok(!current.style.transform && !next.style.transform)
    assert.equal(current.querySelector('img').style.visibility, 'visible')
    assert.equal(next.querySelector('img').style.visibility, 'visible')
  })

  test(`${name} cannot hide a reused slide when cancelled as the timer finishes`, async () => {
    const { current, next, finishPhase } = transitionFixture()
    const controller = new AbortController()
    const pending = new AnimationManager().transition(current, next, 1, name, controller.signal)
    await new Promise(resolve => setImmediate(resolve))
    finishPhase()
    controller.abort()
    current.style.display = 'block'
    current.querySelector('img').style.visibility = 'collapse'
    next.style.transform = 'scale(2)'
    await pending
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(current.style.display, 'block')
    assert.equal(next.style.transform, 'scale(2)')
    assert.equal(current.querySelector('img').style.visibility, 'collapse')
  })
}
