import test from 'node:test'
import assert from 'node:assert/strict'
import { ZoomManager } from '../src/ZoomManager.js'

class FakeImage {
  style = {}
  offsetWidth = 100
  offsetHeight = 100

  getBoundingClientRect() {
    const match = /translate3d\(([^,]+)px, ([^,]+)px, 0\) scale\(([^)]+)\)/.exec(this.style.transform ?? '')
    const tx = Number(match?.[1] ?? 0)
    const ty = Number(match?.[2] ?? 0)
    const scale = Number(match?.[3] ?? 1)
    return { left: 50 + tx - 50 * scale, top: 50 + ty - 50 * scale, width: 100 * scale, height: 100 * scale }
  }
}

class FakeContainer {
  style = {}
  handlers = new Map()
  captures = new Set()
  image = new FakeImage()

  querySelector() { return this.image }
  getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 } }
  addEventListener(type, handler) { this.handlers.set(type, handler) }
  removeEventListener(type, handler) {
    if (this.handlers.get(type) === handler) this.handlers.delete(type)
  }
  setPointerCapture(id) { this.captures.add(id) }
  releasePointerCapture(id) { this.captures.delete(id) }
  hasPointerCapture(id) { return this.captures.has(id) }
  dispatch(type, values = {}) {
    const event = { type, pointerId: 1, pointerType: 'touch', button: 0, clientX: 50, clientY: 50, deltaY: 0, preventDefault() {}, ...values }
    this.handlers.get(type)?.(event)
    return event
  }
}

test('configured minimum zoom is applied immediately, then released on destroy', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMin: 2, zoomMax: 4 })
  manager.attach(container)
  assert.match(container.image.style.transform, /scale\(2\)/)
  assert.equal(container.style.touchAction, 'none')
  manager.destroy()
  assert.equal(container.style.touchAction, '')
  assert.equal(container.handlers.size, 0)
})

test('wheel zoom maintains the displayed anchor after panning', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMin: 1, zoomMax: 4, zoomStep: 0.5 })
  manager.attach(container)
  manager.zoomIn()
  container.dispatch('pointerdown')
  container.dispatch('pointermove', { clientX: 60 })
  assert.match(container.image.style.transform, /translate3d\(10px, 0px, 0\)/)
  container.dispatch('wheel', { clientX: 60, clientY: 50, deltaY: -100 })
  assert.equal(manager.getScale(), 2)
  assert.match(container.image.style.transform, /translate3d\(10px, 0px, 0\)/)
  manager.destroy()
})

test('panning and cursor anchoring follow viewport axes after rotation and reflection', () => {
  for (const [matrix, expectedPan, expectedAnchor] of [
    ['matrix(0, 1, -1, 0, 0, 0)', [0, -25], [0, -20]],
    ['matrix(-1, 0, 0, 1, 0, 0)', [-25, 0], [-20, 0]],
    ['matrix(0, -1, -1, 0, 0, 0)', [0, -25], [0, -20]],
  ]) {
    const container = new FakeContainer()
    const wrapper = { ownerDocument: { defaultView: { getComputedStyle: () => ({ transform: matrix }) } } }
    container.querySelector = selector => selector === '.expose__slide-transform' ? wrapper : container.image
    // Keep the modeled viewport center consistent with the parent's linear transform.
    const [a, b, c, d] = matrix.slice(7, -1).split(',').map(Number)
    const baseRect = container.image.getBoundingClientRect.bind(container.image)
    container.image.getBoundingClientRect = () => {
      const rect = baseRect()
      const x = rect.left + rect.width / 2 - 50
      const y = rect.top + rect.height / 2 - 50
      return { ...rect, left: 50 + a*x + c*y - rect.width/2, top: 50 + b*x + d*y - rect.height/2 }
    }
    const manager = new ZoomManager({ emit() {} }, { zoomMin: 2, zoomMax: 4, zoomStep: 0.5 })
    const translation = () => container.image.style.transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\)/).slice(1).map(Number)
    try {
      manager.attach(container)
      container.dispatch('pointerdown')
      container.dispatch('pointermove', { clientX: 75 })
      container.dispatch('pointerup', { clientX: 75 })
      assert.deepEqual(translation(), expectedPan, matrix)
      container.dispatch('wheel', { clientX: 95, clientY: 50, deltaY: -100 })
      // A farther-right anchor shifts the center 5px left at 2.5/2.
      assert.deepEqual(translation(), expectedAnchor, matrix)
    } finally { manager.destroy() }
  }
})

test('pinching acquires and releases a swipe-navigation claim', () => {
  const container = new FakeContainer()
  const claims = []
  const manager = new ZoomManager({
    emit() {},
    setSwipeBlocked(value) { claims.push(value) },
  }, { zoomMin: 1, zoomMax: 4 })
  manager.attach(container)
  container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
  container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
  assert.equal(claims.at(-1), true)
  container.dispatch('pointerup', { pointerId: 2, clientX: 20 })
  assert.equal(claims.at(-1), false)
  manager.destroy()
  assert.equal(claims.at(-1), false)
})

test('zoom releases a lost contact without treating a child capture as its own', () => {
  const container = new FakeContainer()
  let blocked
  const manager = new ZoomManager({ emit() {}, setSwipeBlocked(value) { blocked = value } }, {})
  manager.attach(container)
  try {
    container.dispatch('pointerdown')
    container.dispatch('pointerdown', { pointerId: 2 })
    assert.equal(blocked, true)
    container.dispatch('lostpointercapture', { target: container.image })
    assert.equal(blocked, true)
    container.dispatch('lostpointercapture', { target: container })
    assert.equal(blocked, false)
    container.setPointerCapture = () => { throw new Error('detached') }
    container.dispatch('pointerdown', { pointerId: 3, clientX: 75 })
    assert.equal(blocked, false)
  } finally { manager.destroy() }
})

test('pinch starts from the distance of the two remaining fingers', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMin: 1, zoomMax: 4 })
  manager.attach(container)
  try {
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
    container.dispatch('pointerdown', { pointerId: 3, clientX: 100 })
    container.dispatch('pointerup', { pointerId: 1 })
    container.dispatch('pointermove', { pointerId: 3, clientX: 101 })
    assert.equal(manager.getScale(), 81 / 80)
  } finally { manager.destroy() }
})

test('a zoomMin above one still permits panning and owns horizontal gestures', () => {
  const container = new FakeContainer()
  const claims = []
  const manager = new ZoomManager({
    emit() {},
    setSwipeBlocked(blocked) { claims.push(blocked) },
  }, { zoomMin: 2, zoomMax: 4 })
  try {
    manager.attach(container)
    assert.equal(claims.at(-1), true, 'a magnified image should own swipe gestures')
    container.dispatch('pointerdown', { clientX: 50 })
    container.dispatch('pointermove', { clientX: 75 })
    assert.match(container.image.style.transform, /translate3d\(25px, 0px, 0\)/,
      'base 2x image must support panning within cropped image bounds')
    container.dispatch('pointerup', { clientX: 75 })
    assert.equal(claims.at(-1), true, 'zoomed image must keep its swipe claim after pan')
  } finally {
    manager.destroy()
    assert.equal(claims.at(-1), false)
  }
})

test('lost capture ends the pinch even if pointerup goes to another control', () => {
  const container = new FakeContainer()
  const claims = []
  const manager = new ZoomManager({ emit() {}, setSwipeBlocked: blocked => claims.push(blocked) }, {})
  try {
    manager.attach(container)
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
    container.dispatch('lostpointercapture', { pointerId: 2, target: container.image })
    assert.equal(claims.at(-1), true, 'ignore capture lost by a descendant')
    container.captures.delete(2)
    container.dispatch('lostpointercapture', { pointerId: 2, target: container })
    assert.equal(claims.at(-1), false)
    container.dispatch('pointermove', { pointerId: 1, clientX: 70 })
    assert.equal(manager.getScale(), 1)
  } finally { manager.destroy() }
  assert.equal(container.handlers.size, 0)
})

test('a pointer that already ended before capture cannot become a phantom pinch', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, {})
  try {
    manager.attach(container)
    container.setPointerCapture = id => {
      if (id === 1) throw new DOMException('Inactive pointer', 'NotFoundError')
      container.captures.add(id)
    }
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
    container.dispatch('pointermove', { pointerId: 2, clientX: 40 })
    assert.equal(manager.getScale(), 1)
    container.dispatch('pointerdown', { pointerId: 3, clientX: 50 })
    container.dispatch('pointermove', { pointerId: 3, clientX: 60 })
    assert.equal(manager.getScale(), 2)
  } finally { manager.destroy() }
})

test('a change of fingers rebases pinch distance without a jump in scale', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, {})
  try {
    manager.attach(container)
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
    container.dispatch('pointermove', { pointerId: 2, clientX: 30 })
    assert.equal(manager.getScale(), 2)
    container.dispatch('pointerdown', { pointerId: 3, clientX: 70 })
    container.dispatch('pointercancel', { pointerId: 1 })
    container.dispatch('pointermove', { pointerId: 3, clientX: 70 })
    assert.equal(manager.getScale(), 2)
    container.dispatch('pointermove', { pointerId: 3, clientX: 90 })
    assert.equal(manager.getScale(), 3)
  } finally { manager.destroy() }
})

test('coincident starting points own the gesture before the first non-zero distance', () => {
  const container = new FakeContainer()
  const claims = []
  const manager = new ZoomManager({ emit() {}, setSwipeBlocked: blocked => claims.push(blocked) }, {})
  try {
    manager.attach(container)
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 10 })
    assert.equal(claims.at(-1), true)
    container.dispatch('pointermove', { pointerId: 2, clientX: 20 })
    assert.equal(manager.getScale(), 1)
    container.dispatch('pointermove', { pointerId: 2, clientX: 30 })
    assert.equal(manager.getScale(), 2)
  } finally { manager.destroy() }
})

test('a captured pan continues from the latest wheel anchor', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMin: 1, zoomMax: 4, zoomStep: 1 })
  manager.attach(container)
  try {
    manager.zoomIn()
    container.dispatch('pointerdown', { clientX: 80 })
    container.dispatch('pointermove', { clientX: 90 })
    container.dispatch('wheel', { clientX: 90, deltaY: -100 })
    assert.match(container.image.style.transform, /translate3d\(-5px, 0px, 0\) scale\(3\)/)
    container.dispatch('pointermove', { clientX: 95 })
    assert.match(container.image.style.transform, /translate3d\(0px, 0px, 0\) scale\(3\)/)
  } finally { manager.destroy() }
})

test('horizontal scrolling and a wheel gesture cancelled by the host leave zoom alone', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, {})
  manager.attach(container)
  try {
    let calls = 0
    const preventDefault = () => { calls++ }
    container.dispatch('wheel', { deltaX: 100, deltaY: 0, preventDefault })
    container.dispatch('wheel', { deltaY: -120, defaultPrevented: true, preventDefault })
    assert.equal(manager.getScale(), 1)
    assert.equal(calls, 0)
    container.dispatch('wheel', { deltaY: -120, preventDefault })
    assert.equal(manager.getScale(), 1.5)
    assert.equal(calls, 1)
  } finally { manager.destroy() }
})

test('a toolbar command during a pinch becomes the new scale for the same pair', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMax: 5, zoomStep: 1 })
  manager.attach(container)
  try {
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
    container.dispatch('pointermove', { pointerId: 2, clientX: 30 })
    assert.equal(manager.getScale(), 2)
    manager.zoomIn()
    assert.equal(manager.getScale(), 3)
    container.dispatch('pointermove', { pointerId: 2, clientX: 30 })
    assert.equal(manager.getScale(), 3)
    container.dispatch('pointermove', { pointerId: 2, clientX: 40 })
    assert.equal(manager.getScale(), 4.5)
  } finally { manager.destroy() }
})

test('attached image and container resize clamp existing pan and rebase an active gesture', () => {
  const observers = []
  class Observer {
    constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; observers.push(this) }
    observe(target) { this.targets.push(target) }
    disconnect() { this.disconnected = true }
    deliver() { this.callback(this.targets.map(target => ({ target }))) }
  }
  const container = new FakeContainer()
  container.ownerDocument = { defaultView: { ResizeObserver: Observer } }
  let width = 100, height = 100
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width, height })
  const events = [], claims = []
  const manager = new ZoomManager({ emit: (...args) => events.push(args), setSwipeBlocked: value => claims.push(value) },
    { zoomMin: 1, zoomMax: 4, zoomStep: 3 })
  const translation = () => container.image.style.transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\)/).slice(1).map(Number)
  try {
    manager.attach(container)
    manager.zoomIn()
    container.dispatch('pointerdown', { clientX: 50 })
    container.dispatch('pointermove', { clientX: 250 })
    assert.deepEqual(translation(), [150, 0])
    assert.deepEqual(observers[0]?.targets, [container, container.image])
    // Both responsive target and viewport shrink, so the former pan would
    // now move the entire image outside the slide.
    width = height = 50
    container.image.offsetWidth = container.image.offsetHeight = 40
    observers[0].deliver()
    assert.deepEqual(translation(), [55, 0])
    assert.equal(manager.getScale(), 4)
    assert.equal(events.length, 1, 'resize must not report a scale change')
    assert.equal(claims.at(-1), true)
    assert.ok(container.captures.has(1), 'resize must not retire the current pointer')
    container.dispatch('pointermove', { clientX: 240 })
    assert.deepEqual(translation(), [45, 0], 'movement continues from the clamped pan')
    observers[0].deliver()
    assert.deepEqual(translation(), [45, 0], 'duplicate layout delivery does not reset pan')
    container.dispatch('pointerup', { clientX: 240 })
    // A container-only growth and target-only shrink both change the bound.
    width = height = 100
    observers[0].deliver()
    assert.deepEqual(translation(), [30, 0])
    container.image.offsetWidth = 30
    observers[0].deliver()
    assert.deepEqual(translation(), [10, 0])
    manager.detach()
    assert.equal(observers[0].disconnected, true)
    const other = new FakeContainer()
    other.ownerDocument = container.ownerDocument
    manager.attach(other)
    const current = other.image.style.transform
    observers[0].deliver()
    assert.equal(other.image.style.transform, current, 'retired observer cannot update a new attachment')
    assert.equal(observers.length, 2)
  } finally { manager.destroy() }
  assert.equal(observers[1]?.disconnected, true)
})

test('zoom responds to a native double-click, not two rapid independent clicks', () => {
  const container = new FakeContainer()
  const events = []
  const manager = new ZoomManager({ emit(type, payload) { events.push([type, payload.scale]) } }, {})
  try {
    manager.attach(container)
    container.dispatch('click', { detail: 1, clientX: 10 })
    container.dispatch('click', { detail: 1, clientX: 90 })
    assert.equal(manager.getScale(), 1)
    assert.deepEqual(events, [])
    let prevented = false
    container.dispatch('dblclick', { detail: 2, preventDefault() { prevented = true } })
    assert.equal(manager.getScale(), 2)
    assert.equal(prevented, true)
    container.dispatch('dblclick', { detail: 2 })
    assert.equal(manager.getScale(), 1)
    assert.deepEqual(events, [['zoom:change', 2], ['zoom:change', 1]])
  } finally { manager.destroy() }
  assert.equal(container.handlers.size, 0)
})

test('native double-click honors cancellation, primary button, configured bounds and attachment lifetime', () => {
  const first = new FakeContainer(), second = new FakeContainer()
  const events = []
  const manager = new ZoomManager({ emit(type, payload) { events.push([type, payload.scale]) } }, { zoomMin: 1.5, zoomMax: 1.8, zoomStep: .5 })
  try {
    manager.attach(first)
    first.dispatch('dblclick', { defaultPrevented: true })
    first.dispatch('dblclick', { button: 2 })
    assert.equal(manager.getScale(), 1.5)
    assert.deepEqual(events, [])
    first.dispatch('dblclick', { detail: 2 })
    assert.equal(manager.getScale(), 1.8)
    first.dispatch('dblclick', { detail: 2 })
    assert.equal(manager.getScale(), 1.5)
    manager.attach(second)
    assert.equal(first.handlers.size, 0)
    first.dispatch('dblclick', { detail: 2 })
    assert.equal(manager.getScale(), 1.5)
    second.dispatch('dblclick', { detail: 2 })
    assert.equal(manager.getScale(), 1.8)
    assert.deepEqual(events, [['zoom:change', 1.8], ['zoom:change', 1.5], ['zoom:change', 1.8]])
  } finally { manager.destroy() }
  assert.equal(second.handlers.size, 0)
})

test('host-consumed pointerdown and active pan move do not change zoom or capture new input', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMin: 2, zoomMax: 4 })
  try {
    manager.attach(container)
    const initial = container.image.style.transform
    container.dispatch('pointerdown', { pointerType: 'mouse', defaultPrevented: true })
    assert.equal(container.captures.size, 0)
    container.dispatch('pointermove', { clientX: 75 })
    container.dispatch('pointerup', { defaultPrevented: true })
    assert.equal(container.image.style.transform, initial)

    container.dispatch('pointerdown', { pointerType: 'mouse' })
    assert.equal(container.captures.has(1), true)
    container.dispatch('pointermove', { clientX: 75, defaultPrevented: true })
    assert.equal(container.image.style.transform, initial)
    container.dispatch('pointermove', { clientX: 80 })
    assert.match(container.image.style.transform, /translate3d\(30px, 0px, 0\)/)
    container.dispatch('pointerup', { defaultPrevented: true })
    assert.equal(container.captures.size, 0)
    const accepted = container.image.style.transform
    container.dispatch('pointermove', { clientX: 90 })
    assert.equal(container.image.style.transform, accepted)
  } finally { manager.destroy() }
})

test('host-consumed pinch inputs do not enter or update the accepted pair, but cancellation releases it', () => {
  const container = new FakeContainer()
  const manager = new ZoomManager({ emit() {} }, { zoomMax: 4 })
  try {
    manager.attach(container)
    container.dispatch('pointerdown', { pointerId: 1, clientX: 10 })
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20, defaultPrevented: true })
    assert.deepEqual([...container.captures], [1])
    container.dispatch('pointermove', { pointerId: 2, clientX: 30 })
    assert.equal(manager.getScale(), 1)
    container.dispatch('pointerdown', { pointerId: 2, clientX: 20 })
    container.dispatch('pointermove', { pointerId: 2, clientX: 30, defaultPrevented: true })
    assert.equal(manager.getScale(), 1)
    container.dispatch('pointermove', { pointerId: 2, clientX: 30 })
    assert.equal(manager.getScale(), 2)
    container.dispatch('pointercancel', { pointerId: 2, defaultPrevented: true })
    container.dispatch('lostpointercapture', { pointerId: 1, target: container, defaultPrevented: true })
    assert.equal(container.captures.size, 0)
  } finally { manager.destroy() }
})

test('settling the current parent transform clamps pan and rebases a held pointer', () => {
  const container = new FakeContainer()
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 500 })
  container.image.offsetWidth = 640
  container.image.offsetHeight = 320
  let matrix = 'none', running = false
  const wrapper = {
    ownerDocument: { defaultView: { getComputedStyle: () => ({ transform: matrix }) } },
    getAnimations: () => running ? [{ transitionProperty: 'transform', playState: 'running' }] : [],
  }
  container.querySelector = selector => selector === '.expose__slide-transform' ? wrapper : container.image
  const events = []
  const manager = new ZoomManager({ emit: (...args) => events.push(args) },
    { zoomMin: 1, zoomMax: 4, zoomStep: 2 })
  const translation = () => container.image.style.transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\)/).slice(1).map(Number)
  try {
    manager.attach(container)
    manager.zoomIn()
    container.dispatch('pointerdown', { clientX: 400, clientY: 200 })
    container.dispatch('pointermove', { clientX: 400, clientY: 380 })
    assert.deepEqual(translation(), [0, 180])
    matrix = 'matrix(0, 1, -1, 0, 0, 0)'
    container.dispatch('transitionend', { target: container.image, propertyName: 'transform' })
    container.dispatch('transitionend', { target: wrapper, propertyName: 'opacity' })
    assert.deepEqual(translation(), [0, 180], 'unrelated transitions do not alter the pan')
    running = true
    container.dispatch('transitioncancel', { target: wrapper, propertyName: 'transform' })
    assert.deepEqual(translation(), [0, 180], 'a canceled transform with a running successor must not clamp against transient geometry')
    running = false
    container.dispatch('transitionend', { target: wrapper, propertyName: 'transform' })
    assert.deepEqual(translation(), [0, 80])
    assert.equal(manager.getScale(), 3)
    assert.equal(events.length, 1)
    assert.ok(container.captures.has(1), 'the active pointer stays captured')
    container.dispatch('pointermove', { clientX: 420, clientY: 380 })
    assert.deepEqual(translation(), [0, 60], 'the next accepted movement continues from the clamped position')
    container.dispatch('transitioncancel', { target: wrapper, propertyName: 'transform' })
    assert.deepEqual(translation(), [0, 60], 'a valid current pan is not reset when a transition is canceled')
    matrix = 'none'
    container.dispatch('transitioncancel', { target: wrapper, propertyName: 'transform' })
    container.dispatch('pointermove', { clientX: 420, clientY: 500 })
    assert.deepEqual(translation(), [0, 180])
    matrix = 'matrix(0, -1, 1, 0, 0, 0)'
    container.dispatch('transitioncancel', { target: wrapper, propertyName: 'transform' })
    assert.deepEqual(translation(), [0, 80], 'a canceled transition with settled geometry still clamps')
    assert.equal(events.length, 1)
    container.dispatch('pointerup', { clientX: 420, clientY: 500 })
  } finally { manager.destroy() }
  assert.equal(container.handlers.size, 0)
  assert.equal(container.captures.size, 0)
})

test('built-in transform notifications reconcile attached zoom without changing its scale', async () => {
  const { createZoom } = await import('../src/plugins/zoom.js')
  const container = new FakeContainer()
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 500 })
  container.image.offsetWidth = 640
  container.image.offsetHeight = 320
  let matrix = 'none'
  const wrapper = { ownerDocument: { defaultView: { getComputedStyle: () => ({ transform: matrix }) } } }
  container.querySelector = selector => selector === '.expose__slide-transform' ? wrapper : container.image
  const events = [], handlers = new Map()
  const zoom = createZoom({ min: 1, max: 4, step: 2 })
  const slide = { src: 'synthetic.png' }
  const context = {
    toolbar: { add() {}, remove() {} },
    on(name, callback) { handlers.set(name, callback); return () => handlers.delete(name) },
    emit(...args) { events.push(args) }, gestures: { setSwipeBlocked() {} },
    getSlide: () => slide, getSlideElement: () => ({ el: container }),
    resolveType: () => 'image', isOpen: () => true,
  }
  const translation = () => container.image.style.transform.match(/translate3d\(([^,]+)px, ([^,]+)px, 0\)/).slice(1).map(Number)
  try {
    zoom.install(context)
    handlers.get('open')()
    zoom.zoomIn()
    container.dispatch('pointerdown', { clientX: 400, clientY: 200 })
    container.dispatch('pointermove', { clientX: 400, clientY: 380 })
    container.dispatch('pointerup', { clientX: 400, clientY: 380 })
    assert.deepEqual(translation(), [0, 180])
    matrix = 'matrix(0, -1, 1, 0, 0, 0)'
    handlers.get('rotate')?.({ rotation: -90 })
    assert.deepEqual(translation(), [0, 80])
    matrix = 'matrix(0, 1, 1, 0, 0, 0)'
    handlers.get('flip')?.({ flipH: true, flipV: false })
    assert.deepEqual(translation(), [0, 80])
    assert.equal(zoom.getScale(), 3)
    assert.equal(events.length, 1)
    handlers.get('close')()
    assert.equal(container.handlers.size, 0)
    assert.equal(zoom.getScale(), 1)
  } finally { zoom.destroy() }
  assert.equal(handlers.size, 0)
})
